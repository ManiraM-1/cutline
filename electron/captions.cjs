const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { buildTimeline, filterGraphArgs } = require('./export.cjs');

const runtime = {
  url: 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.4/whisper-bin-x64.zip',
  sha256: '74f973345cb52ef5ba3ec9e7e7af8e48cc8c71722d1528603b80588a11f82e3e',
  bytes: 4078768,
};
const model = {
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/f281eb45af861ab5e5297d23694b7d46e090c02c/ggml-base-q5_1.bin',
  sha256: '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898',
  bytes: 59707625,
};
const runtimeFiles = ['whisper-cli.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu.dll'];
const modelFile = 'ggml-base-q5_1.bin';

async function download(fetch, asset, destination, signal) {
  const response = await fetch(asset.url, { signal });
  if (!response.ok || !response.body) throw new Error('Could not download caption setup files. Try again when online.');
  const hash = createHash('sha256');
  let size = 0;
  const verify = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > asset.bytes) return callback(new Error('Caption setup download exceeded its expected size.'));
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(destination, { flags: 'wx' }), { signal });
  if (size !== asset.bytes || hash.digest('hex') !== asset.sha256) {
    throw new Error('Caption setup file did not match its published checksum.');
  }
}

function command(file, args, { signal, cwd, onLog = () => {} }) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, signal, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let error = '';
    child.stderr.on('data', (chunk) => {
      error = (error + chunk.toString()).slice(-3000);
      onLog(error);
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(error.trim() || 'The caption tool exited with code ' + code + '.'));
    });
  });
}

function readCaptions(srt, duration) {
  const time = (hours, minutes, seconds, milliseconds) =>
    Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) + Number(milliseconds) / 1000;
  const subtitles = [];
  for (const entry of srt.trim().split(/\r?\n\s*\r?\n/)) {
    const lines = entry.split(/\r?\n/);
    const index = lines.findIndex((line) => line.includes('-->'));
    if (index < 0) continue;
    const match = lines[index].match(/(\d+):(\d\d):(\d\d)[,.](\d\d\d)\s*-->\s*(\d+):(\d\d):(\d\d)[,.](\d\d\d)/);
    if (!match) continue;
    const start = Math.max(subtitles.at(-1)?.end ?? 0, time(...match.slice(1, 5)));
    const end = Math.min(duration, time(...match.slice(5)));
    const text = lines.slice(index + 1).join(' ').replace(/\s+/g, ' ').trim().slice(0, 160);
    if (text && !/^[[(][^)\]]+[)\]]$/.test(text) && end - start >= 0.04) subtitles.push({ start, end, text });
  }
  return subtitles;
}

function writeSrt(clips) {
  const format = (milliseconds) => {
    const seconds = Math.floor(milliseconds / 1000);
    const clock = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    return clock.map((part) => String(part).padStart(2, '0')).join(':') + ',' + String(milliseconds % 1000).padStart(3, '0');
  };
  const cues = clips.filter((clip) => clip.kind === 'text' && clip.trackId === 'captions')
    .map((clip) => ({
      start: Math.round(clip.start * 1000),
      end: Math.round((clip.start + (clip.sourceEnd - clip.sourceStart)) * 1000),
      text: String(clip.text ?? clip.name ?? '').replace(/\0/g, '').trim().replace(/\r\n?/g, '\n').replace(/\n(?:[^\S\n]*\n)+/g, '\n'),
    }))
    .filter(({ start, end, text }) => Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start && text)
    .sort((a, b) => a.start - b.start);
  return cues.map(({ start, end, text }, i) => `${i + 1}\n${format(start)} --> ${format(end)}\n${text}\n`).join('\n');
}

function captionAudio(timeline) {
  const clips = timeline.main.filter((clip) => clip.media.hasAudio && clip.volume > 0);
  if (!clips.length) throw new Error('Add an audible clip to the Video track before generating captions.');
  const offset = Math.min(...clips.map((clip) => clip.start));
  const duration = Math.max(...clips.map((clip) => clip.end)) - offset;
  const args = [];
  const filters = [];
  for (const [index, clip] of clips.entries()) {
    args.push('-ss', String(clip.sourceStart), '-t', String(clip.duration), '-protocol_whitelist', 'file,pipe', '-i', clip.media.path);
    filters.push('[' + index + ':a]atrim=duration=' + clip.duration + ',asetpts=PTS-STARTPTS,' +
      'aresample=16000,aformat=channel_layouts=mono,volume=' + clip.volume +
      ',adelay=' + Math.round((clip.start - offset) * 1000) + ':all=1[speech' + index + ']');
  }
  filters.push(clips.map((_, index) => '[speech' + index + ']').join('') +
    'amix=inputs=' + clips.length + ':duration=longest:normalize=0[out]');
  return { offset, duration, args, filters: filters.join(';\n') };
}

