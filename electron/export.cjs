const fs = require('node:fs/promises');
const path = require('node:path');
const { wrapClipText } = require('./text-layout.mjs');
const { hasGrade, normalizeGrade } = require('./color-grade.mjs');
const { colorFilters, stageLut } = require('./color-render.cjs');
const { canDecodeOnGpu, canCompositeOnGpu, openclArgs, processingOnCpu } = require('./video-processing.cjs');
const { softwareEncoder } = require('./video-encoder.cjs');
const { easingExpression, outgoingSource, previousAtCut, transitionForClip, validateKeyframes } = require('./timeline-effects.mjs');
const { canPlaceOnTrack, getTracks, overlayOrder } = require('./timeline-tracks.mjs');

const videoTrack = 'video-main';
const placements = new Map([
  ['top-left', ['W*0.05', 'H*0.05']],
  ['top-right', ['W-w-W*0.05', 'H*0.05']],
  ['bottom-left', ['W*0.05', 'H-h-H*0.05']],
  ['bottom-right', ['W-w-W*0.05', 'H-h-H*0.05']],
  ['center', ['(W-w)/2', '(H-h)/2']],
]);

function buildTimeline(project, allowMedia) {
  const mediaById = new Map(project.media.map((media) => [media.id, media]));
  const tracks = getTracks(project);
  const trackTypes = new Map(tracks.map(({ id, type }) => [id, type]));
  const clips = project.clips.map((clip) => {
    const { start, sourceStart, sourceEnd, trackId, kind } = clip;
    const duration = sourceEnd - sourceStart;
    if (![start, sourceStart, sourceEnd].every(Number.isFinite) || start < 0 ||
        sourceStart < 0 || duration < 0.039) {
      throw new Error('A clip has an invalid time range. Check its timing before exporting.');
    }
    const media = mediaById.get(clip.mediaId);
    const trackType = trackTypes.get(trackId);
    if (!canPlaceOnTrack(clip, media, trackType)) {
      if (kind !== 'text' && !media) throw new Error('Reimport missing media before exporting.');
      throw new Error('A clip is on a track that does not support its media type.');
    }
    const timing = { id: clip.id, start, sourceStart, sourceEnd, duration, end: start + duration, trackId, trackType };
    if (kind === 'text') {
      const text = String(clip.text ?? clip.name ?? '').trim();
      if (text.length > 160 || text.includes('\0')) throw new Error('A title or caption contains unsupported text.');
      return { ...timing, text: wrapClipText(text) };
    }
    if (!allowMedia(media.path)) throw new Error('Reimport missing media before exporting.');
    if (!media.isImage && (!Number.isFinite(media.duration) || sourceEnd > media.duration + 0.05)) {
      throw new Error('A clip extends beyond its source media. Check its trim before exporting.');
    }
    const volume = Number.isFinite(clip.volume) ? Math.max(0, Math.min(1, clip.volume)) : 1;
    return { ...timing, media, volume, position: clip.overlayPosition,
      lutId: clip.lutId, grade: normalizeGrade(clip.grade), keyframes: validateKeyframes(clip.keyframes), transitionIn: clip.transitionIn };
  }).sort((a, b) => a.start - b.start);

  const main = clips.filter((clip) => clip.trackId === videoTrack);
  if (!main.length) throw new Error('Add at least one video or image to the Video track before exporting.');
  for (let i = 1; i < main.length; i += 1) {
    if (main[i].start < main[i - 1].end - 0.002) {
      throw new Error('Main-track clips overlap. Move clips apart before exporting.');
    }
  }
  return { clips, main, overlayOrder: overlayOrder(tracks), duration: Math.max(...clips.map((clip) => clip.end)) };
}

function interpolate(frames, field, time) {
  let expression = String(frames.at(-1)[field]);
  for (let index = frames.length - 2; index >= 0; index -= 1) {
    const from = frames[index];
    const to = frames[index + 1];
    const progress = 'clip((' + time + '-' + from.time + ')/' + (to.time - from.time) + ',0,1)';
    expression = 'if(lt(' + time + ',' + to.time + '),' + from[field] + '+(' + (to[field] - from[field]) +
      ')*(' + easingExpression(from.easing, progress) + '),' + expression + ')';
  }
  return expression;
}

