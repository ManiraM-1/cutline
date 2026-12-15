const round = (value) => Math.round(value * 1000) / 1000;
const endOf = (clip) => round(clip.start + clip.sourceEnd - clip.sourceStart);

function speechSignature({ clips, media }) {
  return JSON.stringify(clips.filter((clip) => clip.trackId === 'video-main').map((clip) => [
    clip.id, clip.start, clip.sourceStart, clip.sourceEnd, clip.volume ?? 1,
    media.find((item) => item.id === clip.mediaId)?.path,
  ]));
}

export function makeTranscript(project, cues) {
  return {
    signature: speechSignature(project),
    cues: cues.map(({ start, end, text }) => ({ id: crypto.randomUUID(), start: round(start), end: round(end), text })),
  };
}

export function readTranscript(project) {
  const { transcript } = project;
  if (!Array.isArray(transcript?.cues)) return { status: 'missing', cues: [] };
  if (transcript.signature !== speechSignature(project)) return { status: 'stale', cues: [] };
  return { status: 'ready', cues: transcript.cues };
}

export function planTranscriptCuts(project, ids, reason = '') {
  const transcript = readTranscript(project);
  if (transcript.status !== 'ready') throw new Error('Generate a transcript for the current Video track first.');
  const selected = new Set(ids);
  const cues = transcript.cues.filter((cue) => selected.has(cue.id)).sort((a, b) => a.start - b.start);
  if (!cues.length || cues.length !== selected.size) throw new Error('Select passages from the current transcript.');
  const ranges = [];
  for (const { start, end } of cues) {
    const last = ranges.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else ranges.push({ start, end });
  }
  return {
    ids: [...selected], reason, ranges, removed: round(ranges.reduce((total, cut) => total + cut.end - cut.start, 0)),
  };
}

function removedThrough(ranges, time) {
  return ranges.reduce((total, cut) => total + Math.max(0, Math.min(time, cut.end) - cut.start), 0);
}

export function applyTranscriptCuts(project, ids) {
  const { ranges } = planTranscriptCuts(project, ids);
  const shifted = (time) => round(time - removedThrough(ranges, time));
  const clips = project.clips.flatMap((clip) => {
    const end = endOf(clip);
    let cursor = clip.start;
    const kept = [];
    for (const cut of ranges) {
      if (cut.end <= cursor) continue;
      if (cut.start >= end) break;
      if (cut.start > cursor) kept.push([cursor, cut.start]);
      cursor = cut.end;
    }
    if (cursor < end) kept.push([cursor, end]);
    return kept.filter(([start, stop]) => round(stop - start) >= 0.04).map(([start, stop], index) => ({
      ...clip, id: index ? crypto.randomUUID() : clip.id,
      start: shifted(start),
      sourceStart: round(clip.sourceStart + start - clip.start),
      sourceEnd: round(clip.sourceStart + stop - clip.start),
      ...(clip.transitionIn && start !== clip.start ? { transitionIn: null } : {}),
    }));
  });
  if (!clips.some((clip) => clip.trackId === 'video-main')) throw new Error('Keep at least one passage or clip on the Video track.');
  const selected = new Set(ids);
  const cues = project.transcript.cues.filter((cue) => !selected.has(cue.id))
    .map((cue) => ({ ...cue, start: shifted(cue.start), end: shifted(cue.end) }))
    .filter(({ start, end }) => round(end - start) >= 0.04);
  return { ...project, clips, transcript: { signature: speechSignature({ ...project, clips }), cues } };
}
