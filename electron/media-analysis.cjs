const { spawn } = require('node:child_process');

const round = (value) => Math.round(value * 1000) / 1000;

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-nostdin', ...args], { windowsHide: true });
    const output = { stdout: [], stderr: [] };
    let size = 0;
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Media analysis timed out.'));
    }, 90_000);
    for (const stream of ['stdout', 'stderr']) {
      child[stream].on('data', (chunk) => {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) {
          child.kill();
          reject(new Error('Media analysis output exceeded its limit.'));
          return;
        }
        output[stream].push(chunk);
      });
    }
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(output.stdout);
      const stderr = Buffer.concat(output.stderr).toString('utf8');
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr.trim().split('\n').at(-1) || 'FFmpeg could not analyze the media.'));
    });
  });
}

function mediaSpan(project, id) {
  const clip = project?.clips.find((item) => item.id === id);
  const media = project?.media.find((item) => item.id === (clip?.mediaId ?? id));
  if (!media) throw new Error('Choose an imported media or timeline clip ID.');
  return {
    media,
    clip,
    sourceStart: clip?.sourceStart ?? 0,
    duration: clip ? clip.sourceEnd - clip.sourceStart : media.duration,
    offset: clip?.start ?? 0,
  };
}

async function analyzeMedia(project, name, args) {
  const { media, sourceStart, duration, offset, clip } = mediaSpan(project, args.id);
  const timeBasis = clip ? 'timeline' : 'source';
  const from = Math.max(0, (args.start ?? offset) - offset);
  const span = Math.min(args.duration ?? 120, duration - from, 120);
  const input = (start) => ['-ss', String(sourceStart + start), '-protocol_whitelist', 'file,pipe', '-i', media.path];

  if (name === 'sampleFrames') {
    if (!media.hasVideo) throw new Error('This media has no video stream.');
    const frames = [];
    for (const time of args.times) {
      const local = time - offset;
      if (local < 0 || local >= duration) throw new Error(`Frame time ${time} is outside the selected span.`);
      const width = args.maxEdge ?? 512;
      const { stdout } = await runFfmpeg([
        '-loglevel', 'error', ...input(local), '-map', '0:v:0', '-frames:v', '1',
        '-vf', `scale=${width}:${width}:force_original_aspect_ratio=decrease`,
        '-c:v', 'png', '-f', 'image2pipe', 'pipe:1',
      ]);
      if (!stdout.length) throw new Error(`No video frame could be decoded at ${time}s.`);
      frames.push({ type: 'image', mimeType: 'image/png', data: stdout.toString('base64') });
    }
    return { data: { id: args.id, timeBasis, times: args.times }, images: frames };
  }

  if (span <= 0) throw new Error('Analysis range is outside the selected media.');
  const base = offset + from;
  const window = { start: round(base), end: round(base + span) };
  if (name === 'detectCuts') {
    if (!media.hasVideo) throw new Error('This media has no video stream.');
    const { stdout } = await runFfmpeg([
      '-loglevel', 'error', ...input(from), '-t', String(span), '-an',
      '-vf', `trim=duration=${span},scale=320:-2,select=gt(scene\\,${1 - (args.sensitivity ?? 0.65)}),metadata=print:key=lavfi.scene_score:file=-`,
      '-f', 'null', '-',
    ]);
    const cuts = [...stdout.toString('utf8').matchAll(/pts_time:\s*([\d.]+)\s+lavfi\.scene_score=([\d.]+)/g)]
      .map((match) => ({ time: round(base + Number(match[1])), score: Number(match[2]) }));
    return { id: args.id, timeBasis, window, cuts };
  }

  if (!media.hasAudio) throw new Error('This media has no audio stream.');
  const { stderr } = await runFfmpeg([
    ...input(from), '-t', String(span), '-vn',
    '-af', `atrim=duration=${span},silencedetect=n=${args.thresholdDb ?? -38}dB:d=${args.minDuration ?? 0.45}`,
    '-f', 'null', '-',
  ]);
  const pauses = [];
  let pauseStart = null;
  for (const match of stderr.matchAll(/silence_(start|end):\s*(-?[\d.]+)/g)) {
    const time = Math.max(0, Math.min(span, Number(match[2])));
    if (match[1] === 'start') pauseStart = time;
    else if (pauseStart !== null) {
      pauses.push({ start: round(base + pauseStart), end: round(base + time), duration: round(time - pauseStart) });
      pauseStart = null;
    }
  }
  if (pauseStart !== null) {
    pauses.push({ start: round(base + pauseStart), end: window.end, duration: round(span - pauseStart) });
  }
  return { id: args.id, timeBasis, window, pauses };
}

async function audioPeaks(filePath, duration) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 86400) return [];
  const rate = 8000;
  const samples = Math.max(1, Math.ceil(duration * rate / 480));
  const { stdout } = await runFfmpeg([
    '-loglevel', 'error', '-protocol_whitelist', 'file,pipe', '-i', filePath,
    '-t', String(duration), '-vn', '-map', '0:a:0',
    '-af', 'aresample=' + rate + ',aformat=channel_layouts=mono,asetnsamples=n=' + samples +
      ':p=0,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level,' +
      'ametadata=print:key=lavfi.astats.Overall.Peak_level:file=-',
    '-f', 'null', '-',
  ]);
  return Array.from(stdout.toString('utf8').matchAll(/lavfi\.astats\.Overall\.Peak_level=(-?[\d.]+|-inf)/g),
    (match) => Math.min(1, match[1] === '-inf' ? 0 : 10 ** (Number(match[1]) / 20)));
}

module.exports = { analyzeMedia, audioPeaks };