async function filterGraphArgs(directory, name, graph) {
  if (graph.length < 12000) return ['-filter_complex', graph];
  await fs.writeFile(path.join(directory, name), graph);
  return ['-/filter_complex', name];
}

function exportCanvas(project) {
  const { width = 1080, height = 1920, frameRate = 30 } = project.canvas ?? {};
  if (![width, height].every((side) => Number.isInteger(side) && side >= 2 && side <= 8192 && side % 2 === 0) ||
      ![24, 25, 30, 50, 60].includes(frameRate)) {
    throw new Error('Choose a supported canvas size and frame rate before exporting.');
  }
  return { width, height, frameRate };
}

async function makeExportArgs(project, timeline, workingDirectory, outputPath, encoder = softwareEncoder, processing = processingOnCpu) {
  const { clips, main, duration } = timeline;
  const { width, height, frameRate } = exportCanvas(project);

  const lutFiles = new Map();
  for (const id of new Set(clips.map((clip) => clip.lutId).filter(Boolean))) {
    lutFiles.set(id, await stageLut(project.luts, id, workingDirectory, 'lut-' + lutFiles.size + '.cube'));
  }

  const inputs = [];
  const filters = [];
  const segments = [];
  const hardwareInputs = new Set();
  let inputIndex = 0;
  function addInput(clip) {
    const { media, sourceStart, duration: length } = clip;
    if (processing.decode && canDecodeOnGpu(clip)) {
      inputs.push('-hwaccel', 'd3d11va', '-hwaccel_output_format', 'd3d11');
      hardwareInputs.add(inputIndex);
    }
    if (media.isImage) inputs.push('-loop', '1', '-framerate', String(frameRate));
    else inputs.push('-ss', String(sourceStart));
    inputs.push('-t', String(length + 0.25), '-protocol_whitelist', 'file,pipe', '-i', media.path);
    return inputIndex++;
  }
  function silence(length, label) {
    filters.push('anullsrc=r=48000:cl=stereo,atrim=duration=' + length + '[' + label + ']');
  }
  function blank(length) {
    const index = segments.length;
    filters.push('color=c=black:s=' + width + 'x' + height + ':r=' + frameRate + ':d=' + length + '[v' + index + ']');
    silence(length, 'a' + index);
    segments.push('[v' + index + '][a' + index + ']');
  }
  function normalizeAudio(input, length, volume) {
    return '[' + input + ':a]atrim=duration=' + length + ',asetpts=PTS-STARTPTS,aresample=48000,' +
      'aformat=channel_layouts=stereo,volume=' + volume;
  }

  function visualInput(clip, input, output, { width: fitWidth, height: fitHeight, alpha = false, length = clip.duration }) {
    const frames = clip.keyframes;
    const extension = ',tpad=stop_mode=clone:stop_duration=' + length + ',trim=duration=' + length;
    const fit = 'scale=' + fitWidth + ':' + fitHeight +
      ':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=' + frameRate;
    const correction = colorFilters(clip.grade, lutFiles.get(clip.lutId));
    const download = hardwareInputs.has(input) ? 'hwdownload,format=nv12,' : '';
    const source = ['[' + input + ':v]' + download + 'trim=duration=' + length, 'setpts=PTS-STARTPTS', fit, ...correction].join(',');
    if (!frames.length) {
      const pad = alpha ? '' : ',pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2';
      filters.push(source + pad + ',format=' + (alpha ? 'yuva420p' : 'yuv420p') + extension + '[' + output + ']');
      return;
    }
    const clock = '(t+' + clip.sourceStart + ')';
    const scale = interpolate(frames, 'scale', clock);
    const image = output + 'animated';
    filters.push(source + ',format=yuva420p' + extension + ",scale=w='max(2,trunc(iw*(" + scale +
      ")/200)*2)':h='max(2,trunc(ih*(" + scale + ")/200)*2)':eval=frame[" + (alpha ? output : image) + ']');
    if (alpha) return;
    const black = output + 'black';
    filters.push('color=c=black:s=' + width + 'x' + height + ':r=' + frameRate + ':d=' + length + '[' + black + ']');
    const x = interpolate(frames, 'x', clock);
    const y = interpolate(frames, 'y', clock);
    filters.push('[' + black + '][' + image + "]overlay=x='(W-w)/2+W*(" + x +
      ")/100':y='(H-h)/2+H*(" + y + ")/100':shortest=1:format=yuv420[" + output + ']');
  }

  let cursor = 0;
  for (const clip of main) {
    if (clip.start - cursor > 0.002) blank(clip.start - cursor);
    const index = segments.length;
    const input = addInput(clip);
    const length = clip.duration;
    const transition = transitionForClip(clip, frameRate);
    const incoming = transition ? 'incoming' + index : 'v' + index;
    visualInput(clip, input, incoming, { width, height });
    if (transition) {
      const previous = previousAtCut(main, clip, frameRate);
      const outgoing = 'outgoing' + index;
      const handleLength = transition.duration + 1 / frameRate;
      if (previous) {
        const handle = outgoingSource(previous, previous.media, clip.start, handleLength, frameRate);
        const handleInput = addInput({ ...handle, duration: Math.max(0.04, handle.sourceEnd - handle.sourceStart) });
        visualInput(handle, handleInput, outgoing, { width, height, length: handleLength });
      } else {
        filters.push('color=c=black:s=' + width + 'x' + height + ':r=' + frameRate + ':d=' + handleLength + '[' + outgoing + ']');
      }
      const black = 'if(eq(PLANE,0),16,128)';
      const dip = "custom:expr='if(gte(P,0.5),lerp(" + black + ",A,2*P-1),lerp(" + black + ",B,1-2*P))'";
      const effect = transition.type === 'dip-to-black' ? dip : 'fade';
      filters.push('[' + outgoing + '][' + incoming + ']xfade=transition=' + effect + ':duration=' + transition.duration +
        ':offset=0,fps=' + frameRate + ',format=yuv420p,trim=duration=' + length + '[v' + index + ']');
    }
    if (clip.media.hasAudio && clip.volume > 0) {
      filters.push(normalizeAudio(input, length, clip.volume) + ',apad,atrim=duration=' + length + '[a' + index + ']');
    } else silence(length, 'a' + index);
    segments.push('[v' + index + '][a' + index + ']');
    cursor = clip.end;
  }
  if (duration - cursor > 0.002) blank(duration - cursor);
  filters.push(segments.join('') + 'concat=n=' + segments.length + ':v=1:a=1[vbase][abase]');

  let video = 'vbase';
  const audio = ['[abase]'];
  const overlays = clips.filter((clip) => clip.trackType === 'overlay' && clip.media)
    .sort((a, b) => timeline.overlayOrder.get(a.trackId) - timeline.overlayOrder.get(b.trackId));
  const titles = clips.filter((clip) => clip.text);
  for (const [index, clip] of overlays.entries()) {
    const input = addInput(clip);
    const [x, y] = placements.get(clip.position) ?? placements.get('bottom-right');
    const boxWidth = Math.max(2, Math.floor(width * 0.32 / 2) * 2);
    const boxHeight = Math.max(2, Math.floor(height * 0.32 / 2) * 2);
    const picture = 'picture' + index;
    const result = 'layer' + index;
    const pictureInput = picture + 'input';
    visualInput(clip, input, pictureInput, { width: boxWidth, height: boxHeight, alpha: true });
    if (processing.composite && canCompositeOnGpu(clip)) {
      // Overlay a full-size transparent plate so OpenCL sees the same layer throughout the export.
      const firstFrame = Math.ceil(clip.start * frameRate - 1e-7);
      const frameCount = Math.max(0, Math.ceil(clip.end * frameRate - 1e-7) - firstFrame);
      if (!frameCount) {
        filters.push('[' + pictureInput + ']nullsink');
        continue;
      }
      const pad = (expr) => expr.replace(/[WwHh]/g, (term) => ({ W: 'ow', H: 'oh', w: 'iw', h: 'ih' })[term]);
      const base = result + 'base';
      const plate = result + 'plate';
      filters.push('[' + video + ']format=yuv420p,hwupload[' + base + ']');
      filters.push('[' + pictureInput + ']trim=end_frame=' + frameCount +
        ',pad=' + width + ':' + height + ':' + pad(x) + ':' + pad(y) + ':color=black@0' +
        ',tpad=start=' + firstFrame + ':stop=' + (Math.ceil(duration * frameRate) + 2) + ':color=black@0,hwupload[' + plate + ']');
      filters.push('[' + base + '][' + plate + ']overlay_opencl,hwdownload,format=yuv420p[' + result + ']');
      video = result;
      continue;
    }
    filters.push('[' + pictureInput + ']setpts=PTS+' + clip.start + '/TB[' + picture + ']');
    const clock = '(t-' + clip.start + '+' + clip.sourceStart + ')';
    const adjustedX = clip.keyframes.length ? x + '+W*(' + interpolate(clip.keyframes, 'x', clock) + ')/100' : x;
    const adjustedY = clip.keyframes.length ? y + '+H*(' + interpolate(clip.keyframes, 'y', clock) + ')/100' : y;
    filters.push('[' + video + '][' + picture + "]overlay=x='" + adjustedX + "':y='" + adjustedY +
      "':eof_action=pass:repeatlast=0:enable='gte(t," + clip.start + ')*lt(t,' + clip.end + ")'[" + result + ']');
    video = result;
  }

  if (titles.length && process.platform === 'win32') {
    const font = path.join(process.env.SystemRoot || 'C:\\Windows', 'Fonts', 'segoeui.ttf');
    await fs.copyFile(font, path.join(workingDirectory, 'caption-font.ttf'));
  }
  for (const [index, clip] of titles.entries()) {
    const filename = 'caption-' + index + '.txt';
    await fs.writeFile(path.join(workingDirectory, filename), clip.text, 'utf8');
    const result = 'title' + index;
    const position = clip.trackId === 'captions' ? 'h-text_h-h*0.09' : '(h-text_h)/2';
    const font = process.platform === 'win32' ? 'fontfile=caption-font.ttf:' : '';
    filters.push('[' + video + ']drawtext=' + font + 'textfile=' + filename + ':expansion=none:fontsize=' +
      Math.max(1, Math.round(width * 0.043)) + ':fontcolor=white:x=(w-text_w)/2:y=' + position +
      ':box=1:boxcolor=black@0.72:boxborderw=' + Math.max(1, Math.round(width * 0.009)) +
      ':enable=\'gte(t,' + clip.start + ')*lt(t,' + clip.end + ')\'[' + result + ']');
    video = result;
  }

  for (const clip of clips.filter((item) => item.trackType === 'audio' && item.volume > 0)) {
    const input = addInput(clip);
    const label = 'mix' + input;
    filters.push(normalizeAudio(input, clip.duration, clip.volume) +
      ',adelay=' + Math.round(clip.start * 1000) + ':all=1[' + label + ']');
    audio.push('[' + label + ']');
  }
  if (audio.length > 1) {
    filters.push(audio.join('') + 'amix=inputs=' + audio.length +
      ':duration=first:normalize=0:dropout_transition=0,alimiter=limit=0.95:level=0:latency=1[aout]');
  }

  const graph = await filterGraphArgs(workingDirectory, 'export.ffgraph', filters.join(';\n'));
  const hasEffects = clips.some((clip) => clip.keyframes?.length || clip.transitionIn || clip.lutId || hasGrade(clip.grade));
  return [
    '-n', '-nostdin', ...(processing.composite ? openclArgs : []), ...(hasEffects || processing.decode || processing.composite ? ['-filter_complex_threads', '1'] : []), ...inputs,
    ...graph, '-map', '[' + video + ']',
    '-map', audio.length > 1 ? '[aout]' : '[abase]',
    '-t', String(duration), '-c:v', encoder.id, ...encoder.args,
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart',
    '-progress', 'pipe:2', '-nostats', outputPath,
  ];
}

module.exports = { buildTimeline, makeExportArgs, filterGraphArgs, exportCanvas };
