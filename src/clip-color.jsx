import { useEffect, useRef, useState } from 'react';

function ScopeChart({ data, mode }) {
  const canvas = useRef(null);
  useEffect(() => {
    const { columns, levels, histogram, waveform } = data;
    const context = canvas.current.getContext('2d');
    const { width, height } = canvas.current;
    context.fillStyle = '#090d18';
    context.fillRect(0, 0, width, height);
    context.strokeStyle = '#34465c';
    for (const y of [0, 0.25, 0.5, 0.75, 1]) {
      context.beginPath();
      context.moveTo(0, y * (height - 1) + 0.5);
      context.lineTo(width, y * (height - 1) + 0.5);
      context.stroke();
    }
    if (mode === 'histogram') {
      const peak = Math.max(1, ...histogram.flat());
      for (const [channel, color] of ['#ff737d', '#62eda5', '#69a7ff'].entries()) {
        context.strokeStyle = color;
        context.lineWidth = 1.5;
        context.beginPath();
        histogram[channel].forEach((count, level) => {
          const x = level * (width - 1) / (levels - 1);
          const y = (height - 2) * (1 - count / peak) + 1;
          if (level === 0) context.moveTo(x, y);
          else context.lineTo(x, y);
        });
        context.stroke();
      }
    } else {
      for (let level = 0; level < levels; level += 1) {
        for (let x = 0; x < columns; x += 1) {
          const count = waveform[level * columns + x];
          if (!count) continue;
          context.fillStyle = 'rgba(111, 226, 191, ' + Math.min(1, 0.15 + Math.sqrt(count) / 9) + ')';
          context.fillRect(x * width / columns, (levels - 1 - level) * height / levels, width / columns, height / levels);
        }
      }
    }
  }, [data, mode]);
  return <canvas ref={canvas} width={320} height={132} role="img"
    aria-label={mode === 'histogram' ? 'RGB histogram of graded clip' : 'Luma waveform of graded clip'} />;
}

export function ClipColor({ clip, project, time, playing, bridge, onLut, onImport, enabled }) {
  const [mode, setMode] = useState('off');
  const [result, setResult] = useState(null);
  const clipId = clip.id;
  useEffect(() => {
    if (mode === 'off' || playing) return;
    let active = true;
    const timer = setTimeout(() => {
      bridge.getColorScopes(project, clipId, time)
        .then((data) => { if (active) setResult({ project, clipId, time, data }); })
        .catch((error) => {
          if (active) setResult({ project, clipId, time, error: error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') });
        });
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [bridge, clipId, mode, playing, project, time]);

  const current = result?.project === project && result.clipId === clipId && result.time === time ? result : null;
  return (
    <section className="property-section">
      <div className="property-heading"><h3>LUT &amp; scopes</h3></div>
      <label className="clip-field">
        <span>3D LUT</span>
        <select value={clip.lutId ?? ''} onChange={(event) => onLut(event.target.value)}>
          <option value="">None</option>
          {(project.luts ?? []).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      <button type="button" className="secondary-button" disabled={!enabled} onClick={onImport}>Import .cube</button>
      <label className="clip-field">
        <span>Clip scopes</span>
        <select disabled={!enabled} value={mode} onChange={(event) => setMode(event.target.value)}>
          <option value="off">Off</option>
          <option value="histogram">RGB histogram</option>
          <option value="waveform">Luma waveform</option>
        </select>
      </label>
      {mode !== 'off' && <div className="clip-scope">
        {playing ? <p role="status">Pause to sample a frame.</p>
          : current?.error ? <p role="alert">{current.error}</p>
            : current?.data ? <>
              <ScopeChart data={current.data} mode={mode} />
              <p role="status">Luma {current.data.luma.minimum}–{current.data.luma.maximum} / 255</p>
            </> : <p role="status">Sampling frame…</p>}
      </div>}
    </section>
  );
}
