const round = (value) => Math.round(value * 1000) / 1000;
const endOf = (clip) => round(clip.start + clip.sourceEnd - clip.sourceStart);

export function createCutPlan(project, { id, keep, reason }) {
  const clip = project.clips.find((item) => item.id === id && item.trackId === 'video-main');
  if (!clip) throw new Error('Choose a clip on the main video track.');
  if (project.clips.some((item) => item.trackId !== 'video-main')) {
    throw new Error('Cut plans currently require a project with only main-track clips.');
  }
  const ranges = keep.map(({ start, end }) => ({ start: round(start), end: round(end) }));
  let previousEnd = clip.start;
  let retained = 0;
  for (const { start, end } of ranges) {
    if (start < previousEnd || end > endOf(clip) || round(end - start) < 0.04) {
      throw new Error('Keep ranges must be ordered, non-overlapping, inside the clip, and at least 0.04s long.');
    }
    previousEnd = end;
    retained += end - start;
  }
  const removed = round(endOf(clip) - clip.start - retained);
  if (removed < 0.04) throw new Error('The plan must remove at least 0.04s.');
  if (project.clips.some((item) => item !== clip && item.start < endOf(clip) && endOf(item) > clip.start)) {
    throw new Error('The target overlaps another clip. Move the overlapping clip before making a cut plan.');
  }
  return { id: crypto.randomUUID(), clipId: id, clipName: clip.name, ranges, reason, removed, retained: round(retained) };
}

export function applyCutPlan(project, plan) {
  const target = project.clips.find((clip) => clip.id === plan.clipId);
  let position = target.start;
  const pieces = plan.ranges.map(({ start, end }, index) => {
    const clip = {
      ...target,
      id: index === 0 ? target.id : crypto.randomUUID(),
      ...(index && target.transitionIn ? { transitionIn: null } : {}),
      name: index === 0 ? target.name : `${target.name} cut ${index + 1}`,
      start: round(position),
      sourceStart: round(target.sourceStart + start - target.start),
      sourceEnd: round(target.sourceStart + end - target.start),
    };
    position += end - start;
    return clip;
  });
  return {
    ...project,
    clips: project.clips.flatMap((clip) => {
      if (clip.id === target.id) return pieces;
      if (clip.start < endOf(target)) return [clip];
      return [{ ...clip, start: round(clip.start - plan.removed) }];
    }),
  };
}
