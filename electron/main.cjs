const { app, BrowserWindow, desktopCapturer, dialog, ipcMain, net, protocol, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createAutomationService } = require('./automation.cjs');
const { analyzeMedia, audioPeaks } = require('./media-analysis.cjs');
const { removePauses, validateTimeline } = require('./auto-edit.cjs');
const { buildTimeline, makeExportArgs, exportCanvas } = require('./export.cjs');
const { readColorScopes } = require('./color-render.cjs');
const { maxLutBytes, parseCube } = require('./lut.mjs');
const { createCaptionsService, writeSrt } = require('./captions.cjs');
const { createRecordingService } = require('./recording.cjs');
const { selectProcessing, processingOnCpu, processingInfo } = require('./video-processing.cjs');
const { selectEncoder, softwareEncoder, encoderInfo } = require('./video-encoder.cjs');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'cutline-media',
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

let mainWindow;
let automation;
let captions;
let recording;
let lastExport;
let automationReady;
let activeExport = null;
let autoEditJob = null;
const readableMedia = new Set();
const pendingAutomationCommands = new Map();
const imageExtensions = new Set(['.png', '.jpg', '.jpeg']);
const mediaExtensions = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v', '.avi', '.mp3', '.wav', '.m4a', '.aac', ...imageExtensions]);

function requireLocalPath(filePath, extensions) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || filePath.startsWith('\\\\') ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(filePath)) ||
      !extensions.has(path.extname(filePath).toLowerCase())) {
    throw new Error('Use a supported local file on a drive with an absolute path.');
  }
}

function sendAutomationCommand(name, args) {
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error('The Cutline editor window is not available.');
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingAutomationCommands.delete(id);
      reject(new Error(`Automation tool ${name} timed out.`));
    }, 15_000);
    pendingAutomationCommands.set(id, { resolve, reject, timeout });
    mainWindow.webContents.send('automation:command', { id, name, args });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 800,
    minHeight: 540,
    backgroundColor: '#080b1d',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const editorURL = process.env.VITE_DEV_SERVER_URL || pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html')).toString();
  const route = new URL(editorURL);
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, destination) => {
    const target = new URL(destination);
    if (target.origin !== route.origin || target.pathname !== route.pathname) event.preventDefault();
  });
  recording.bind(mainWindow, route);
  mainWindow.loadURL(editorURL);
}

