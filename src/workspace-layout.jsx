import { useEffect, useRef, useState } from 'react';

const storageKey = 'cutline.workspace.v1';
const defaults = { media: 248, inspector: 276, timeline: 292, showMedia: true, showInspector: true };
const minimum = { media: 184, inspector: 216, timeline: 116 };
const splitterWidth = 12;
const viewerMinimumWidth = 320;
const viewerMinimumHeight = 220;
const headerHeight = 56;
const desktopWidth = 900;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function readPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    return Object.fromEntries(Object.entries(defaults).map(([key, value]) => [
      key,
      typeof saved?.[key] === typeof value && (typeof value !== 'number' || Number.isFinite(saved[key])) ? saved[key] : value,
    ]));
  } catch {
    return defaults;
  }
}

export function useWorkspaceLayout() {
  const [preferences, setPreferences] = useState(readPreferences);
  const [viewport, setViewport] = useState(() => ({ width: innerWidth, height: innerHeight }));
  const [compactPanel, setCompactPanel] = useState(null);

  useEffect(() => {
    const resize = () => setViewport({ width: innerWidth, height: innerHeight });
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try { localStorage.setItem(storageKey, JSON.stringify(preferences)); } catch { /* Private storage is optional. */ }
    }, 160);
    return () => window.clearTimeout(timer);
  }, [preferences]);

  const compact = viewport.width < desktopWidth;
  const showMedia = compact ? compactPanel === 'media' : preferences.showMedia;
  const showInspector = compact ? compactPanel === 'inspector' : preferences.showInspector;
  const sideSpace = viewport.width - viewerMinimumWidth - splitterWidth * (Number(showMedia) + Number(showInspector));
  const mediaWidth = clamp(preferences.media, minimum.media, Math.max(minimum.media, Math.min(440, sideSpace - (showInspector ? minimum.inspector : 0))));
  const inspectorWidth = clamp(preferences.inspector, minimum.inspector, Math.max(minimum.inspector, Math.min(480, sideSpace - (showMedia ? mediaWidth : 0))));
  const limits = {
    media: [minimum.media, Math.max(minimum.media, Math.min(440, sideSpace - (showInspector ? inspectorWidth : 0)))],
    inspector: [minimum.inspector, Math.max(minimum.inspector, Math.min(480, sideSpace - (showMedia ? mediaWidth : 0)))],
    timeline: [minimum.timeline, Math.max(minimum.timeline, viewport.height - headerHeight - splitterWidth - viewerMinimumHeight)],
  };
  const timelineHeight = clamp(preferences.timeline, ...limits.timeline);
  const sizes = { media: mediaWidth, inspector: inspectorWidth, timeline: timelineHeight };

  const resizePanel = (id, value) => {
    const size = Math.round(clamp(value, ...limits[id]));
    setPreferences((current) => {
      if (current[id] === size) return current;
      const next = { ...current, [id]: size };
      if (id === 'media' && showInspector) next.inspector = inspectorWidth;
      if (id === 'inspector' && showMedia) next.media = mediaWidth;
      return next;
    });
  };
  const togglePanel = (id) => {
    if (compact) {
      setCompactPanel((current) => current === id ? null : id);
      return;
    }
    const key = id === 'media' ? 'showMedia' : 'showInspector';
    setPreferences((current) => ({ ...current, [key]: !current[key] }));
  };

  return {
    compact,
    compactPanel: compact ? compactPanel : null,
    showMedia,
    showInspector,
    sizes,
    limits,
    resizePanel,
    togglePanel,
    reset: () => {
      setPreferences(defaults);
      setCompactPanel(null);
    },
    style: {
      '--media-panel-width': compact || !showMedia ? '0px' : `${mediaWidth}px`,
      '--inspector-width': compact || !showInspector ? '0px' : `${inspectorWidth}px`,
      '--media-divider-width': compact || !showMedia ? '0px' : `${splitterWidth}px`,
      '--inspector-divider-width': compact || !showInspector ? '0px' : `${splitterWidth}px`,
      '--timeline-height': `${timelineHeight}px`,
      '--splitter-size': `${splitterWidth}px`,
    },
  };
}

export function PanelDivider({ panel, label, controls, layout }) {
  const drag = useRef(null);
  const horizontal = panel === 'timeline';
  const direction = panel === 'media' ? 1 : -1;
  const [min, max] = layout.limits[panel];
  const size = layout.sizes[panel];
  const position = (event) => horizontal ? event.clientY : event.clientX;

  return (
    <div
      className={`panel-divider panel-divider-${panel}`}
      role="separator"
      aria-label={label}
      aria-controls={controls}
      aria-orientation={horizontal ? 'horizontal' : 'vertical'}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      aria-valuetext={`${size} pixels`}
      tabIndex={0}
      title={`${label}. Drag or use the arrow keys. Double-click to reset.`}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { start: position(event), size };
        event.preventDefault();
      }}
      onPointerMove={(event) => {
        if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
          layout.resizePanel(panel, drag.current.size + direction * (position(event) - drag.current.start));
        }
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onDoubleClick={() => layout.resizePanel(panel, defaults[panel])}
      onKeyDown={(event) => {
        const previous = horizontal ? 'ArrowUp' : 'ArrowLeft';
        const next = horizontal ? 'ArrowDown' : 'ArrowRight';
        const step = event.shiftKey ? 32 : 8;
        const target = { [previous]: size - step * direction, [next]: size + step * direction, Home: min, End: max, Enter: defaults[panel] }[event.key];
        if (target === undefined) return;
        event.preventDefault();
        layout.resizePanel(panel, target);
      }}
    />
  );
}
