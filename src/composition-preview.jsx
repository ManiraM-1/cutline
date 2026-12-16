import { useEffect, useRef } from 'react';
import { LutPreview } from './lut-preview.jsx';
import { wrapClipText } from '../electron/text-layout.mjs';
import { gradeFilter } from '../electron/color-grade.mjs';
import { outgoingSource, previousAtCut, transformAt, transitionForClip } from '../electron/timeline-effects.mjs';
import { getTracks, overlayOrder } from '../electron/timeline-tracks.mjs';

function TimelineMedia({ media, clip, displayTime, playing, mediaUrl, className, onError, style, lut, trackType }) {
  const element = useRef(null);
  const isAudio = trackType === 'audio' || !media.hasVideo;
  const volume = trackType === 'overlay' ? 0 : (clip?.volume ?? 1);

  useEffect(() => {
    const player = element.current;
    if (!player || media.isImage) return;

    const sync = () => {
      if (player.readyState < 1) return;
      const target = clip
        ? Math.max(clip.sourceStart, Math.min(clip.sourceEnd - 0.002, clip.sourceStart + displayTime - clip.start))
        : 0;
      if (Math.abs(player.currentTime - target) > (playing ? 0.16 : 0.003)) {
        player.currentTime = target;
      }
      player.volume = Math.max(0, Math.min(1, volume));
      if (playing && player.paused && !player.ended) player.play().catch(() => {});
      if (!playing && !player.paused) player.pause();
    };

    sync();
    player.addEventListener('loadedmetadata', sync);
    return () => player.removeEventListener('loadedmetadata', sync);
  }, [clip, displayTime, media.isImage, playing, volume]);

  const src = mediaUrl(media.path);
  const crossOrigin = lut ? 'anonymous' : undefined;
  const Element = isAudio ? 'audio' : 'video';
  return <>
    {media.isImage
      ? <img className={className} style={style} ref={element} crossOrigin={crossOrigin} src={src} alt="" onError={onError} />
      : <Element className={className} style={style} ref={element} crossOrigin={crossOrigin} src={src} preload="auto" playsInline muted={volume === 0} onError={onError} />}
    {lut && <LutPreview source={element} lut={lut} className={className} style={style} />}
  </>;
}

export function CompositionPreview({ project, playhead, playing, source, mediaUrl, onError, gradeDraft }) {
  const time = project.duration && playhead >= project.duration
    ? Math.max(0, project.duration - 0.001)
    : playhead;
  const active = source ? [] : project.clips
    .filter((clip) => clip.start <= time && time < clip.start + clip.sourceEnd - clip.sourceStart)
    .sort((a, b) => a.start - b.start);
  const tracks = getTracks(project);
  const layers = overlayOrder(tracks);
  const trackTypes = new Map(tracks.map(({ id, type }) => [id, type]));
  const main = active.find((clip) => clip.trackId === 'video-main');
  const transition = main && transitionForClip(main, project.canvas.frameRate);
  const blend = transition ? Math.max(0, Math.min(1, (time - main.start) / transition.duration)) : 1;
  const prior = blend < 1 ? previousAtCut(project.clips, main, project.canvas.frameRate) : null;
  const priorMedia = prior && project.media.find((item) => item.id === prior.mediaId);
  const outgoing = priorMedia && outgoingSource(prior, priorMedia, main.start, transition.duration, project.canvas.frameRate);
  const dip = transition?.type === 'dip-to-black';
  const transformStyle = (clip, proportion = 1) => {
    if (!clip?.keyframes?.length) return undefined;
    const sourceTime = Math.min(clip.sourceEnd, clip.sourceStart + Math.max(0, time - clip.start));
    const { x, y, scale } = transformAt(clip.keyframes, sourceTime);
    return { transform: 'translate(' + x / proportion + '%,' + y / proportion + '%) scale(' + scale / 100 + ')' };
  };
  const renderMedia = (clip, className, style) => {
    const media = project.media.find((item) => item.id === clip?.mediaId);
    const grade = gradeDraft?.id === clip?.id ? gradeDraft.grade : clip?.grade;
    const appearance = { ...style, filter: gradeFilter(grade) };
    const lut = clip?.lutId && project.luts?.find((item) => item.id === clip.lutId);
    return media ? (
      <TimelineMedia key={clip.id} {...{ media, clip, mediaUrl, className, onError, playing, lut }}
        trackType={trackTypes.get(clip.trackId)} style={appearance} displayTime={time} />
    ) : null;
  };

  return (
    <div className="canvas" style={{
      aspectRatio: project.canvas.width + ' / ' + project.canvas.height,
      '--canvas-ratio': project.canvas.width / project.canvas.height,
    }}>
      {source?.hasVideo
        ? <TimelineMedia key={source.id} media={source} mediaUrl={mediaUrl} className="canvas-base" onError={onError} />
        : <>
          {outgoing && (
            <div className="canvas-main-layer" style={{ opacity: dip ? Math.max(0, 1 - blend * 2) : 1 }}>
              {renderMedia(outgoing, 'canvas-base', transformStyle(outgoing))}
            </div>
          )}
          {main && (
            <div className="canvas-main-layer" style={{ opacity: dip ? Math.max(0, blend * 2 - 1) : blend }}>
              {renderMedia(main, 'canvas-base', transformStyle(main))}
            </div>
          )}
        </>}
      {active.filter((clip) => layers.has(clip.trackId) && clip.kind !== 'text')
        .sort((a, b) => layers.get(a.trackId) - layers.get(b.trackId)).map((clip) => (
        <div className="canvas-overlay" key={clip.id} data-position={clip.overlayPosition || 'bottom-right'} style={transformStyle(clip, 0.32)}>
          {renderMedia(clip, 'canvas-overlay-media')}
        </div>
      ))}
      {active.filter((clip) => trackTypes.get(clip.trackId) === 'audio').map((clip) => renderMedia(clip, 'canvas-audio'))}
      {active.filter((clip) => clip.kind === 'text' && (clip.text ?? clip.name)?.trim()).map((clip) => (
        <div key={clip.id} className="canvas-text" data-caption={clip.trackId === 'captions' || undefined}>
          <span>{wrapClipText(clip.text ?? clip.name)}</span>
        </div>
      ))}
    </div>
  );
}