function runJson(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr || `${command} exited with code ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (error) {
        reject(new Error(`Could not read media metadata: ${error.message}`));
      }
    });
  });
}

async function inspectMedia(filePath) {
  requireLocalPath(filePath, mediaExtensions);
  if (!(await fs.stat(filePath)).isFile()) throw new Error('The path does not name a media file.');
  const probe = await runJson('ffprobe', [
    '-v',
    'error',
    '-protocol_whitelist', 'file,pipe',
    '-show_entries',
    'format=duration,size,format_name:stream=index,codec_type,codec_name,width,height,r_frame_rate,pix_fmt',
    '-of',
    'json',
    filePath,
  ]);
  const video = probe.streams?.find((stream) => stream.codec_type === 'video');
  const audio = probe.streams?.find((stream) => stream.codec_type === 'audio');
  const [rateTop = '0', rateBottom = '1'] = (video?.r_frame_rate || '0/1').split('/');
  const isImage = imageExtensions.has(path.extname(filePath).toLowerCase());
  const duration = isImage ? 4 : Number(probe.format?.duration || 0);
  if ((!video && !audio) || !Number.isFinite(duration) || duration < 0.04) {
    throw new Error('The file has no supported media stream with a usable duration.');
  }
  return {
    id: crypto.randomUUID(),
    path: filePath,
    name: path.basename(filePath),
    duration,
    bytes: Number(probe.format?.size || 0),
    width: Number(video?.width || 0),
    height: Number(video?.height || 0),
    frameRate: Number(rateTop) / Math.max(1, Number(rateBottom)),
    videoCodec: video?.codec_name || null,
    pixelFormat: video?.pix_fmt || null,
    audioCodec: audio?.codec_name || null,
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    isImage,
  };
}

function canRunMediaTool(command) {
  return new Promise((resolve) => {
    const check = spawn(command, ['-version'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    check.once('error', () => resolve(false));
    check.once('close', (code) => resolve(code === 0));
  });
}

async function confirmMediaTools() {
  const [ffmpeg, ffprobe] = await Promise.all([canRunMediaTool('ffmpeg'), canRunMediaTool('ffprobe')]);
  const missing = [!ffmpeg && 'FFmpeg', !ffprobe && 'FFprobe'].filter(Boolean);
  if (!missing.length) return true;

  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Set up video tools',
    message: `Cutline could not start ${missing.join(' and ')}.`,
    detail: 'Install FFmpeg for Windows, then reopen Cutline and try importing again.',
    buttons: ['Open setup guide', 'Close'],
    cancelId: 1,
    defaultId: 0,
  });
  if (response === 0) await shell.openExternal('https://github.com/ManiraM-1/cutline#requirements');
  return false;
}

ipcMain.handle('media:open', async () => {
  if (!(await confirmMediaTools())) return [];
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import media',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Video, audio, and images', extensions: [...mediaExtensions].map((extension) => extension.slice(1)) },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (result.canceled) return [];
  const media = await Promise.all(result.filePaths.map(inspectMedia));
  for (const file of media) readableMedia.add(file.path);
  return media;
});

ipcMain.handle('media:waveform', (_event, filePath, duration) => {
  requireLocalPath(filePath, mediaExtensions);
  if (!readableMedia.has(filePath)) return [];
  return audioPeaks(filePath, duration);
});

async function writeLocalTextFile(filePath, text) {
  const staged = path.join(path.dirname(filePath), '.cutline-' + crypto.randomUUID() + '.tmp');
  try {
    await fs.writeFile(staged, text, { encoding: 'utf8', flag: 'wx', flush: true });
    await fs.rename(staged, filePath);
  } finally {
    await fs.unlink(staged).catch(() => {});
  }
}

async function saveProjectFile(filePath, project) {
  requireLocalPath(filePath, new Set(['.cutline']));
  await writeLocalTextFile(filePath, JSON.stringify({ schemaVersion: 1, project }, null, 2));
}

ipcMain.handle('project:save', async (_event, project) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save Cutline project',
    defaultPath: `${project.name || 'Untitled project'}.cutline`,
    filters: [{ name: 'Cutline project', extensions: ['cutline'] }],
  });
  if (result.canceled || !result.filePath) return null;
  await saveProjectFile(result.filePath, project);
  return result.filePath;
});

ipcMain.handle('project:open', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Open Cutline project',
    properties: ['openFile'],
    filters: [{ name: 'Cutline project', extensions: ['cutline'] }],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  const parsed = JSON.parse(await fs.readFile(result.filePaths[0], 'utf8'));
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.project?.media) || !Array.isArray(parsed.project?.clips)) {
    throw new Error('This file is not a supported Cutline project.');
  }
  for (const file of parsed.project.media) requireLocalPath(file.path, mediaExtensions);
  for (const file of parsed.project.media) readableMedia.add(file.path);
  return { filePath: result.filePaths[0], project: parsed.project };
});

async function runExport(project, outputPath, overwrite = false, options = {}) {
  const { signal, onProgress } = options;
  const mode = options.encoder ?? project.exportEncoder ?? 'auto';
  const processingMode = options.processing ?? project.exportProcessing ?? 'auto';
  if (!['auto', 'cpu'].includes(mode)) throw new Error('Choose automatic or CPU encoding.');
  if (!['auto', 'cpu'].includes(processingMode)) throw new Error('Choose automatic or CPU video processing.');
  signal?.throwIfAborted();
  if (activeExport) throw new Error('An export is already running.');
  requireLocalPath(outputPath, new Set(['.mp4']));
  const canvas = exportCanvas(project);
  const timeline = buildTimeline(project, (mediaPath) => readableMedia.has(mediaPath));
  const normalizePath = (filePath) => {
    const resolved = path.resolve(filePath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  if (project.media.some((media) => normalizePath(media.path) === normalizePath(outputPath))) {
    throw new Error('Choose an export file that is different from your source media.');
  }
  const job = { active: true, progress: 0, state: 'running', encoder: null, fallback: false, processing: null, processingFallback: false };
  activeExport = job;
  let stagingDirectory;
  const sendProgress = (progress) => {
    job.progress = progress;
    if (onProgress) onProgress(progress);
    else if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('export:progress', progress);
  };
  try {
    const existing = await fs.lstat(outputPath).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (existing && !overwrite) throw new Error('The output file already exists. Choose a new path.');
    stagingDirectory = await fs.mkdtemp(path.join(path.dirname(outputPath), '.cutline-export-'));
    const stagedVideo = path.join(stagingDirectory, 'output.mp4');
    const [preferredEncoder, preferredProcessing] = await Promise.all([
      selectEncoder(mode, canvas), selectProcessing(processingMode, timeline),
    ]);
    const variants = [preferredProcessing];
    if (preferredProcessing.composite && preferredProcessing.decode) {
      variants.push({ decode: true, composite: false }, { decode: false, composite: true });
    }
    if (preferredProcessing.decode || preferredProcessing.composite) variants.push(processingOnCpu);
    const encoders = preferredEncoder.hardware ? [preferredEncoder, softwareEncoder] : [preferredEncoder];
    let renderError;
    render: for (const processing of variants) {
      for (const encoder of encoders) {
        signal?.throwIfAborted();
        job.encoder = encoderInfo(encoder);
        job.processing = processingInfo(timeline, processing);
        job.fallback = mode === 'auto' && !encoder.hardware;
        job.processingFallback = processing !== preferredProcessing;
        if (renderError) sendProgress(0);
        const args = await makeExportArgs(project, timeline, stagingDirectory, stagedVideo, encoder, processing);
        try {
          await encode(args);
          renderError = null;
          break render;
        } catch (error) {
          if (signal?.aborted || error.code === 'ENOENT') throw error;
          renderError = error;
          await fs.unlink(stagedVideo).catch((unlinkError) => {
            if (unlinkError.code !== 'ENOENT') throw unlinkError;
          });
        }
      }
    }
    if (renderError) throw renderError;
    signal?.throwIfAborted();
    if (overwrite) await fs.rename(stagedVideo, outputPath);
    else await fs.copyFile(stagedVideo, outputPath, fs.constants.COPYFILE_EXCL);
    sendProgress(1);
    job.state = 'done';
    return { path: outputPath, encoder: job.encoder, fallback: job.fallback,
      processing: job.processing, processingFallback: job.processingFallback };
  } catch (error) {
    job.state = signal?.aborted ? 'canceled' : 'failed';
    throw error;
  } finally {
    lastExport = { ...job, active: false };
    activeExport = null;
    if (stagingDirectory) {
      const temporaryFiles = await fs.readdir(stagingDirectory).catch(() => []);
      await Promise.all(temporaryFiles.map((file) => fs.unlink(path.join(stagingDirectory, file)).catch(() => {})));
      await fs.rmdir(stagingDirectory).catch(() => {});
    }
  }

  function encode(args) {
    return new Promise((resolve, reject) => {
      const child = spawn('ffmpeg', args, { cwd: stagingDirectory, windowsHide: true, signal });
      let errorText = '';
      child.stderr.on('data', (chunk) => {
        errorText = (errorText + chunk.toString()).slice(-4000);
        const match = [...errorText.matchAll(/out_time_us=(\d+)/g)].at(-1);
        if (match) sendProgress(Math.min(0.99, Number(match[1]) / 1_000_000 / timeline.duration));
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(errorText.slice(-2000) || `FFmpeg exited with code ${code}`));
      });
    });
  }
}

ipcMain.handle('export:start', async (_event, project) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export video',
    defaultPath: `${project.name || 'Untitled project'}.mp4`,
    filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
  });
  if (result.canceled || !result.filePath) return null;
  return runExport(project, result.filePath, true);
});

ipcMain.handle('auto-edit:start', async (_event, project, exportAfter) => {
  if (autoEditJob || activeExport) throw new Error('Another editing or export job is already running.');
  validateTimeline(project);
  const controller = new AbortController();
  autoEditJob = controller;
  const progress = (update) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('auto-edit:progress', update);
  };
  try {
    let filePath;
    let exported;
    if (exportAfter === true) {
      const name = (project.name || 'Untitled project').replace(/[<>:"/\\|?*]+/g, '-').slice(0, 80);
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Save auto-edited video',
        defaultPath: `${name} - auto edit.mp4`,
        filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
      });
      if (result.canceled || !result.filePath) return { canceled: true };
      filePath = result.filePath;
    }
    progress({ phase: 'analyzing', progress: 0 });
    const edited = await removePauses(project, {
      signal: controller.signal,
      onProgress: progress,
      allowMedia: (mediaPath) => readableMedia.has(mediaPath),
    });
    if (filePath) {
      progress({ phase: 'exporting', progress: 0 });
      try {
        exported = await runExport(edited.project, filePath, true, {
          signal: controller.signal,
          onProgress: (value) => progress({ phase: 'exporting', progress: value }),
        });
      } catch (error) {
        if (controller.signal.aborted) return { canceled: true };
        return { ...edited, exportError: error.message };
      }
    }
    return { ...edited, filePath, exported };
  } catch (error) {
    if (controller.signal.aborted) return { canceled: true };
    throw error;
  } finally {
    autoEditJob = null;
  }
});

ipcMain.handle('auto-edit:cancel', () => {
  autoEditJob?.abort();
});

async function generateCaptions(language) {
  if (autoEditJob) throw new Error('Wait for automatic editing before generating captions.');
  const { project } = await sendAutomationCommand('__projectSnapshot', {});
  return captions.generate(project, language);
}

ipcMain.handle('lut:import', async () => {
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: 'Import 3D LUT', properties: ['openFile'],
    filters: [{ name: '3D LUT', extensions: ['cube'] }],
  });
  if (selection.canceled) return null;
  const file = selection.filePaths[0];
  requireLocalPath(file, new Set(['.cube']));
  const handle = await fs.open(file, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > maxLutBytes) throw new Error('Choose a .cube file up to 4 MB.');
    const data = Buffer.alloc(maxLutBytes + 1);
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    if (bytesRead > maxLutBytes) throw new Error('Choose a .cube file up to 4 MB.');
    return { id: crypto.randomUUID(), ...parseCube(data.toString('utf8', 0, bytesRead), path.basename(file, path.extname(file))) };
  } finally {
    await handle.close();
  }
});

const scopesFor = (project, id, time) => readColorScopes(project, id, time, (file) => readableMedia.has(file));
ipcMain.handle('color:scopes', (_event, project, id, time) => scopesFor(project, id, time));

ipcMain.handle('captions:status', () => captions.status());
ipcMain.handle('captions:setup', () => captions.setup());
ipcMain.handle('captions:generate', () => generateCaptions());
ipcMain.handle('captions:cancel', () => captions.cancel());
ipcMain.handle('captions:export-srt', async (_event, project) => {
  const data = writeSrt(project.clips);
  if (!data) throw new Error('Add a caption to the timeline before exporting subtitles.');
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export subtitles',
    defaultPath: 'Cutline captions.srt',
    filters: [{ name: 'SubRip subtitles', extensions: ['srt'] }],
  });
  if (result.canceled || !result.filePath) return null;
  requireLocalPath(result.filePath, new Set(['.srt']));
  await writeLocalTextFile(result.filePath, data);
  return result.filePath;
});

function recordingHandler(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!recording.isEditor(event.sender, event.senderFrame)) throw new Error('Use the Cutline editor to record.');
    return handler(...args);
  });
}

recordingHandler('recording:sources', () => recording.listSources());
recordingHandler('recording:begin', async (options) => {
  if (autoEditJob || activeExport) throw new Error('Wait for the current edit or export before starting a recording.');
  if (!(await confirmMediaTools())) return null;
  return recording.begin(options);
});
recordingHandler('recording:started', (id) => recording.started(id));
recordingHandler('recording:append', (id, stream, bytes) => recording.append(id, stream, bytes));
recordingHandler('recording:finish', (id) => recording.finish(id));
recordingHandler('recording:cancel', (id) => recording.cancel(id));

async function handleAutomationTool(name, args) {
  if (name === 'recordingStatus') return recording.status();
  if (name === 'requestRecording' || name === 'stopRecording') {
    return sendAutomationCommand(name === 'requestRecording' ? '__requestRecording' : '__stopRecording', args);
  }
  if (name === 'captionStatus') return captions.status();
  if (name === 'cancelCaptions') {
    captions.cancel();
    return { ok: true };
  }
  if (name === 'generateCaptions') return generateCaptions(args.language);
  if (autoEditJob && !['appState', 'state', 'title', 'clips', 'elements', 'getElement', 'getCanvas', 'tracks', 'mediaBin', 'getCapabilities', 'exportStatus'].includes(name)) {
    throw new Error('Wait for the automatic edit in the app to finish.');
  }
  if (name === 'wait') {
    const seconds = Math.min(10, Math.max(0, Number(args.seconds ?? 1)));
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    return { ok: true, waitedSeconds: seconds };
  }

  if (name === 'probeMedia') return inspectMedia(args.path);

  if (name === 'addMedia' || name === 'importMedia' || name === 'importToMediaBin') {
    const media = await inspectMedia(args.path);
    readableMedia.add(media.path);
    return sendAutomationCommand(name === 'importToMediaBin' ? '__importToMediaBin' : '__addMedia', { media });
  }

  if (['sampleFrames', 'findPauses', 'detectCuts'].includes(name)) {
    return analyzeMedia(automation.getState()?.project, name, args);
  }

  if (name === 'getColorScopes') {
    const { project } = await sendAutomationCommand('__projectSnapshot', {});
    return scopesFor(project, args.id, args.time);
  }

  if (name === 'exportStatus') return activeExport || lastExport || { active: false, progress: 0, state: 'idle' };

  if (name === 'export') {
    const { project } = await sendAutomationCommand('__projectSnapshot', {});
    requireLocalPath(args.path, new Set(['.mp4']));
    const result = await runExport(project, args.path, false, { encoder: args.encoder, processing: args.processing });
    return { ok: true, ...result };
  }

  if (name === 'saveProject') {
    const snapshot = await sendAutomationCommand('__projectSnapshot', {});
    let filePath = snapshot.projectFile;
    if (!filePath) {
      const safeName = (snapshot.project.name || 'Untitled project').replace(/[<>:"/\\|?*]+/g, '-').trim();
      const projectsDirectory = path.join(app.getPath('userData'), 'projects');
      await fs.mkdir(projectsDirectory, { recursive: true });
      filePath = path.join(projectsDirectory, `${safeName.slice(0, 64) || 'Untitled project'}-${crypto.randomUUID()}.cutline`);
    }
    await saveProjectFile(filePath, snapshot.project);
    await sendAutomationCommand('__projectSaved', { filePath, snapshot: JSON.stringify(snapshot.project) });
    return { ok: true, path: filePath };
  }

  return sendAutomationCommand(name, args);
}

ipcMain.handle('automation:status', async () => {
  await automationReady;
  return automation.getStatus();
});
ipcMain.handle('automation:set-enabled', async (_event, enabled) => {
  await automationReady;
  return automation.setEnabled(enabled === true);
});
ipcMain.on('automation:state', (_event, state) => automation?.setState(state));
ipcMain.on('automation:result', (_event, result) => {
  const pending = pendingAutomationCommands.get(result.id);
  if (!pending) return;
  clearTimeout(pending.timeout);
  pendingAutomationCommands.delete(result.id);
  if (result.ok) pending.resolve(result.value);
  else pending.reject(new Error(result.error || 'Automation command failed.'));
});

app.whenReady().then(() => {
  protocol.handle('cutline-media', async (request) => {
    const url = new URL(request.url);
    const filePath = url.searchParams.get('path');
    if (!filePath || !readableMedia.has(filePath)) return new Response('Media is not available.', { status: 404 });
    const range = request.headers.get('range');
    const response = await net.fetch(pathToFileURL(filePath).toString(), range ? { headers: { Range: range } } : {});
    const origin = request.headers.get('origin');
    const developmentOrigin = process.env.VITE_DEV_SERVER_URL && new URL(process.env.VITE_DEV_SERVER_URL).origin;
    if (!origin || (origin !== developmentOrigin && origin !== 'null')) return response;
    const headers = new Headers(response.headers);
    headers.set('Access-Control-Allow-Origin', origin);
    headers.append('Vary', 'Origin');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  });
  recording = createRecordingService({ app, desktopCapturer, inspectMedia, allowMedia: (file) => readableMedia.add(file) });
  captions = createCaptionsService({
    folder: app.getPath('userData'),
    fetch: (url, options) => net.fetch(url, options),
    allowMedia: (mediaPath) => readableMedia.has(mediaPath),
    onState: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('captions:state', state);
    },
    apply: (result) => sendAutomationCommand('__applyCaptions', result),
  });
  automation = createAutomationService({
    configPath: path.join(app.getPath('userData'), 'automation.json'),
    onToolCall: handleAutomationTool,
  });
  automationReady = automation.loadConfig().catch((error) => console.error('Cutline automation settings:', error.message));
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  captions?.cancel();
  automation?.stop();
});
