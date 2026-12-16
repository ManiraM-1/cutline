const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { hasGrade, normalizeGrade } = require('./color-grade.mjs');
const { cubeText } = require('./lut.mjs');
const { getTracks } = require('./timeline-tracks.mjs');

const run = promisify(execFile);

async function stageLut(luts, id, directory, filename) {
  if (!id) return null;
  const lut = luts?.find((item) => item.id === id);
  if (!lut) throw new Error('A clip uses a LUT that is missing from the project.');
  const { domainMin, domainMax } = lut;
  await fs.writeFile(path.join(directory, filename), cubeText(lut, { standardDomain: true }), 'utf8');
  return { filename, domainMin, domainMax };
}

function colorFilters(grade, lut) {
  const filters = [];
  if (lut) {
    const { filename, domainMin, domainMax } = lut;
    const customDomain = domainMin.some((value, index) => value !== 0 || domainMax[index] !== 1);
    if (customDomain) {
      // Apply the cube input domain explicitly so FFmpeg and the preview use the same coordinates.
      const normalize = ['r', 'g', 'b'].map((channel, index) => channel +
        "='clip((val/maxval-(" + domainMin[index] + "))/(" + (domainMax[index] - domainMin[index]) + "),0,1)*maxval'");
      filters.push('format=gbrap16le', 'lutrgb=' + normalize.join(':'));
    } else {
      filters.push('format=rgba');
    }
    filters.push('lut3d=file=' + filename + ':interp=trilinear');
  }
  if (hasGrade(grade)) {
    const { exposure, contrast, saturation } = normalizeGrade(grade);
    const level = "clip((clip(val*" + (2 ** exposure) + ",0,maxval)-maxval/2)*" + contrast / 100 + "+maxval/2,0,maxval)";
    const factor = saturation / 100;
    const luma = [0.213, 0.715, 0.072].map((weight) => weight * (1 - factor));
    const matrix = ['r', 'g', 'b'].flatMap((row, rowIndex) =>
      ['r', 'g', 'b'].map((column, colIndex) => row + column + '=' + (luma[colIndex] + (rowIndex === colIndex ? factor : 0))));
    filters.push('format=rgba', "lutrgb=r='" + level + "':g='" + level + "':b='" + level + "'", 'colorchannelmixer=' + matrix.join(':'));
  }
  return filters;
}

const scopeWidth = 128;
const scopeHeight = 72;
const levelBins = 64;

function measureColors(pixels) {
  const histogram = Array.from({ length: 3 }, () => new Array(levelBins).fill(0));
  const waveform = new Array(scopeWidth * levelBins).fill(0);
  let minimum = 255;
  let maximum = 0;
  let sum = 0;
  const count = scopeWidth * scopeHeight;
  for (let index = 0; index < count; index += 1) {
    const offset = index * 3;
    const r = pixels[offset];
    const g = pixels[offset + 1];
    const b = pixels[offset + 2];
    histogram[0][r >> 2] += 1;
    histogram[1][g >> 2] += 1;
    histogram[2][b >> 2] += 1;
    const luma = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    waveform[(luma >> 2) * scopeWidth + index % scopeWidth] += 1;
    minimum = Math.min(minimum, luma);
    maximum = Math.max(maximum, luma);
    sum += luma;
  }
  return { histogram, waveform, columns: scopeWidth, levels: levelBins, luma: { minimum, maximum, mean: Math.round(sum / count) } };
}

async function readColorScopes(project, clipId, time, allowMedia) {
  const clip = project.clips.find((item) => item.id === clipId);
  const media = project.media.find((item) => item.id === clip?.mediaId);
  const type = getTracks(project).find((track) => track.id === clip?.trackId)?.type;
  if (!media?.hasVideo || !allowMedia(media.path) || !['video', 'overlay'].includes(type)) {
    throw new Error('Choose a video or image clip imported into Cutline.');
  }
  const { sourceStart, sourceEnd, start } = clip;
  if (![sourceStart, sourceEnd, start, time].every(Number.isFinite) || sourceStart < 0 || sourceEnd <= sourceStart) {
    throw new Error('The clip has an invalid time range.');
  }
  const rate = media.frameRate > 0 ? media.frameRate : 24;
  const sourceTime = Math.max(sourceStart, Math.min(sourceEnd - 1 / rate, sourceStart + time - start));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cutline-scope-'));
  try {
    const lut = await stageLut(project.luts, clip.lutId, directory, 'scope.cube');
    const filters = [...colorFilters(clip.grade, lut), 'scale=' + scopeWidth + ':' + scopeHeight + ':flags=area', 'format=rgb24'];
    const { stdout } = await run('ffmpeg', [
      '-v', 'error', '-nostdin', '-filter_threads', '1', ...(media.isImage ? [] : ['-ss', String(sourceTime)]),
      '-protocol_whitelist', 'file,pipe', '-i', media.path, '-an', '-vf', filters.join(','),
      '-frames:v', '1', '-f', 'rawvideo', 'pipe:1',
    ], { cwd: directory, windowsHide: true, encoding: 'buffer', maxBuffer: 64 * 1024, timeout: 9000 });
    if (stdout.length !== scopeWidth * scopeHeight * 3) throw new Error('No frame was available at that time.');
    return { clipId, sourceTime, ...measureColors(stdout) };
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

module.exports = { stageLut, colorFilters, readColorScopes };