function createCaptionsService({ folder, fetch, allowMedia, onState, apply }) {
  const root = path.join(folder, 'offline-captions-v1');
  const engine = path.join(root, 'Release', 'whisper-cli.exe');
  const weights = path.join(root, modelFile);
  let state = { phase: 'idle', progress: 0 };
  let controller;

  async function status() {
    const ready = await Promise.all([weights, ...runtimeFiles.map((name) => path.join(root, 'Release', name))]
      .map((file) => fs.access(file))).then(() => true, () => false);
    return { ...state, ready };
  }
  function update(next) {
    state = next;
    status().then(onState).catch(() => {});
  }

  function start(phase, task) {
    if (controller) throw new Error('An offline caption job is already running.');
    const active = new AbortController();
    controller = active;
    update({ phase, progress: 0 });
    (async () => {
      let result;
      try {
        result = { phase: 'done', progress: 1, ...await task(active.signal) };
      } catch (error) {
        result = active.signal.aborted ? { phase: 'canceled', progress: 0 } :
          { phase: 'failed', progress: 0, message: error.message };
      } finally {
        controller = undefined;
        update(result);
      }
    })();
    return state;
  }

  async function setup() {
    if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Offline caption setup is available on Windows x64.');
    if ((await status()).ready) return status();
    return start('setup', async (signal) => {
      await fs.mkdir(folder, { recursive: true });
      const staged = await fs.mkdtemp(path.join(folder, 'caption-setup-'));
      try {
        const archive = path.join(staged, 'runtime.zip');
        const payload = path.join(staged, 'payload');
        await fs.mkdir(payload);
        const downloadSignal = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
        await download(fetch, runtime, archive, downloadSignal);
        await command(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'),
          ['-xf', archive, '-C', payload, ...runtimeFiles.map((file) => 'Release/' + file)], { signal });
        await download(fetch, model, path.join(payload, modelFile), downloadSignal);
        signal.throwIfAborted();
        await fs.mkdir(root, { recursive: true });
        await fs.mkdir(path.join(root, 'Release'), { recursive: true });
        for (const file of runtimeFiles) {
          await fs.rename(path.join(payload, 'Release', file), path.join(root, 'Release', file));
        }
        await fs.rename(path.join(payload, modelFile), weights);
        return { message: 'Offline captions are ready.' };
      } finally {
        await fs.rm(staged, { recursive: true, force: true, maxRetries: 4 });
      }
    });
  }

  async function generate(project, language = 'auto') {
    if (!(await status()).ready) throw new Error('Set up offline captions in Cutline before generating them.');
    if (language !== 'auto' && !/^[a-z]{2,3}$/.test(language)) throw new Error('Choose automatic detection or a Whisper language code.');
    const audio = captionAudio(buildTimeline(project, allowMedia));
    const snapshot = JSON.stringify(project);
    return start('transcribing', async (signal) => {
      const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'cutline-transcription-'));
      try {
        const wav = path.join(scratch, 'speech.wav');
        const srtBase = path.join(scratch, 'captions');
        const filters = await filterGraphArgs(scratch, 'speech.ffgraph', audio.filters);
        await command('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', ...audio.args,
          ...filters, '-map', '[out]', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav],
        { signal, cwd: scratch });
        let lastProgress = 0;
        await command(engine, ['-m', weights, '-f', wav, '-l', language, '-ng', '-pp', '-ml', '64', '-sow', '-osrt', '-of', srtBase], {
          signal, cwd: path.dirname(engine),
          onLog(log) {
            const match = [...log.matchAll(/progress\s*=\s*(\d+)%/g)].at(-1);
            const value = Math.min(0.99, Number(match?.[1] ?? 0) / 100);
            if (value > lastProgress) {
              lastProgress = value;
              update({ phase: 'transcribing', progress: value });
            }
          },
        });
        signal.throwIfAborted();
        const cues = readCaptions(await fs.readFile(srtBase + '.srt', 'utf8'), audio.duration)
          .map((cue) => ({ ...cue, start: cue.start + audio.offset, end: cue.end + audio.offset }));
        const { count } = await apply({ snapshot, cues });
        return { count, message: count ? count + ' captions added.' : 'No speech captions were added.' };
      } finally {
        await fs.rm(scratch, { recursive: true, force: true, maxRetries: 4 });
      }
    });
  }

  return { status, setup, generate, cancel: () => controller?.abort() };
}

module.exports = { createCaptionsService, readCaptions, writeSrt };
