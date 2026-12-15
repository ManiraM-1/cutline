const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);

const softwareEncoder = { id: 'libx264', label: 'CPU (x264)', hardware: false, args: ['-preset', 'medium', '-crf', '18'] };
const gpuEncoders = [
  { id: 'h264_nvenc', label: 'NVIDIA NVENC', args: ['-preset', 'p4', '-rc', 'vbr', '-cq', '20', '-b:v', '0'] },
  { id: 'h264_qsv', label: 'Intel Quick Sync', args: ['-preset', 'medium', '-global_quality', '21', '-pix_fmt', 'nv12'] },
  { id: 'h264_amf', label: 'AMD AMF', args: ['-quality', 'balanced', '-rc', 'cqp', '-qp_i', '20', '-qp_p', '22'] },
  { id: 'h264_mf', label: 'Windows Media Foundation', args: ['-hw_encoding', '1', '-pix_fmt', 'nv12', '-b:v', '12M'] },
].map((encoder) => ({ ...encoder, hardware: true }));

const probes = new Map();

async function probeHardware(canvas) {
  const dimensions = canvas.width + 'x' + canvas.height;
  for (const encoder of gpuEncoders) {
    try {
      await run('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-nostdin',
        '-f', 'lavfi', '-i', 'color=black:s=' + dimensions + ':r=' + canvas.frameRate,
        '-frames:v', '3', '-an', '-c:v', encoder.id, ...encoder.args, '-f', 'null', '-',
      ], { windowsHide: true, timeout: 4500, maxBuffer: 64 * 1024 });
      return encoder;
    } catch {
      // An encoder can be compiled into FFmpeg even when this machine cannot use it.
    }
  }
  return null;
}

function selectEncoder(mode, canvas) {
  if (mode === 'cpu' || process.platform !== 'win32') return Promise.resolve(softwareEncoder);
  const key = canvas.width + 'x' + canvas.height + '@' + canvas.frameRate;
  const cached = probes.get(key);
  if (cached && Date.now() - cached.time < 10 * 60_000) return cached.result;
  if (probes.size >= 16) probes.delete(probes.keys().next().value);
  const result = probeHardware(canvas).then((detected) => detected ?? softwareEncoder);
  probes.set(key, { time: Date.now(), result });
  return result;
}

function encoderInfo(encoder) {
  return { id: encoder.id, label: encoder.label, hardware: encoder.hardware };
}

module.exports = { selectEncoder, softwareEncoder, encoderInfo };
