const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const captureModes = new Set(['screen', 'webcam', 'screen-webcam']);

function createRecordingService({ app, desktopCapturer, inspectMedia, allowMedia }) {
  let editor;
  let editorRoute;
  let sources = new Map();
  let active;
  let status = { phase: 'idle' };

  function isEditor(sender, frame) {
    if (!editor || editor.isDestroyed() || sender !== editor || frame !== editor.mainFrame || !frame.url) return false;
    const url = new URL(frame.url);
    return url.origin === editorRoute.origin && url.pathname === editorRoute.pathname;
  }

  function bind(window, route) {
    editor = window.webContents;
    editorRoute = route;
    const session = editor.session;
    const trusted = (contents, details) => {
      if (!isEditor(contents, contents?.mainFrame) || !details?.isMainFrame) return false;
      const url = editor.mainFrame.url.split('#')[0];
      return !details.requestingUrl || details.requestingUrl.split('#')[0] === url;
    };
    const allowsDevice = (kind) => active?.phase === 'authorizing' &&
      (kind === 'video' ? active.mode !== 'screen' : kind === 'audio' && active.microphone);
    session.setPermissionCheckHandler((contents, permission, _origin, details) => {
      if (!trusted(contents, details)) return false;
      if (permission === 'clipboard-sanitized-write') return true;
      if (permission === 'display-capture') return Boolean(active?.phase === 'authorizing' && active.source);
      return permission === 'media' && allowsDevice(details.mediaType);
    });
    session.setPermissionRequestHandler((contents, permission, callback, details) => {
      if (!trusted(contents, details)) return callback(false);
      if (permission === 'clipboard-sanitized-write') return callback(true);
      if (permission === 'display-capture') return callback(Boolean(active?.phase === 'authorizing' && active.source));
      const types = details.mediaTypes;
      callback(permission === 'media' && Boolean(types?.length && types.every(allowsDevice)));
    });
    session.setDisplayMediaRequestHandler((request, callback) => {
      if (!isEditor(editor, request.frame) || !request.userGesture || !request.videoRequested ||
          request.audioRequested || active?.phase !== 'authorizing' || !active.source || active.displayConsumed) {
        callback(null);
        return;
      }
      const source = active.source;
      active.displayConsumed = true;
      callback({ video: source });
    });
    window.on('closed', () => {
      sources.clear();
      editor = undefined;
      if (active && active.phase !== 'saving') {
        // Leave partial WebM files available for recovery after an unexpected close.
        active = undefined;
        status = { phase: 'idle' };
      }
    });
  }

  async function listSources() {
    const found = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
    sources = new Map(found.map((source) => [source.id, source]));
    return found.map(({ id, name }) => ({ id, name, type: id.startsWith('screen:') ? 'screen' : 'window' }));
  }

  async function begin({ mode, microphone, sourceId }) {
    if (active) throw new Error('A recording is already running.');
    if (!captureModes.has(mode)) throw new Error('Choose a recording mode.');
    const source = mode === 'webcam' ? null : sources.get(sourceId);
    if (mode !== 'webcam' && !source) throw new Error('Choose a screen or window to record.');

    const job = {
      id: randomUUID(), mode, microphone: microphone === true, phase: 'preparing', source,
      tags: mode === 'screen-webcam' ? ['Screen', 'Webcam'] : [mode === 'webcam' ? 'Webcam' : 'Screen'],
      writes: Promise.resolve(),
    };
    active = job;
    status = { phase: 'preparing', mode };
    try {
      job.folder = path.join(app.getPath('videos'), 'Cutline');
      await fs.mkdir(job.folder, { recursive: true });
      job.staged = await fs.mkdtemp(path.join(job.folder, '.cutline-recording-'));
      if (active !== job) throw new Error('The recorder window closed.');
      job.phase = 'authorizing';
      status = { phase: 'authorizing', mode };
      return { id: job.id };
    } catch (error) {
      if (active === job) active = undefined;
      status = { phase: 'idle' };
      throw error;
    }
  }

  function jobFor(id) {
    if (active?.id !== id) throw new Error('This recording session is no longer active.');
    return active;
  }

  function started(id) {
    const job = jobFor(id);
    if (job.phase !== 'authorizing') throw new Error('Recording cannot start in its current state.');
    job.phase = 'recording';
    job.source = null;
    status = { phase: 'recording', mode: job.mode, startedAt: Date.now() };
  }

  function append(id, index, bytes) {
    const job = jobFor(id);
    if (job.phase !== 'recording' || !Number.isInteger(index) || !job.tags[index] ||
        !(bytes instanceof ArrayBuffer) || bytes.byteLength > 32 * 1024 * 1024) {
      throw new Error('Invalid recording chunk.');
    }
    const filename = path.join(job.staged, job.tags[index] + '-raw.webm');
    job.writes = job.writes.then(() => fs.appendFile(filename, Buffer.from(bytes)));
    return job.writes;
  }

  async function finish(id) {
    const job = jobFor(id);
    if (job.phase !== 'recording') throw new Error('This recording is not ready to save.');
    job.phase = 'saving';
    status = { phase: 'saving', mode: job.mode };
    const name = 'Recording-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + job.id.slice(0, 8);
    const destination = path.join(job.folder, name);
    try {
      await job.writes;
      const media = [];
      for (const tag of job.tags) {
        const raw = path.join(job.staged, tag + '-raw.webm');
        const clean = path.join(job.staged, tag + '.webm');
        await remux(raw, clean);
        media.push(await inspectMedia(clean));
      }
      await fs.rename(job.staged, destination);
      for (const tag of job.tags) await fs.unlink(path.join(destination, tag + '-raw.webm')).catch(() => {});
      const items = media.map((file) => ({ ...file, path: path.join(destination, file.name) }));
      for (const file of items) allowMedia(file.path);
      status = { phase: 'saved', mode: job.mode, count: items.length };
      return { mode: job.mode, media: items, folder: destination };
    } catch {
      const recovery = destination + '-recovery';
      const saved = await fs.rename(job.staged, recovery).then(() => recovery, () => job.staged);
      status = { phase: 'failed', mode: job.mode };
      throw new Error('Could not finish the recording. Recovery files are in ' + saved + '.');
    } finally {
      active = undefined;
    }
  }

  async function cancel(id) {
    const job = jobFor(id);
    if (job.phase === 'saving') return;
    active = undefined;
    status = { phase: 'idle' };
    await job.writes.catch(() => {});
    if (job.phase !== 'recording') await fs.rmdir(job.staged).catch(() => {});
  }

  return { bind, isEditor, listSources, begin, started, append, finish, cancel, status: () => status };
}

function remux(input, output) {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n',
      '-protocol_whitelist', 'file,pipe', '-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', output],
    { windowsHide: true, stdio: 'ignore', timeout: 120_000 });
    ffmpeg.once('error', reject);
    ffmpeg.once('close', (code) => code === 0 ? resolve() : reject(new Error('Could not finalize recording.')));
  });
}

module.exports = { createRecordingService };
