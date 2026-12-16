import { useEffect, useState } from 'react';
import { transformAt } from '../electron/timeline-effects.mjs';

const round = (value) => Math.round(value * 1000) / 1000;

export function ClipEffects({ clip, playhead, frameRate, onTransition, onKeyframe, onRemoveKeyframe, onSeek }) {
  const duration = clip.sourceEnd - clip.sourceStart;
  const transition = clip.transitionIn;
  const [time, setTime] = useState(() => round(Math.max(0, Math.min(duration, playhead - clip.start))));
  const [values, setValues] = useState(() => transformAt(clip.keyframes, clip.sourceStart + time));
  useEffect(() => {
    setValues(transformAt(clip.keyframes, clip.sourceStart + time));
  }, [clip.keyframes, clip.sourceStart, time]);
  const selectedTime = round(clip.sourceStart + time);
  const key = clip.keyframes?.find((frame) => frame.time === selectedTime);
  const visibleFrames = (clip.keyframes ?? []).filter(({ time }) => time >= clip.sourceStart && time <= clip.sourceEnd);

  const selectTime = (position) => {
    const local = round(Math.max(0, Math.min(duration, position)));
    setTime(local);
    setValues(transformAt(clip.keyframes, clip.sourceStart + local));
  };

  return (
    <>
      {clip.trackId === 'video-main' && (
        <section className="property-section">
          <div className="property-heading"><h3>Incoming transition</h3></div>
          <label className="clip-field">
            <span>Style</span>
            <select value={transition?.type ?? 'none'} onChange={(event) => onTransition(event.target.value, transition?.duration ?? 0.5)}>
              <option value="none">Cut</option>
              <option value="dissolve">Cross-dissolve</option>
              <option value="dip-to-black">Dip to black</option>
            </select>
          </label>
          {transition && (
            <label className="clip-field">
              <span>Transition duration (seconds)</span>
              <input type="number" min={0.1} max={Math.max(0.1, Math.min(3, (Math.floor(duration * frameRate) - 1) / frameRate))} step="any"
                key={transition.duration} defaultValue={transition.duration} onBlur={(event) => {
                  const value = event.target.valueAsNumber;
                  if (Number.isFinite(value) && value !== transition.duration) onTransition(transition.type, value);
                  else event.currentTarget.value = String(transition.duration);
                }}
                onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
            </label>
          )}
        </section>
      )}
      <section className="property-section">
        <div className="property-heading">
          <h3>Transform keyframes</h3>
          <span>{visibleFrames.length}</span>
        </div>
        {visibleFrames.length > 0 && (
          <label className="clip-field">
            <span>Saved keyframe</span>
            <select value={key?.time ?? ''} onChange={(event) => {
              if (event.target.value) {
                const local = Number(event.target.value) - clip.sourceStart;
                selectTime(local);
                onSeek(round(clip.start + Math.min(local, duration - 0.001)));
              }
            }}>
              <option value="">New time</option>
              {visibleFrames.map((frame) => (
                <option key={frame.time} value={frame.time}>{round(frame.time - clip.sourceStart)} s</option>
              ))}
            </select>
          </label>
        )}
        <label className="clip-field">
          <span>Keyframe time in clip (seconds)</span>
          <input type="number" key={time} min={0} max={duration} step="any" defaultValue={time}
            onBlur={(event) => {
              if (Number.isFinite(event.target.valueAsNumber)) selectTime(event.target.valueAsNumber);
              else event.target.value = String(time);
            }}
            onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
        </label>
        <div className="keyframe-fields">
          {[['x', 'X (%)', -100, 100], ['y', 'Y (%)', -100, 100], ['scale', 'Scale (%)', 25, 250]].map(([field, label, min, max]) => (
            <label className="clip-field" key={field}>
              <span>{label}</span>
              <input type="number" min={min} max={max} step="any" value={values[field]}
                onChange={(event) => setValues({ ...values, [field]: event.target.value })} />
            </label>
          ))}
        </div>
        <label className="clip-field">
          <span>Motion to next keyframe</span>
          <select value={values.easing ?? 'linear'} onChange={(event) => setValues({ ...values, easing: event.target.value })}>
            <option value="linear">Linear</option>
            <option value="ease-in">Ease in</option>
            <option value="ease-out">Ease out</option>
            <option value="ease-in-out">Ease in and out</option>
            <option value="hold">Hold</option>
          </select>
        </label>
        <div className="effect-actions">
          <button className="secondary-button small-button" type="button" onClick={() => selectTime(playhead - clip.start)}>Use playhead</button>
          <button className="secondary-button small-button" type="button" onClick={() => onKeyframe(clip.start + time, {
            x: values.x === '' ? NaN : Number(values.x),
            y: values.y === '' ? NaN : Number(values.y),
            scale: values.scale === '' ? NaN : Number(values.scale),
            easing: values.easing ?? 'linear',
          })}>{key ? 'Update keyframe' : 'Add keyframe'}</button>
          {key && <button className="secondary-button small-button" type="button" onClick={() => onRemoveKeyframe(clip.start + time)}>Remove keyframe</button>}
        </div>
      </section>
    </>
  );
}
