import { memo, useEffect, useRef, useState } from 'react';

const waveforms = new Map();
let queue = Promise.resolve();

function loadPeaks(media, readPeaks) {
  const key = media.id;
  if (!waveforms.has(key)) {
    if (waveforms.size >= 64) waveforms.delete(waveforms.keys().next().value);
    const pending = queue.then(() => readPeaks(media.path, media.duration)).catch(() => []);
    queue = pending;
    waveforms.set(key, pending);
  }
  return waveforms.get(key);
}

export const TimelineWaveform = memo(function TimelineWaveform({ media, sourceStart, sourceEnd, readPeaks }) {
  const canvas = useRef(null);
  const [peaks, setPeaks] = useState([]);
  useEffect(() => {
    let active = true;
    loadPeaks(media, readPeaks).then((result) => {
      if (active) setPeaks(result);
    });
    return () => { active = false; };
  }, [media, readPeaks]);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !peaks.length || !media.duration) return;
    const draw = () => {
      const width = Math.min(1000, Math.ceil(element.clientWidth));
      const height = element.clientHeight;
      if (!width || !height) return;
      element.width = width;
      element.height = height;
      const context = element.getContext('2d');
      context.fillStyle = getComputedStyle(element).color;
      const start = sourceStart / media.duration * peaks.length;
      const end = sourceEnd / media.duration * peaks.length;
      for (let x = 0; x < width; x += 2) {
        const from = Math.max(0, Math.floor(start + (end - start) * x / width));
        const to = Math.min(peaks.length, Math.ceil(start + (end - start) * (x + 2) / width));
        let peak = 0;
        for (let index = from; index < to; index += 1) peak = Math.max(peak, peaks[index]);
        const bar = Math.max(1, Math.sqrt(peak) * height);
        context.fillRect(x, (height - bar) / 2, 1, bar);
      }
    };
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    draw();
    return () => observer.disconnect();
  }, [media.duration, peaks, sourceEnd, sourceStart]);

  return peaks.length ? <canvas className="clip-waveform" ref={canvas} aria-hidden="true" /> : null;
});
