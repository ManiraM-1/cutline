const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const run = promisify(execFile);
const openclArgs = ['-init_hw_device', 'opencl=cutline:,device_type=gpu', '-filter_hw_device', 'cutline'];
const processingOnCpu = { decode: false, composite: false };
let openclProbe;

function canDecodeOnGpu(clip) {
  return ['video-main', 'overlay-1'].includes(clip.trackId) && !clip.media?.isImage &&
    clip.media?.videoCodec === 'h264' && (!clip.media.pixelFormat || ['yuv420p', 'yuvj420p', 'nv12'].includes(clip.media.pixelFormat));
}

function canCompositeOnGpu(clip) {
  return clip.trackId === 'overlay-1' && Boolean(clip.media) && !clip.keyframes.length;
}

async function probeOpencl() {
  try {
    await run('ffmpeg', [
      '-v', 'error', '-nostdin', ...openclArgs, '-filter_complex_threads', '1',
      '-f', 'lavfi', '-i', 'color=red:s=64x64:r=24:d=0.2',
      '-f', 'lavfi', '-i', 'color=blue@0.5:s=32x32:r=24:d=0.2,format=yuva420p',
      '-filter_complex', '[0:v]hwupload[a];[1:v]hwupload[b];[a][b]overlay_opencl,hwdownload,format=yuv420p',
      '-frames:v', '2', '-f', 'null', '-',
    ], { timeout: 4500, maxBuffer: 16 * 1024, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function selectProcessing(mode, timeline) {
  if (mode === 'cpu' || process.platform !== 'win32') return processingOnCpu;
  const { clips } = timeline;
  const decode = clips.some(canDecodeOnGpu);
  if (!clips.some(canCompositeOnGpu)) return { decode, composite: false };
  if (!openclProbe || Date.now() - openclProbe.time > 600_000) openclProbe = { time: Date.now(), result: probeOpencl() };
  return { decode, composite: await openclProbe.result };
}

function processingInfo({ clips }, processing) {
  const overlays = clips.filter((clip) => clip.trackId === 'overlay-1' && clip.media);
  return {
    decoder: processing.decode ? 'd3d11va' : 'cpu',
    compositor: !overlays.length ? 'none' : !processing.composite ? 'cpu' :
      overlays.every(canCompositeOnGpu) ? 'opencl' : 'mixed',
  };
}

module.exports = { canDecodeOnGpu, canCompositeOnGpu, openclArgs, processingOnCpu, selectProcessing, processingInfo };
