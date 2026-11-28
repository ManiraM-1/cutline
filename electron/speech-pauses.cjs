const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');

const sampleRate = 16_000;
const frameSamples = 512;
const contextSamples = 64;
const frameBytes = frameSamples * 4;
const frameDuration = frameSamples / sampleRate;
const quietRms = 10 ** (-38 / 20);
const minimumPause = 0.5;
const padding = 0.12;
let detectorPromise;

function getDetector() {
  detectorPromise ??= (async () => {
    const ort = require('onnxruntime-node');
    const model = await fs.readFile(path.join(__dirname, 'models', 'silero_vad.onnx'));
    const session = await ort.InferenceSession.create(model, {
      executionProviders: ['cpu'],
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
    });
    return { ort, session };
  })().catch((error) => {
    detectorPromise = undefined;
    throw new Error(`The local speech detector could not start. ${error.message}`);
  });
  return detectorPromise;
}

async function detectSpeechPauses(filePath, clip, { signal, onProgress = () => {} } = {}) {
  signal?.throwIfAborted();
  const { ort, session } = await getDetector();
  signal?.throwIfAborted();
  const duration = clip.sourceEnd - clip.sourceStart;
  const decoder = spawn('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    '-ss', String(clip.sourceStart), '-protocol_whitelist', 'file,pipe', '-i', filePath,
    '-map', '0:a:0', '-vn', '-sn', '-dn', '-t', String(duration),
    '-af', 'aresample=async=1:first_pts=0', '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', 'pipe:1',
  ], { windowsHide: true, signal });

  let stderr = '';
  decoder.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-2000); });
  const completed = new Promise((resolve) => {
    decoder.once('error', (error) => resolve({ error }));
    decoder.once('close', (code) => resolve({ code }));
  });
  let state = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
  const sr = new ort.Tensor('int64', BigInt64Array.of(BigInt(sampleRate)), []);
  const window = new Float32Array(contextSamples + frameSamples);
  const input = new ort.Tensor('float32', window, [1, window.length]);
  const quietSpans = [];
  let pending = Buffer.alloc(0);
  let quietFrom = null;
  let frameIndex = 0;
  let hasContent = false;

  function endQuiet(at) {
    if (quietFrom === null) return;
    if (at - quietFrom >= minimumPause) {
      // Preserve a little room on each side of the words or sound.
      quietSpans.push({
        start: quietFrom === 0 ? 0 : quietFrom + padding,
        end: at >= duration - frameDuration ? duration : at - padding,
      });
    }
    quietFrom = null;
  }

  try {
    for await (const chunk of decoder.stdout) {
      const bytes = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let offset = 0;
      for (; offset + frameBytes <= bytes.length; offset += frameBytes) {
        signal?.throwIfAborted();
        let squared = 0;
        for (let sample = 0; sample < frameSamples; sample += 1) {
          const value = bytes.readFloatLE(offset + sample * 4);
          window[contextSamples + sample] = value;
          squared += value * value;
        }
        const result = await session.run({ input, state, sr });
        state = result.stateN;
        window.copyWithin(0, frameSamples, frameSamples + contextSamples);
        const rms = Math.sqrt(squared / frameSamples);
        const likelySpeech = result.output.data[0] >= 0.35;
        const time = frameIndex * frameDuration;
        if (likelySpeech || rms >= quietRms) {
          hasContent = true;
          endQuiet(time);
        } else if (quietFrom === null) {
          quietFrom = time;
        }
        frameIndex += 1;
        if (frameIndex % 16 === 0) onProgress(Math.min(duration, frameIndex * frameDuration));
      }
      pending = bytes.subarray(offset);
    }
    const { code, error } = await completed;
    signal?.throwIfAborted();
    if (error) {
      if (error.code === 'ENOENT') throw new Error('FFmpeg is missing. Install FFmpeg and reopen Cutline.');
      throw error;
    }
    if (code !== 0) throw new Error(stderr.trim() || 'FFmpeg could not read the clip audio.');
    const decoded = Math.min(duration, frameIndex * frameDuration);
    endQuiet(decoded);
    return {
      pauses: hasContent ? quietSpans.filter(({ start, end }) => end - start >= 0.15) : [],
      whollyQuiet: !hasContent,
    };
  } finally {
    if (decoder.exitCode === null && !decoder.killed) decoder.kill();
  }
}

module.exports = { detectSpeechPauses };
