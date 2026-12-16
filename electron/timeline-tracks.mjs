const defaultTracks = [
  { id: 'overlay-1', name: 'Overlay', type: 'overlay' },
  { id: 'video-main', name: 'Video', type: 'video' },
  { id: 'captions', name: 'Captions', type: 'captions' },
  { id: 'audio-1', name: 'Audio', type: 'audio' },
];

export const extraTrackLimit = 20;

export function getTracks(project) {
  const extra = Array.isArray(project.extraTracks) ? project.extraTracks : [];
  const ids = new Set(defaultTracks.map(({ id }) => id));
  const valid = extra.slice(0, extraTrackLimit).filter((track) => {
    if (!track || !['overlay', 'audio'].includes(track.type) || typeof track.id !== 'string' ||
        ids.has(track.id) || typeof track.name !== 'string' || !track.name.trim()) return false;
    ids.add(track.id);
    return true;
  });
  return [...valid.filter((track) => track.type === 'overlay'), ...defaultTracks,
    ...valid.filter((track) => track.type === 'audio')];
}

export function canPlaceOnTrack(clip, media, type) {
  if (clip.kind === 'text') return type === 'overlay' || type === 'captions';
  if (type === 'audio') return Boolean(media?.hasAudio);
  return (type === 'video' || type === 'overlay') && Boolean(media?.hasVideo);
}

export function overlayOrder(tracks) {
  return new Map(tracks.filter(({ type }) => type === 'overlay').reverse().map(({ id }, index) => [id, index]));
}
