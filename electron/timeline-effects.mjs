const round = (value) => Math.round(value * 1000) / 1000;
const clipLength = (clip) => clip.sourceEnd - clip.sourceStart;
export const defaultTransform = { x: 0, y: 0, scale: 100 };
export const transitionTypes = ['dissolve', 'dip-to-black'];
export const keyframeLimit = 24;
export const easingModes = ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'hold'];

const fields = { x: [-100, 100], y: [-100, 100], scale: [25, 250] };

export function validateKeyframes(frames = []) {
  if (!Array.isArray(frames) || frames.length > keyframeLimit) throw new Error('A clip can have up to 24 transform keyframes.');
  for (let index = 0; index < frames.length; index += 1) {
    const frame = frames[index];
    if (!frame || !Number.isFinite(frame.time) || frame.time < 0 || frame.time <= (frames[index - 1]?.time ?? -1)) {
      throw new Error('Keyframes must have unique, increasing source times.');
    }
    for (const [field, [min, max]] of Object.entries(fields)) {
      if (!Number.isFinite(frame[field]) || frame[field] < min || frame[field] > max) {
        throw new Error('Keyframe ' + field + ' is out of range.');
      }
    }
    if (frame.easing !== undefined && !easingModes.includes(frame.easing)) throw new Error('Choose a supported keyframe easing.');
  }
  return frames;
}

export function setTransformKeyframe(clip, timelineTime, transform) {
  const duration = clipLength(clip);
  if (!Number.isFinite(timelineTime) || timelineTime < clip.start - 0.001 ||
      timelineTime > clip.start + duration + 0.001) throw new Error('Place the keyframe inside the selected clip.');
  const time = round(Math.max(clip.sourceStart, Math.min(clip.sourceEnd, clip.sourceStart + timelineTime - clip.start)));
  const existing = clip.keyframes?.find((frame) => frame.time === time);
  const { x, y, scale, easing = existing?.easing } = transform;
  const frames = (clip.keyframes ?? []).filter((frame) => frame.time !== time);
  frames.push({ time, x, y, scale, ...(easing === undefined ? {} : { easing }) });
  frames.sort((a, b) => a.time - b.time);
  return validateKeyframes(frames);
}

export function transformAt(frames, time) {
  if (!frames?.length) return defaultTransform;
  const right = frames.findIndex((frame) => frame.time >= time);
  if (right === 0) return frames[0];
  if (right < 0) return frames.at(-1);
  const previous = frames[right - 1];
  const next = frames[right];
  if (time === next.time) return next;
  const t = (time - previous.time) / (next.time - previous.time);
  const ratio = easingProgress(previous.easing, t);
  return {
    x: previous.x + ratio * (next.x - previous.x),
    y: previous.y + ratio * (next.y - previous.y),
    scale: previous.scale + ratio * (next.scale - previous.scale),
  };
}

function easingProgress(easing, t) {
  switch (easing) {
    case 'ease-in': return t * t;
    case 'ease-out': return t * (2 - t);
    case 'ease-in-out': return t * t * (3 - 2 * t);
    case 'hold': return 0;
    default: return t;
  }
}

export function easingExpression(easing, t) {
  // FFmpeg's evaluator uses the same curves over the normalized interval.
  switch (easing) {
    case 'ease-in': return `pow(${t},2)`;
    case 'ease-out': return `1-pow(1-${t},2)`;
    case 'ease-in-out': return `pow(${t},2)*(3-2*${t})`;
    case 'hold': return '0';
    default: return t;
  }
}

export function transitionForClip(clip, frameRate) {
  const transition = clip.transitionIn;
  if (!transition || !transitionTypes.includes(transition.type) || !Number.isFinite(transition.duration) ||
      !Number.isFinite(frameRate) || frameRate <= 0) return null;
  const frames = Math.min(Math.round(transition.duration * frameRate), Math.floor(clipLength(clip) * frameRate) - 1);
  if (frames < 2) return null;
  return { type: transition.type, duration: frames / frameRate };
}

export function setTransition(clip, type, duration, frameRate) {
  if (clip.trackId !== 'video-main') throw new Error('Select a clip on the Video track.');
  if (type === 'none') return null;
  if (!transitionTypes.includes(type) || !Number.isFinite(duration) || duration < 0.1 || duration > 3) {
    throw new Error('Choose a transition duration from 0.1 to 3 seconds.');
  }
  const value = { type, duration: round(duration) };
  const normalized = transitionForClip({ ...clip, transitionIn: value }, frameRate);
  if (!normalized) throw new Error('This clip is too short for a transition.');
  return { type, duration: round(normalized.duration) };
}

export function previousAtCut(clips, current, frameRate) {
  return clips.find((clip) => clip.trackId === 'video-main' && clip.id !== current.id &&
    clip.start < current.start && Math.abs(clip.start + clipLength(clip) - current.start) <= 1 / frameRate + 0.001);
}

export function outgoingSource(clip, media, transitionStart, duration, frameRate) {
  const lastFrame = Math.max(clip.sourceStart, clip.sourceEnd - 1 / frameRate);
  const sourceStart = media?.isImage ? 0 :
    media?.duration - clip.sourceEnd >= 1 / frameRate ? clip.sourceEnd : lastFrame;
  const sourceEnd = media?.isImage ? duration : Math.min(media?.duration ?? clip.sourceEnd, sourceStart + duration);
  return { ...clip, id: clip.id + '-transition', start: transitionStart, sourceStart, sourceEnd, volume: 0 };
}
