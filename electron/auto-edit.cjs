const { randomUUID } = require('node:crypto');
const { detectSpeechPauses } = require('./speech-pauses.cjs');

const toMs = (seconds) => Math.round(seconds * 1000);
const toSeconds = (milliseconds) => milliseconds / 1000;
const mainTrack = 'video-main';

function validateTimeline(project) {
  if (!Array.isArray(project?.clips) || !Array.isArray(project?.media) || !project.clips.length) {
    throw new Error('Import at least one video before running automatic editing.');
  }
  if (project.clips.some((clip) => clip.trackId !== mainTrack)) {
    throw new Error('Automatic editing needs a project with video clips only on the main track.');
  }
  const mediaById = new Map(project.media.map((media) => [media.id, media]));
  const sorted = [...project.clips].sort((a, b) => a.start - b.start);
  let previousEnd = 0;
  return sorted.map((clip) => {
    const media = mediaById.get(clip.mediaId);
    if (!media?.hasVideo) throw new Error('A timeline clip has no available video source.');
    const { start, sourceStart, sourceEnd } = clip;
    if (![start, sourceStart, sourceEnd].every(Number.isFinite) || start < 0 || sourceStart < 0 ||
        sourceEnd <= sourceStart || sourceEnd - media.duration > 0.05) {
      throw new Error('A clip has an invalid time range. Reimport that video before trying again.');
    }
    const duration = toMs(sourceEnd) - toMs(sourceStart);
    const gap = toMs(start) - previousEnd;
    if (gap < -2) throw new Error('Main-track clips overlap. Move them apart before running automatic editing.');
    previousEnd = toMs(start) + duration;
    return { clip, media, duration, gap: Math.max(0, gap) };
  });
}

function keptRanges(duration, pauses, frameRate) {
  const ranges = [];
  const frame = 1000 / frameRate;
  const minKeep = Math.ceil(frame * 2);
  let from = 0;
  for (const pause of pauses) {
    // Round inward to keep both cuts within the detected pause.
    const start = Math.max(from, Math.round(Math.ceil(toMs(pause.start) / frame) * frame));
    const end = pause.end * 1000 >= duration - 1 ? duration : Math.round(Math.floor(toMs(pause.end) / frame) * frame);
    if (end - start < 150) continue;
    if (start > from && start - from < minKeep) continue;
    if (end < duration && duration - end < minKeep) continue;
    if (start > from) ranges.push({ start: from, end: start });
    from = end;
  }
  if (from < duration) ranges.push({ start: from, end: duration });
  return ranges.length ? ranges : [{ start: 0, end: duration }];
}

async function removePauses(project, { signal, onProgress = () => {}, allowMedia = () => true } = {}) {
  const timeline = validateTimeline(project);
  const frameRate = [24, 25, 30, 50, 60].includes(project.canvas?.frameRate) ? project.canvas.frameRate : 30;
  const totalAudioMs = timeline.reduce((total, { media, duration }) => media.hasAudio ? total + duration : total, 0);
  const clips = [];
  const stats = { pauseCount: 0, gapCount: 0, secondsRemoved: 0, preservedQuiet: 0, duration: 0 };
  let audioMsScanned = 0;
  let outputMs = 0;
  let removedMs = 0;
  for (const { clip, media, duration, gap } of timeline) {
    signal?.throwIfAborted();
    if (!allowMedia(media.path)) throw new Error('Reimport the timeline media before editing.');
    const { pauses, whollyQuiet } = media.hasAudio ? await detectSpeechPauses(media.path, clip, {
      signal,
      onProgress: (seconds) => onProgress({ phase: 'analyzing', progress: (audioMsScanned + toMs(seconds)) / totalAudioMs }),
    }) : { pauses: [], whollyQuiet: true };
    if (media.hasAudio) audioMsScanned += duration;
    if (whollyQuiet) stats.preservedQuiet += 1;
    if (gap > 2) stats.gapCount += 1;
    removedMs += gap;
    const ranges = keptRanges(duration, pauses, frameRate);
    let previous = 0;
    const source = toMs(clip.sourceStart);
    ranges.forEach(({ start, end }, index) => {
      if (start > previous) stats.pauseCount += 1;
      removedMs += start - previous;
      clips.push({
        ...clip,
        id: index === 0 ? clip.id : randomUUID(),
        ...(index && clip.transitionIn ? { transitionIn: null } : {}),
        start: toSeconds(outputMs),
        sourceStart: toSeconds(source + start),
        sourceEnd: toSeconds(source + end),
      });
      previous = end;
      outputMs += end - start;
    });
    if (previous < duration) stats.pauseCount += 1;
    removedMs += duration - previous;
    if (totalAudioMs) onProgress({ phase: 'analyzing', progress: audioMsScanned / totalAudioMs });
  }
  stats.duration = toSeconds(outputMs);
  stats.secondsRemoved = toSeconds(removedMs);
  const changed = stats.pauseCount > 0 || stats.gapCount > 0;
  return { project: changed ? { ...project, clips, duration: stats.duration } : project, changed, stats };
}

module.exports = { removePauses, validateTimeline };
