import {
  Bot,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Copy,
  Download,
  Film,
  FolderOpen,
  Eye,
  EyeOff,
  Import,
  Layers3,
  Magnet,
  Pause,
  Play,
  Plus,
  Redo2,
  Save,
  Scissors,
  Search,
  PanelTop,
  Trash2,
  Undo2,
  WandSparkles,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { applyCutPlan, createCutPlan } from './cut-plan.js';
import { PanelDivider, useWorkspaceLayout } from './workspace-layout.jsx';

const desktopBridge = window.cutline ?? {
  openMedia: async () => [],
  openProject: async () => null,
  saveProject: async () => null,
  exportVideo: async () => null,
  runAutoEdit: async () => { throw new Error('Open the Windows app to run automatic editing.'); },
  cancelAutoEdit: async () => {},
  onAutoEditProgress: () => () => {},
  mediaUrl: (path) => path,
  onExportProgress: () => () => {},
  getAutomationStatus: async () => ({ available: false, enabled: false, toolCount: 0 }),
  setAutomationEnabled: async () => ({ available: false, enabled: false, toolCount: 0 }),
  syncAutomationState: () => {},
  respondAutomationCommand: () => {},
  onAutomationCommand: () => () => {},
};

const tracks = [
  { id: 'overlay-1', name: 'Overlay', icon: Layers3 },
  { id: 'video-main', name: 'Video', icon: Film },
  { id: 'captions', name: 'Captions', icon: Scissors },
  { id: 'audio-1', name: 'Audio', icon: Volume2 },
];

const initialProject = {
  name: 'Untitled project',
  canvas: { width: 1080, height: 1920, aspect: '9:16', frameRate: 30 },
  media: [],
  clips: [],
  duration: 0,
};

const demoMedia = {
  id: 'demo-media',
  path: '/sample.mp4',
  name: 'Signal study.mp4',
  duration: 8,
  bytes: 0,
  width: 1080,
  height: 1920,
  frameRate: 30,
  videoCodec: 'h264',
  audioCodec: 'aac',
  hasVideo: true,
  hasAudio: true,
};

const demoProject = {
  ...initialProject,
  name: 'Signal study',
  media: [demoMedia],
  clips: [
    {
      id: 'demo-clip-a',
      mediaId: demoMedia.id,
      trackId: 'video-main',
      start: 0,
      sourceStart: 0,
      sourceEnd: 4.25,
      name: 'Source pattern',
    },
    {
      id: 'demo-clip-b',
      mediaId: demoMedia.id,
      trackId: 'video-main',
      start: 4.25,
      sourceStart: 4.25,
      sourceEnd: 8,
      name: 'Second movement',
    },
    {
      id: 'demo-title',
      mediaId: null,
      trackId: 'overlay-1',
      start: 0.8,
      sourceStart: 0,
      sourceEnd: 2.8,
      name: 'Signal study',
      kind: 'text',
    },
  ],
  duration: 8,
};

function roundTime(value) {
  return Math.round(value * 1000) / 1000;
}

function clipDuration(clip) {
  return Math.max(0, Number(clip.sourceEnd) - Number(clip.sourceStart));
}

function clipEnd(clip) {
  return Number(clip.start) + clipDuration(clip);
}

function withDuration(project) {
  return {
    ...project,
    duration: project.clips.reduce((maximum, clip) => Math.max(maximum, clipEnd(clip)), 0),
  };
}

function canvasForAspect(aspect, frameRate) {
  const sizes = {
    '9:16': [1080, 1920],
    '16:9': [1920, 1080],
    '1:1': [1080, 1080],
    '4:5': [1080, 1350],
  };
  const [width, height] = sizes[aspect] || sizes['9:16'];
  return { width, height, aspect, frameRate };
}

function splitClipAtTimes(project, clipId, requestedTimes) {
  const target = project.clips.find((clip) => clip.id === clipId);
  if (!target) throw new Error(`Element not found: ${clipId}`);
  const times = [...new Set(requestedTimes.map(Number))]
    .filter((time) => Number.isFinite(time) && time > target.start + 0.04 && time < clipEnd(target) - 0.04)
    .sort((a, b) => a - b);
  if (!times.length) throw new Error('No split time falls inside the element.');

  let pieceStart = target.start;
  let sourceStart = target.sourceStart;
  const pieces = [];
  for (const splitTime of [...times, clipEnd(target)]) {
    const pieceDuration = splitTime - pieceStart;
    pieces.push({
      ...target,
      id: pieces.length === 0 ? target.id : crypto.randomUUID(),
      start: roundTime(pieceStart),
      sourceStart: roundTime(sourceStart),
      sourceEnd: roundTime(sourceStart + pieceDuration),
      name: pieces.length === 0 ? target.name : `${target.name} cut ${pieces.length + 1}`,
    });
    pieceStart = splitTime;
    sourceStart += pieceDuration;
  }

  return {
    project: {
      ...project,
      clips: project.clips.flatMap((clip) => (clip.id === clipId ? pieces : clip)),
    },
    pieces,
  };
}

function useProjectHistory(seed) {
  const [history, setHistory] = useState({ past: [], present: seed, future: [] });

  const commit = useCallback((update) => {
    setHistory((current) => {
      const next = typeof update === 'function' ? update(current.present) : update;
      return { past: [...current.past, current.present], present: withDuration(next), future: [] };
    });
  }, []);

  const replace = useCallback((next) => {
    const present = withDuration(next);
    setHistory({ past: [], present, future: [] });
    return present;
  }, []);

  const undo = useCallback(() => {
    setHistory((current) => {
      if (!current.past.length) return current;
      const previous = current.past.at(-1);
      return {
        past: current.past.slice(0, -1),
        present: previous,
        future: [current.present, ...current.future],
      };
    });
  }, []);

  const redo = useCallback(() => {
    setHistory((current) => {
      if (!current.future.length) return current;
      const [next, ...future] = current.future;
      return { past: [...current.past, current.present], present: next, future };
    });
  }, []);

  return {
    project: history.present,
    commit,
    replace,
    undo,
    redo,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
  };
}

function formatTime(seconds, precise = false) {
  if (!Number.isFinite(seconds)) return '00:00';
  const units = precise ? 100 : 1;
  const time = Math.round(Math.max(0, seconds) * units);
  const minutes = Math.floor(time / (60 * units));
  const remaining = time % (60 * units) / units;
  return `${String(minutes).padStart(2, '0')}:${remaining.toFixed(precise ? 2 : 0).padStart(precise ? 5 : 2, '0')}`;
}

function formatBytes(bytes) {
  if (!bytes) return 'Local file';
  const megabytes = bytes / 1024 / 1024;
  return `${megabytes.toFixed(megabytes > 99 ? 0 : 1)} MB`;
}

function IconButton({ label, children, className = '', ...props }) {
  return (
    <button className={`icon-button ${className}`} type="button" aria-label={label} title={label} {...props}>
      {children}
    </button>
  );
}

function App() {
  const demoMode = new URLSearchParams(window.location.search).has('demo');
  const { project, commit, replace, undo, redo, canUndo, canRedo } = useProjectHistory(
    demoMode ? demoProject : initialProject,
  );
  const [selectedClipId, setSelectedClipId] = useState(demoMode ? 'demo-clip-a' : null);
  const [selectedMediaId, setSelectedMediaId] = useState(demoMode ? demoMedia.id : null);
  const [playhead, setPlayhead] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [snap, setSnap] = useState(true);
  const [draggedClip, setDraggedClip] = useState(null);
  const clipDrag = useRef(null);
  const suppressClipClick = useRef(null);
  const [search, setSearch] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [projectFile, setProjectFile] = useState(null);
  const [savedProject, setSavedProject] = useState(null);
  const [error, setError] = useState(null);
  const [autoEdit, setAutoEdit] = useState({ phase: 'idle' });
  const autoEditRunning = useRef(false);
  const [automationStatus, setAutomationStatus] = useState({ available: false, enabled: false, toolCount: 0 });
  const [automationOpen, setAutomationOpen] = useState(false);
  const [automationBusy, setAutomationBusy] = useState(false);
  const [revealToken, setRevealToken] = useState(false);
  const [copiedField, setCopiedField] = useState(null);
  const [cutPlan, setCutPlan] = useState(null);
  const cutPlanBase = useRef(null);
  const automationDialog = useRef(null);
  const videoRef = useRef(null);
  const pendingPlayback = useRef(null);
  const layout = useWorkspaceLayout();
  const workspaceButton = useRef(null);
  const autoBusy = ['choosing', 'analyzing', 'exporting', 'canceling'].includes(autoEdit.phase);
  const hasVideo = project.clips.some((clip) => clip.trackId === 'video-main');
  const canAutoEdit = hasVideo && !autoBusy && !isImporting && !isExporting;

  const selectedClip = project.clips.find((clip) => clip.id === selectedClipId) ?? null;
  const selectedMedia = project.media.find((media) => media.id === selectedMediaId) ?? null;
  const selectedClipMedia = selectedClip
    ? project.media.find((media) => media.id === selectedClip.mediaId) ?? null
    : null;
  const activeMedia = selectedClipMedia ?? selectedMedia;
  const filteredMedia = project.media.filter((media) => media.name.toLowerCase().includes(search.toLowerCase()));
  const pixelsPerSecond = 52 * zoom;
  const timelineSeconds = Math.max(12, Math.ceil(project.duration + 2));
  const timelineWidth = timelineSeconds * pixelsPerSecond;
  const timelineTicks = useMemo(
    () => {
      const tickStep = Math.max(1, Math.ceil(timelineSeconds / 2000));
      return Array.from({ length: Math.floor(timelineSeconds / tickStep) + 1 }, (_, index) => index * tickStep);
    },
    [timelineSeconds],
  );
  const automationConfig = useMemo(() => JSON.stringify({
    mcpServers: {
      cutline: {
        type: 'streamable-http',
        url: automationStatus.endpoint || 'http://127.0.0.1:19501/mcp',
        headers: { Authorization: `Bearer ${automationStatus.token || 'ENABLE_SERVER_TO_CREATE_TOKEN'}` },
      },
    },
  }, null, 2), [automationStatus.endpoint, automationStatus.token]);
  const publicAutomationConfig = automationConfig.replace(
    `Bearer ${automationStatus.token || 'ENABLE_SERVER_TO_CREATE_TOKEN'}`,
    'Bearer <your token>',
  );
  const hasStalePlan = cutPlan?.status === 'pending' && cutPlanBase.current !== project;
  const closeCompactPanel = () => {
    if (layout.compactPanel) layout.togglePanel(layout.compactPanel);
    workspaceButton.current?.focus();
  };

  const reviewCutPlan = (apply) => {
    if (cutPlan?.status !== 'pending') return;
    if (apply) {
      if (hasStalePlan) return;
      commit(applyCutPlan(project, cutPlan));
      videoRef.current?.pause();
      setSelectedClipId(cutPlan.clipId);
      setPlayhead(project.clips.find((clip) => clip.id === cutPlan.clipId).start);
    }
    cutPlanBase.current = null;
    setCutPlan({ ...cutPlan, status: apply ? 'applied' : 'dismissed' });
  };

  const addMediaToTimeline = useCallback(
    (mediaItems) => {
      if (!mediaItems.length) return;
      commit((current) => {
        let videoCursor = current.clips
          .filter((clip) => clip.trackId === 'video-main')
          .reduce((maximum, clip) => Math.max(maximum, clipEnd(clip)), 0);
        let audioCursor = current.clips
          .filter((clip) => clip.trackId === 'audio-1')
          .reduce((maximum, clip) => Math.max(maximum, clipEnd(clip)), 0);
        const newClips = [];
        for (const media of mediaItems) {
          const trackId = media.hasVideo ? 'video-main' : media.hasAudio ? 'audio-1' : null;
          if (!trackId) continue;
          const cursor = trackId === 'video-main' ? videoCursor : audioCursor;
          const clip = {
            id: crypto.randomUUID(),
            mediaId: media.id,
            trackId,
            start: roundTime(cursor),
            sourceStart: 0,
            sourceEnd: roundTime(media.duration),
            name: media.name.replace(/\.[^.]+$/, ''),
          };
          newClips.push(clip);
          if (trackId === 'video-main') videoCursor += media.duration;
          else audioCursor += media.duration;
        }
        return { ...current, media: [...current.media, ...mediaItems], clips: [...current.clips, ...newClips] };
      });
      setSelectedMediaId(mediaItems[0].id);
      setSelectedClipId(null);
    },
    [commit],
  );

  const importMedia = useCallback(async () => {
    setIsImporting(true);
    setError(null);
    try {
      addMediaToTimeline(await desktopBridge.openMedia());
    } catch (importError) {
      setError(importError.message || 'The selected media could not be imported.');
    } finally {
      setIsImporting(false);
    }
  }, [addMediaToTimeline]);

  const seekTimeline = useCallback((time) => {
    const position = roundTime(Math.max(0, Math.min(project.duration, time)));
    const clip = project.clips.find((item) =>
      item.trackId === 'video-main' && position >= item.start &&
      (position < roundTime(clipEnd(item)) || position === project.duration && position === roundTime(clipEnd(item))),
    );
    pendingPlayback.current = null;
    videoRef.current?.pause();
    setSelectedClipId(clip?.id ?? null);
    setSelectedMediaId(clip?.mediaId ?? null);
    setPlayhead(position);
  }, [project.clips, project.duration]);

  const canSplit = Boolean(selectedClip && playhead > selectedClip.start + 0.04 && playhead < clipEnd(selectedClip) - 0.04);
  const splitAtPlayhead = useCallback(() => {
    if (!canSplit || !selectedClip) return;
    pendingPlayback.current = null;
    videoRef.current?.pause();
    const result = splitClipAtTimes(project, selectedClip.id, [playhead]);
    commit(result.project);
    setSelectedClipId(result.pieces[1].id);
  }, [canSplit, commit, playhead, project, selectedClip]);

  const startClipDrag = (event, clip) => {
    if (event.button !== 0 || !event.isPrimary) return;
    suppressClipClick.current = null;
    const neighbors = project.clips.filter((item) => item.trackId === clip.trackId && item.id !== clip.id);
    clipDrag.current = {
      clip,
      pointer: event.pointerId,
      origin: event.clientX,
      start: clip.start,
      moved: false,
      min: Math.min(clip.start, Math.max(0, ...neighbors.filter((item) => item.start <= clip.start).map(clipEnd))),
      max: Math.max(clip.start, Math.min(timelineSeconds - clipDuration(clip),
        ...neighbors.filter((item) => item.start > clip.start).map((item) => item.start - clipDuration(clip)))),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveClipDrag = (event) => {
    const drag = clipDrag.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    const delta = event.clientX - drag.origin;
    if (!drag.moved && Math.abs(delta) < 5) return;
    drag.moved = true;
    let start = Math.min(drag.max, Math.max(drag.min, drag.clip.start + delta / pixelsPerSecond));
    if (snap) {
      const anchors = [drag.min, drag.max, playhead, playhead - clipDuration(drag.clip)];
      const closest = anchors.filter((time) => time >= drag.min && time <= drag.max)
        .reduce((best, time) => Math.abs(time - start) < Math.abs(best - start) ? time : best, Infinity);
      if (Math.abs(closest - start) * pixelsPerSecond <= 8) start = closest;
    }
    drag.start = roundTime(start);
    setDraggedClip({ id: drag.clip.id, start: drag.start });
  };

  const finishClipDrag = (event, apply) => {
    const drag = clipDrag.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    clipDrag.current = null;
    if (!drag.moved) return;
    setDraggedClip(null);
    suppressClipClick.current = drag.clip.id;
    if (!apply || drag.start === drag.clip.start) return;
    pendingPlayback.current = null;
    videoRef.current?.pause();
    commit((current) => ({
      ...current,
      clips: current.clips.map((item) => item.id === drag.clip.id ? { ...item, start: drag.start } : item),
    }));
    setSelectedClipId(drag.clip.id);
    setSelectedMediaId(drag.clip.mediaId ?? null);
    setPlayhead(drag.start);
  };

  const removeSelectedClip = useCallback(() => {
    if (!selectedClipId) return;
    commit((current) => ({ ...current, clips: current.clips.filter((clip) => clip.id !== selectedClipId) }));
    setSelectedClipId(null);
  }, [commit, selectedClipId]);

  const updateSelectedClip = useCallback(
    (update) => {
      if (!selectedClipId) return;
      commit((current) => ({
        ...current,
        clips: current.clips.map((clip) => (clip.id === selectedClipId ? { ...clip, ...update(clip) } : clip)),
      }));
    },
    [commit, selectedClipId],
  );

  const nudgeClip = useCallback(
    (delta) => {
      updateSelectedClip((clip) => ({ start: roundTime(Math.max(0, clip.start + delta)) }));
    },
    [updateSelectedClip],
  );

  const trimClip = useCallback(
    (side, delta) => {
      updateSelectedClip((clip) => {
        if (side === 'start') {
          const nextStart = Math.min(clip.sourceEnd - 0.04, Math.max(0, clip.sourceStart + delta));
          return { sourceStart: roundTime(nextStart) };
        }
        const media = project.media.find((item) => item.id === clip.mediaId);
        const nextEnd = Math.max(
          clip.sourceStart + 0.04,
          Math.min(media?.duration ?? clip.sourceEnd, clip.sourceEnd + delta),
        );
        return { sourceEnd: roundTime(nextEnd) };
      });
    },
    [project.media, updateSelectedClip],
  );

  const togglePlayback = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !selectedClip || !selectedClipMedia?.hasVideo) return false;
    if (video.paused) {
      const localTime = playhead >= clipEnd(selectedClip) - 0.02 ? 0 : Math.max(0, playhead - selectedClip.start);
      video.currentTime = Math.min(selectedClip.sourceEnd - 0.02, selectedClip.sourceStart + localTime);
      await video.play();
      setIsPlaying(true);
      return !video.paused;
    } else {
      video.pause();
      setIsPlaying(false);
      return false;
    }
  }, [playhead, selectedClip, selectedClipMedia]);

  const resumeNextClip = useCallback(() => {
    const video = videoRef.current;
    const queued = pendingPlayback.current;
    if (!video || video.readyState < 1 || !queued || selectedClipId !== queued.id) return;
    pendingPlayback.current = null;
    video.currentTime = queued.sourceStart;
    video.play().catch(() => setIsPlaying(false));
  }, [selectedClipId]);

  useEffect(() => {
    resumeNextClip();
  }, [resumeNextClip]);

  const advancePlayback = (video) => {
    if (!selectedClip || pendingPlayback.current || (video.paused && !video.ended)) return;
    const end = clipEnd(selectedClip);
    const timelineTime = selectedClip.start + (video.currentTime - selectedClip.sourceStart);
    if (timelineTime < end - 0.03 && !video.ended) {
      setPlayhead(roundTime(Math.max(selectedClip.start, timelineTime)));
      return;
    }
    const next = project.clips.find((clip) => clip.id !== selectedClip.id && clip.trackId === 'video-main' &&
      Math.abs(clip.start - end) <= 0.003 && clipEnd(clip) > end + 0.003);
    if (next && (video.ended || !video.paused) && !autoEditRunning.current) {
      pendingPlayback.current = next;
      video.pause();
      setSelectedClipId(next.id);
      setSelectedMediaId(next.mediaId);
      setPlayhead(next.start);
    } else if (!video.paused || video.ended) {
      video.pause();
      setIsPlaying(false);
      setPlayhead(end);
    }
  };

  const saveProject = useCallback(async () => {
    setError(null);
    try {
      const filePath = await desktopBridge.saveProject(project);
      if (filePath) {
        setProjectFile(filePath);
        setSavedProject(project);
      }
    } catch (saveError) {
      setError(saveError.message || 'The project could not be saved.');
    }
  }, [project]);

  const openProject = useCallback(async () => {
    setError(null);
    try {
      const result = await desktopBridge.openProject();
      if (!result) return;
      videoRef.current?.pause();
      pendingPlayback.current = null;
      setSavedProject(replace(result.project));
      setProjectFile(result.filePath);
      setSelectedClipId(result.project.clips?.[0]?.id ?? null);
      setSelectedMediaId(result.project.media?.[0]?.id ?? null);
      setPlayhead(0);
    } catch (openError) {
      setError(openError.message || 'The project file could not be opened.');
    }
  }, [replace]);

  const exportVideo = useCallback(async () => {
    setError(null);
    setIsExporting(true);
    setExportProgress(0);
    try {
      await desktopBridge.exportVideo(project);
    } catch (exportError) {
      setError(exportError.message || 'The video could not be exported.');
    } finally {
      setIsExporting(false);
    }
  }, [project]);

  const runAutoEdit = async (exportAfter) => {
    if (autoEditRunning.current || !canAutoEdit) return;
    autoEditRunning.current = true;
    pendingPlayback.current = null;
    videoRef.current?.pause();
    setError(null);
    setAutoEdit({ phase: exportAfter ? 'choosing' : 'analyzing', progress: 0 });
    try {
      const result = await desktopBridge.runAutoEdit(project, exportAfter);
      if (result.canceled) {
        setAutoEdit({ phase: 'canceled' });
        return;
      }
      if (result.changed) {
        commit(result.project);
        const first = result.project.clips[0];
        setSelectedClipId(first.id);
        setSelectedMediaId(first.mediaId);
        setPlayhead(first.start);
      }
      setAutoEdit({
        phase: result.exportError ? 'export-failed' : 'done',
        stats: result.stats,
        changed: result.changed,
        filePath: result.filePath,
      });
      if (result.exportError) setError(`The edit is on the timeline. Export failed: ${result.exportError}`);
    } catch (jobError) {
      setAutoEdit({ phase: 'failed', message: jobError.message.replace(/^Error invoking remote method '[^']+': Error: /, '') });
    } finally {
      autoEditRunning.current = false;
    }
  };

  const cancelAutoEdit = async () => {
    setAutoEdit({ phase: 'canceling' });
    try {
      await desktopBridge.cancelAutoEdit();
    } catch (cancelError) {
      setError(cancelError.message);
    }
  };

  const stats = autoEdit.stats;
  let autoEditStatus = '';
  if (autoEdit.phase === 'choosing') autoEditStatus = 'Choose where to save the video.';
  if (autoEdit.phase === 'analyzing') autoEditStatus = `Scanning audio… ${Math.floor(autoEdit.progress * 100)}%`;
  if (autoEdit.phase === 'exporting') autoEditStatus = `Exporting MP4… ${Math.floor(autoEdit.progress * 100)}%`;
  if (autoEdit.phase === 'canceling') autoEditStatus = 'Stopping automatic edit…';
  if (autoEdit.phase === 'canceled') autoEditStatus = 'Automatic edit canceled.';
  if (autoEdit.phase === 'failed') autoEditStatus = autoEdit.message;
  if (stats) {
    if (autoEdit.filePath) autoEditStatus = `MP4 saved · ${stats.secondsRemoved.toFixed(2)}s removed`;
    else if (autoEdit.phase === 'export-failed') autoEditStatus = 'Edit applied to the timeline. Export failed.';
    else if (autoEdit.changed) {
      const pauses = `${stats.pauseCount} pause${stats.pauseCount === 1 ? '' : 's'}`;
      const gaps = `${stats.gapCount} gap${stats.gapCount === 1 ? '' : 's'}`;
      autoEditStatus = `${stats.secondsRemoved.toFixed(2)}s removed · ${pauses}, ${gaps}`;
    } else autoEditStatus = 'No pauses or timeline gaps found.';
  }

  const toggleAutomation = useCallback(async () => {
    setAutomationBusy(true);
    setError(null);
    try {
      const next = await desktopBridge.setAutomationEnabled(!automationStatus.enabled);
      setAutomationStatus(next);
    } catch (automationError) {
      setError(automationError.message || 'The AI automation server could not be changed.');
    } finally {
      setAutomationBusy(false);
    }
  }, [automationStatus.enabled]);

  const copyAutomationValue = useCallback(async (field, value) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 1600);
    } catch {
      setError('The value could not be copied to the clipboard.');
    }
  }, []);

  useEffect(() => desktopBridge.onExportProgress(setExportProgress), []);
  useEffect(() => desktopBridge.onAutoEditProgress((update) => {
    setAutoEdit((current) => current.phase === 'canceling' || !autoEditRunning.current ? current : update);
  }), []);

  useEffect(() => {
    desktopBridge.getAutomationStatus().then(setAutomationStatus).catch(() => {});
  }, []);

  useEffect(() => {
    desktopBridge.syncAutomationState({
      app: { screen: 'editor', automationEnabled: automationStatus.enabled },
      project,
      projectFile,
      playhead,
      playing: isPlaying,
      selectedClipId,
      selectedMediaId,
      zoom,
      export: { active: isExporting, progress: exportProgress },
    });
  }, [automationStatus.enabled, exportProgress, isExporting, isPlaying, playhead, project, projectFile, selectedClipId, selectedMediaId, zoom]);

  useEffect(() => {
    if (automationOpen && !automationDialog.current.open) automationDialog.current.showModal();
    if (!automationOpen && automationDialog.current?.open) automationDialog.current.close();
  }, [automationOpen]);

  useEffect(() => desktopBridge.onAutomationCommand(async ({ id, name, args = {} }) => {
    const findElement = (elementId) => {
      const element = project.clips.find((clip) => clip.id === elementId);
      if (!element) throw new Error(`Element not found: ${elementId}`);
      return element;
    };
    const elementView = (clip) => ({
      ...clip,
      startTime: clip.start,
      endTime: clipEnd(clip),
      duration: clipDuration(clip),
      selected: clip.id === selectedClipId,
    });
    const paged = (items) => {
      const offset = Math.max(0, Number(args.offset || 0));
      const limit = Math.min(500, Math.max(1, Number(args.limit || 100)));
      return { items: items.slice(offset, offset + limit), total: items.length, offset, limit };
    };

    try {
      let value;
      if (name === 'play' || name === 'togglePlayback') {
        if (!selectedClipMedia?.hasVideo || !videoRef.current) throw new Error('Select a video clip before playing.');
        const playing = name === 'play' && !videoRef.current.paused ? true : await togglePlayback();
        desktopBridge.respondAutomationCommand({ id, ok: true, value: { ok: true, playing } });
        return;
      }
      flushSync(() => {
      switch (name) {
        case '__addMedia':
          addMediaToTimeline([args.media]);
          value = { ok: true, mediaId: args.media.id, addedToTimeline: true };
          break;
        case '__importToMediaBin':
          commit((current) => ({ ...current, media: [...current.media, args.media] }));
          setSelectedMediaId(args.media.id);
          value = { ok: true, mediaId: args.media.id, addedToTimeline: false };
          break;
        case '__projectSaved':
          setProjectFile(args.filePath);
          if (JSON.stringify(project) === args.snapshot) setSavedProject(project);
          value = { ok: true, path: args.filePath };
          break;
        case '__projectSnapshot':
          value = { project, projectFile };
          break;
        case 'appState':
          value = { screen: 'editor', automationEnabled: automationStatus.enabled };
          break;
        case 'newProject':
          if (canUndo || project.clips.length || project.media.length) {
            throw new Error('Close or replace the current project in the editor before creating a new one.');
          }
          replace(initialProject);
          setSelectedClipId(null);
          setSelectedMediaId(null);
          setProjectFile(null);
          setSavedProject(null);
          setPlayhead(0);
          value = { ok: true, title: initialProject.name };
          break;
        case 'title':
          value = { name: project.name };
          break;
        case 'setTitle':
          commit((current) => ({ ...current, name: String(args.name).trim() || current.name }));
          value = { ok: true, name: String(args.name).trim() || project.name };
          break;
        case 'state': {
          const boundaries = [...new Set(project.clips.flatMap((clip) => [clip.start, clipEnd(clip)]))].sort((a, b) => a - b);
          value = {
            time: playhead,
            duration: project.duration,
            playing: isPlaying,
            clipCount: project.clips.length,
            selectedIds: selectedClipId ? [selectedClipId] : [],
            boundaries,
          };
          break;
        }
        case 'clips': {
          let clips = project.clips.filter((clip) => {
            const media = project.media.find((item) => item.id === clip.mediaId);
            return media?.hasVideo;
          });
          if (args.trackId) clips = clips.filter((clip) => clip.trackId === args.trackId);
          if (Number.isFinite(args.rangeStart)) clips = clips.filter((clip) => clipEnd(clip) >= args.rangeStart);
          if (Number.isFinite(args.rangeEnd)) clips = clips.filter((clip) => clip.start <= args.rangeEnd);
          value = paged(clips.map(elementView));
          break;
        }
        case 'elements': {
          let elements = [...project.clips];
          if (args.trackId) elements = elements.filter((clip) => clip.trackId === args.trackId);
          if (Number.isFinite(args.rangeStart)) elements = elements.filter((clip) => clipEnd(clip) >= args.rangeStart);
          if (Number.isFinite(args.rangeEnd)) elements = elements.filter((clip) => clip.start <= args.rangeEnd);
          value = paged(elements.map(elementView));
          break;
        }
        case 'getElement':
          value = elementView(findElement(args.id));
          break;
        case 'getCanvas':
          value = project.canvas;
          break;
        case 'tracks':
          value = tracks.map((track, index) => ({
            id: track.id,
            index,
            name: track.name,
            type: track.id === 'video-main' || track.id === 'overlay-1' ? 'video' : track.id === 'audio-1' ? 'audio' : 'captions',
            elementCount: project.clips.filter((clip) => clip.trackId === track.id).length,
          }));
          break;
        case 'mediaBin':
          value = project.media.map((media) => ({ ...media, referenced: project.clips.some((clip) => clip.mediaId === media.id) }));
          break;
        case 'getCapabilities':
          value = {
            product: 'Cutline',
            compatibilityTarget: 'Edits desktop public automation contract',
            schemaVersion: 'cutline-0.4.0',
            toolCount: automationStatus.toolCount,
            timeUnit: 'seconds',
            coordinateSystem: 'normalized canvas coordinates, origin top-left',
            workflow: ['inspect imported media', 'propose a cut plan', 'review and apply in the app', 'inspect and export'],
            limitations: ['main-track-only compositor', 'no transcription or subject tracking yet', 'no Instagram publishing'],
          };
          break;
        case 'proposeCutPlan': {
          if (cutPlan?.status === 'pending') throw new Error('A cut plan is awaiting review in Cutline.');
          const plan = createCutPlan(project, args);
          cutPlanBase.current = project;
          value = { ...plan, status: 'pending' };
          setCutPlan(value);
          setAutomationOpen(true);
          break;
        }
        case 'getCutPlan':
          value = cutPlan ? { ...cutPlan, status: hasStalePlan ? 'stale' : cutPlan.status } : { status: 'none' };
          break;
        case 'selectById': {
          if (args.addToSelection) throw new Error('Multi-selection is not supported yet.');
          const element = findElement(args.id);
          setSelectedClipId(element.id);
          setSelectedMediaId(element.mediaId || null);
          setPlayhead(element.start);
          value = { ok: true, selectedIds: [element.id] };
          break;
        }
        case 'clearSelection':
          setSelectedClipId(null);
          value = { ok: true, selectedIds: [] };
          break;
        case 'delete':
          if (!selectedClipId) throw new Error('No element is selected.');
          removeSelectedClip();
          value = { ok: true, deletedId: selectedClipId };
          break;
        case 'move': {
          const element = findElement(args.id);
          const start = roundTime(Math.max(0, Number(args.toSeconds)));
          commit((current) => ({ ...current, clips: current.clips.map((clip) => clip.id === element.id ? { ...clip, start } : clip) }));
          value = { ok: true, id: element.id, startTime: start };
          break;
        }
        case 'trim': {
          const element = findElement(args.id);
          const delta = Number(args.deltaSeconds);
          const media = project.media.find((item) => item.id === element.mediaId);
          let update;
          if (args.side === 'start') {
            update = { sourceStart: roundTime(Math.min(element.sourceEnd - 0.04, Math.max(0, element.sourceStart + delta))) };
          } else if (args.side === 'end') {
            update = { sourceEnd: roundTime(Math.max(element.sourceStart + 0.04, Math.min(media?.duration ?? element.sourceEnd, element.sourceEnd + delta))) };
          } else {
            throw new Error('side must be start or end.');
          }
          commit((current) => ({ ...current, clips: current.clips.map((clip) => clip.id === element.id ? { ...clip, ...update } : clip) }));
          value = { ok: true, id: element.id, ...update };
          break;
        }
        case 'split': {
          const target = project.clips.find((clip) => clip.id === selectedClipId)
            || project.clips.find((clip) => clip.trackId === 'video-main' && playhead > clip.start && playhead < clipEnd(clip));
          if (!target) throw new Error('No clip crosses the playhead.');
          const result = splitClipAtTimes(project, target.id, [playhead]);
          commit(result.project);
          setSelectedClipId(result.pieces.at(-1).id);
          value = { ok: true, pieces: result.pieces.map(elementView) };
          break;
        }
        case 'splitAt': {
          const result = splitClipAtTimes(project, args.id, args.times || []);
          commit(result.project);
          setSelectedClipId(result.pieces.at(-1).id);
          value = { ok: true, pieces: result.pieces.map(elementView) };
          break;
        }
        case 'splitClip': {
          const element = findElement(args.id);
          const result = splitClipAtTimes(project, element.id, [element.start + clipDuration(element) / 2]);
          commit(result.project);
          setPlayhead(result.pieces[1].start);
          setSelectedClipId(result.pieces[1].id);
          value = { ok: true, pieces: result.pieces.map(elementView) };
          break;
        }
        case 'duplicate': {
          const element = findElement(args.id);
          const duplicate = {
            ...element,
            id: crypto.randomUUID(),
            start: args.placement === 'sameTime' ? element.start : roundTime(clipEnd(element)),
            name: `${element.name} copy`,
          };
          commit((current) => ({ ...current, clips: [...current.clips, duplicate] }));
          setSelectedClipId(duplicate.id);
          value = { ok: true, element: elementView(duplicate) };
          break;
        }
        case 'setCanvas':
        case 'setAspectRatio':
        case 'setFrameRate': {
          const aspect = name === 'setAspectRatio' ? args.ratio : args.aspect || project.canvas.aspect;
          const frameRate = Number(name === 'setFrameRate' ? args.fps : args.frameRate || project.canvas.frameRate);
          const canvas = canvasForAspect(aspect, frameRate);
          commit((current) => ({ ...current, canvas }));
          value = { ok: true, canvas };
          break;
        }
        case 'undo':
          undo();
          value = { ok: true };
          break;
        case 'redo':
          redo();
          value = { ok: true };
          break;
        case 'pause':
          videoRef.current?.pause();
          setIsPlaying(false);
          value = { ok: true, playing: false };
          break;
        case 'seek': {
          const time = roundTime(Math.min(project.duration, Math.max(0, Number(args.seconds))));
          seekTimeline(time);
          value = { ok: true, time };
          break;
        }
        case 'step': {
          const frames = Math.max(1, Number(args.frames || 1));
          const direction = args.direction === 'backward' ? -1 : 1;
          const time = roundTime(Math.min(project.duration, Math.max(0, playhead + direction * frames / project.canvas.frameRate)));
          seekTimeline(time);
          value = { ok: true, time };
          break;
        }
        case 'jumpToNextClip':
        case 'jumpToPreviousClip': {
          const boundaries = [...new Set(project.clips.flatMap((clip) => [clip.start, clipEnd(clip)]))].sort((a, b) => a - b);
          const time = name === 'jumpToNextClip'
            ? boundaries.find((boundary) => boundary > playhead + 0.001) ?? project.duration
            : [...boundaries].reverse().find((boundary) => boundary < playhead - 0.001) ?? 0;
          seekTimeline(time);
          value = { ok: true, time };
          break;
        }
        case 'getZoom':
          value = { level: zoom };
          break;
        case 'setZoom': {
          const level = Math.min(2.2, Math.max(0.6, Number(args.level)));
          setZoom(level);
          value = { ok: true, level };
          break;
        }
        default:
          throw new Error(`Tool is not implemented in this build: ${name}`);
      }
      });
      desktopBridge.respondAutomationCommand({ id, ok: true, value });
    } catch (commandError) {
      desktopBridge.respondAutomationCommand({ id, ok: false, error: commandError.message || String(commandError) });
    }
  }), [addMediaToTimeline, automationStatus.enabled, automationStatus.toolCount, canUndo, commit, cutPlan, hasStalePlan, isPlaying, playhead, project, projectFile, redo, removeSelectedClip, replace, seekTimeline, selectedClipId, selectedClipMedia, togglePlayback, undo, zoom]);

  const syncPreviewTime = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.readyState < 1 || !video.paused || pendingPlayback.current || !selectedClip || !selectedClipMedia) return;
    const nextTime = Math.min(selectedClip.sourceEnd - 0.01, selectedClip.sourceStart + Math.max(0, playhead - selectedClip.start));
    if (Math.abs(video.currentTime - nextTime) > 0.002) video.currentTime = Math.max(0, nextTime);
  }, [playhead, selectedClip, selectedClipMedia]);

  useEffect(() => { syncPreviewTime(); }, [syncPreviewTime]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.defaultPrevented || autoEditRunning.current || automationOpen ||
          event.target.closest?.('input, select, textarea, [contenteditable="true"], [popover]:popover-open')) return;
      if (event.code === 'Space' && !event.target.closest?.('button:not(.timeline-clip)')) {
        event.preventDefault();
        togglePlayback().catch((error) => setError(error.message));
      }
      const key = event.key.toLowerCase();
      const modified = event.ctrlKey || event.metaKey;
      if (key === 's' && !modified) splitAtPlayhead();
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedClipId) {
        event.preventDefault();
        removeSelectedClip();
      }
      if (modified && key === 's') {
        event.preventDefault();
        saveProject();
      }
      if (modified && key === 'z') {
        event.preventDefault();
        event.shiftKey ? redo() : undo();
      }
      if (modified && key === 'y') {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [automationOpen, redo, removeSelectedClip, saveProject, selectedClipId, splitAtPlayhead, togglePlayback, undo]);

  return (
    <div className="app-shell" style={layout.style} data-compact={layout.compact || undefined}>
      <a className="skip-link" href="#editor-workbench">
        Skip to editor
      </a>
      <header className="topbar">
        <div className="brand" aria-label="Cutline home">
          <span className="brand-mark" aria-hidden="true" />
          <span>cutline</span>
        </div>
        <div className="project-identity">
          <input
            className="project-name"
            aria-label="Project name"
            value={project.name}
            disabled={autoBusy}
            onChange={(event) => commit((current) => ({ ...current, name: event.target.value }))}
          />
          <span className="project-file" title={projectFile || ''}>
            {projectFile && project === savedProject ? 'Saved locally' : 'Unsaved'}
          </span>
        </div>
        <div className="topbar-actions">
          <IconButton label="Workspace layout" ref={workspaceButton} popoverTarget="workspace-layout-menu">
            <PanelTop size={17} aria-hidden="true" />
          </IconButton>
          <IconButton label="Open project" onClick={openProject} disabled={autoBusy}>
            <FolderOpen size={17} />
          </IconButton>
          <IconButton label="Save project" onClick={saveProject} disabled={autoBusy}>
            <Save size={17} />
          </IconButton>
          <button
            className="automation-button"
            type="button"
            onClick={() => setAutomationOpen(true)}
            disabled={autoBusy}
            aria-label={`AI tools ${automationStatus.enabled ? 'enabled' : 'disabled'}`}
          >
            <Bot size={17} />
            <span>Connect AI</span>
            <small>{automationStatus.enabled ? automationStatus.toolCount : 'Off'}</small>
          </button>
          <span className="toolbar-separator" aria-hidden="true" />
          <IconButton label="Undo" onClick={undo} disabled={!canUndo || autoBusy}>
            <Undo2 size={17} />
          </IconButton>
          <IconButton label="Redo" onClick={redo} disabled={!canRedo || autoBusy}>
            <Redo2 size={17} />
          </IconButton>
          <button
            className="primary-button export-button"
            type="button"
            onClick={exportVideo}
            disabled={!hasVideo || isExporting || autoBusy}
            aria-busy={isExporting}
          >
            <Download size={17} />
            {isExporting ? `Exporting ${Math.round(exportProgress * 100)}%` : 'Export video'}
          </button>
        </div>
      </header>

      <section className="workspace-menu" id="workspace-layout-menu" popover="auto" aria-label="Workspace layout">
        <div className="workspace-menu-heading">
          <h2>Workspace layout</h2>
          <IconButton label="Close workspace layout" popoverTarget="workspace-layout-menu" popoverTargetAction="hide">
            <X size={16} aria-hidden="true" />
          </IconButton>
        </div>
        <div className="workspace-menu-panels">
          <button className="secondary-button" type="button" aria-pressed={layout.showMedia} onClick={() => layout.togglePanel('media')}>Media</button>
          <button className="secondary-button" type="button" aria-pressed={layout.showInspector} onClick={() => layout.togglePanel('inspector')}>Inspector</button>
        </div>
        {[
          ['timeline', 'Timeline height'],
          ...(!layout.compact && layout.showMedia ? [['media', 'Media width']] : []),
          ...(!layout.compact && layout.showInspector ? [['inspector', 'Inspector width']] : []),
        ].map(([id, label]) => (
          <label className="workspace-slider" key={id}>
            <span>{label}</span>
            <span className="workspace-slider-size">{layout.sizes[id]} px</span>
            <input
              type="range"
              min={layout.limits[id][0]}
              max={layout.limits[id][1]}
              value={layout.sizes[id]}
              onChange={(event) => layout.resizePanel(id, Number(event.target.value))}
            />
          </label>
        ))}
        <button className="text-button workspace-reset" type="button" onClick={layout.reset}>Reset layout</button>
      </section>

      {error && (
        <div className="error-banner" role="alert">
          <CircleAlert size={17} />
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}

      <dialog
        className="automation-dialog"
        ref={automationDialog}
        aria-labelledby="automation-title"
        onClose={() => {
          setAutomationOpen(false);
          setRevealToken(false);
        }}
      >
            <header className="dialog-heading">
              <div>
                <span className="dialog-icon" aria-hidden="true"><Bot size={20} /></span>
                <div>
                  <h2 id="automation-title">AI workspace</h2>
                  <p>Connect an MCP client to inspect footage and propose cuts.</p>
                </div>
              </div>
              <IconButton label="Close AI connection" onClick={() => setAutomationOpen(false)}>
                <X size={18} />
              </IconButton>
            </header>

            {cutPlan && (
              <section className="cut-review" aria-label="AI cut plan">
                <div className="cut-review-heading">
                  <h3>{cutPlan.clipName}</h3>
                  <span>{hasStalePlan ? 'Timeline changed' : cutPlan.status === 'pending' ? 'Awaiting review' : cutPlan.status === 'applied' ? 'Applied' : 'Dismissed'}</span>
                </div>
                <p>{cutPlan.reason}</p>
                <div className="cut-review-duration">
                  <span>Keep <strong>{formatTime(cutPlan.retained, true)}</strong></span>
                  <span>Remove <strong>{formatTime(cutPlan.removed, true)}</strong></span>
                </div>
                <ol aria-label="Kept ranges">
                  {cutPlan.ranges.map(({ start, end }) => <li key={start}>{formatTime(start, true)} to {formatTime(end, true)}</li>)}
                </ol>
                {cutPlan.status === 'pending' && (
                  <div className="button-row">
                    <button className="secondary-button" type="button" onClick={() => reviewCutPlan(false)}>Dismiss plan</button>
                    <button className="primary-button" type="button" onClick={() => reviewCutPlan(true)} disabled={hasStalePlan}>Apply cuts</button>
                  </div>
                )}
              </section>
            )}

            <div className="automation-state">
              <div>
                <strong>{automationStatus.enabled ? 'Automation server is running' : 'Automation server is off'}</strong>
                <span>Local connection with a bearer token. {automationStatus.toolCount || 0} tools available.</span>
              </div>
              <button
                className={automationStatus.enabled || cutPlan?.status === 'pending' ? 'secondary-button' : 'primary-button'}
                type="button"
                onClick={toggleAutomation}
                disabled={automationBusy || !automationStatus.available}
              >
                {automationBusy ? 'Updating' : automationStatus.enabled ? 'Disable server' : 'Enable server'}
              </button>
            </div>

            {automationStatus.error && <p className="dialog-error" role="alert">{automationStatus.error}</p>}

            <div className="connection-fields">
              <label>
                <span id="automation-endpoint-label">MCP endpoint</span>
                <div className="connection-value">
                  <input aria-labelledby="automation-endpoint-label" readOnly value={automationStatus.endpoint || 'http://127.0.0.1:19501/mcp'} />
                  <button type="button" onClick={() => copyAutomationValue('endpoint', automationStatus.endpoint || 'http://127.0.0.1:19501/mcp')}>
                    <Copy size={15} />
                    {copiedField === 'endpoint' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </label>
              <label>
                <span id="automation-token-label">Bearer token</span>
                <div className="connection-value">
                  <input aria-labelledby="automation-token-label" readOnly type={revealToken ? 'text' : 'password'} value={automationStatus.token || ''} />
                  <button type="button" aria-label={revealToken ? 'Hide bearer token' : 'Reveal bearer token'} onClick={() => setRevealToken((visible) => !visible)}>
                    {revealToken ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                  <button type="button" onClick={() => copyAutomationValue('token', automationStatus.token || '')} disabled={!automationStatus.token}>
                    <Copy size={15} />
                    {copiedField === 'token' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </label>
            </div>

            <div className="config-block">
              <div>
                <h3>Client configuration</h3>
                <button type="button" disabled={!automationStatus.enabled} onClick={() => copyAutomationValue('config', automationConfig)}>
                  <Copy size={15} />
                  {copiedField === 'config' ? 'Copied' : 'Copy JSON'}
                </button>
              </div>
              <pre tabIndex={0}><code>{publicAutomationConfig}</code></pre>
            </div>

            <p className="security-note">Give the token only to a client you trust to import files, edit your project, and export video.</p>
      </dialog>

      <main id="editor-workbench" className="workbench" inert={autoBusy}>
        <aside id="workspace-media" className="media-panel" aria-label="Media library" hidden={!layout.showMedia}>
          <div className="panel-heading">
            <div>
              <h2>Media</h2>
              <p>{project.media.length ? `${project.media.length} local file${project.media.length === 1 ? '' : 's'}` : 'Local files only'}</p>
            </div>
            <div className="panel-heading-actions">
              <IconButton label="Import media" onClick={importMedia} disabled={isImporting} aria-busy={isImporting}>
                {isImporting ? <Import className="spin" size={17} /> : <Plus size={17} />}
              </IconButton>
              {layout.compact && <IconButton label="Close media panel" onClick={closeCompactPanel}><X size={17} /></IconButton>}
            </div>
          </div>

          <label className="search-field">
            <span className="visually-hidden">Search media</span>
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              name="media-search"
              placeholder="Search media"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>

          {project.media.length === 0 ? (
            <div className="panel-empty">
              <Film size={28} strokeWidth={1.4} aria-hidden="true" />
              <h3>Your media shelf is empty</h3>
              <p>Import clips from this PC to start a local project.</p>
              <button className="secondary-button" type="button" onClick={importMedia} disabled={isImporting}>
                <Import size={16} />
                Import media
              </button>
            </div>
          ) : filteredMedia.length === 0 ? (
            <div className="panel-empty compact-empty">
              <h3>No matching media</h3>
              <p>Clear the search to see imported files.</p>
              <button className="text-button" type="button" onClick={() => setSearch('')}>
                Clear search
              </button>
            </div>
          ) : (
            <ul className="media-list">
              {filteredMedia.map((media) => (
                <li key={media.id}>
                  <button
                    className="media-item"
                    type="button"
                    aria-pressed={selectedMediaId === media.id}
                    onClick={() => {
                      setSelectedMediaId(media.id);
                      setSelectedClipId(null);
                    }}
                  >
                    <span className="media-thumb" aria-hidden="true">
                      <Film size={20} strokeWidth={1.4} />
                    </span>
                    <span className="media-copy">
                      <strong>{media.name}</strong>
                      <span>{formatTime(media.duration)} · {formatBytes(media.bytes)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        {!layout.compact && layout.showMedia && <PanelDivider panel="media" label="Resize media panel" controls="workspace-media" layout={layout} />}
        <section className="viewer" aria-label="Video preview">
          <div className="viewer-heading">
            <div>
              <h1>{selectedClip?.name || activeMedia?.name || project.name}</h1>
              <p>{project.canvas.width} × {project.canvas.height} · {project.canvas.frameRate} fps</p>
            </div>
            <select
              className="canvas-menu"
              aria-label="Canvas aspect ratio"
              value={project.canvas.aspect}
              onChange={(event) => {
                const aspect = event.target.value;
                commit((current) => ({ ...current, canvas: canvasForAspect(aspect, current.canvas.frameRate) }));
              }}
            >
              <option value="9:16">9:16</option>
              <option value="16:9">16:9</option>
              <option value="1:1">1:1</option>
              <option value="4:5">4:5</option>
            </select>
          </div>

          <div className="viewer-stage">
            {activeMedia?.hasVideo ? (
              <div className="canvas" style={{
                aspectRatio: `${project.canvas.width} / ${project.canvas.height}`,
                '--canvas-ratio': project.canvas.width / project.canvas.height,
              }}>
                <video
                  ref={videoRef}
                  src={desktopBridge.mediaUrl(activeMedia.path)}
                  preload="metadata"
                  playsInline
                  onLoadedMetadata={() => {
                    if (pendingPlayback.current) resumeNextClip();
                    else syncPreviewTime();
                  }}
                  onTimeUpdate={(event) => advancePlayback(event.currentTarget)}
                  onEnded={(event) => advancePlayback(event.currentTarget)}
                  onPause={() => setIsPlaying(false)}
                  onPlay={() => setIsPlaying(true)}
                  onError={() => setError('The preview cannot decode this file. Try H.264 video in an MP4 container.')}
                />
              </div>
            ) : (
                <div className="canvas-empty">
                  <Film size={34} strokeWidth={1.2} aria-hidden="true" />
                  <strong>Nothing on the canvas</strong>
                  <span>Import a video to begin.</span>
                  <button className="secondary-button" type="button" onClick={importMedia} disabled={isImporting}>
                    Import media
                  </button>
                </div>
            )}
          </div>

          <div className="transport" aria-label="Playback controls">
            <span className="timecode num">{formatTime(playhead, true)}</span>
            <div className="transport-main">
              <IconButton label="Previous frame" disabled={!hasVideo || playhead <= 0} onClick={() => seekTimeline(playhead - 1 / project.canvas.frameRate)}>
                <ChevronLeft size={18} />
              </IconButton>
              <IconButton label={isPlaying ? 'Pause' : 'Play'} className="play-button" disabled={!selectedClipMedia?.hasVideo} onClick={() => togglePlayback().catch((error) => setError(error.message))}>
                {isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
              </IconButton>
              <IconButton label="Next frame" disabled={!hasVideo || playhead >= project.duration} onClick={() => seekTimeline(playhead + 1 / project.canvas.frameRate)}>
                <ChevronRight size={18} />
              </IconButton>
            </div>
            <span className="timecode timecode-end num">{formatTime(project.duration, true)}</span>
          </div>
        </section>

        {!layout.compact && layout.showInspector && <PanelDivider panel="inspector" label="Resize inspector panel" controls="workspace-inspector" layout={layout} />}
        <aside id="workspace-inspector" className="inspector" aria-label="Inspector" hidden={!layout.showInspector}>
          <div className="panel-heading inspector-heading">
            <div>
              <h2>Inspector</h2>
              <p>{selectedClip ? 'Clip settings' : selectedMedia ? 'Media details' : 'Project settings'}</p>
            </div>
            {layout.compact && <IconButton label="Close inspector panel" onClick={closeCompactPanel}><X size={17} /></IconButton>}
          </div>

          {selectedClip ? (
            <div className="inspector-content">
              <section className="property-section">
                <div className="property-heading">
                  <h3>Timing</h3>
                  <span>{formatTime(clipDuration(selectedClip), true)}</span>
                </div>
                <dl className="property-list">
                  <div>
                    <dt>Timeline start</dt>
                    <dd className="num">{formatTime(selectedClip.start, true)}</dd>
                  </div>
                  <div>
                    <dt>Source in</dt>
                    <dd className="num">{formatTime(selectedClip.sourceStart, true)}</dd>
                  </div>
                  <div>
                    <dt>Source out</dt>
                    <dd className="num">{formatTime(selectedClip.sourceEnd, true)}</dd>
                  </div>
                </dl>
                <div className="button-row">
                  <button className="secondary-button small-button" type="button" onClick={() => trimClip('start', 0.1)}>
                    Trim in
                  </button>
                  <button className="secondary-button small-button" type="button" onClick={() => trimClip('end', -0.1)}>
                    Trim out
                  </button>
                </div>
              </section>

              <section className="property-section">
                <div className="property-heading">
                  <h3>Position</h3>
                  <span>0.25 s step</span>
                </div>
                <div className="stepper-row">
                  <button type="button" aria-label="Move clip earlier" onClick={() => nudgeClip(-0.25)}>
                    <ChevronLeft size={16} />
                  </button>
                  <span className="num">{formatTime(selectedClip.start, true)}</span>
                  <button type="button" aria-label="Move clip later" onClick={() => nudgeClip(0.25)}>
                    <ChevronRight size={16} />
                  </button>
                </div>
              </section>

              <section className="property-section">
                <div className="property-heading">
                  <h3>Transform</h3>
                  <span>Fit canvas</span>
                </div>
                <dl className="property-list muted-properties">
                  <div>
                    <dt>Scale</dt>
                    <dd>100%</dd>
                  </div>
                  <div>
                    <dt>Rotation</dt>
                    <dd>0°</dd>
                  </div>
                  <div>
                    <dt>Opacity</dt>
                    <dd>100%</dd>
                  </div>
                </dl>
              </section>

              <button className="danger-button" type="button" onClick={removeSelectedClip}>
                <Trash2 size={16} />
                Remove clip
              </button>
            </div>
          ) : selectedMedia ? (
            <div className="inspector-content">
              <section className="property-section">
                <div className="property-heading">
                  <h3>{selectedMedia.name}</h3>
                </div>
                <dl className="property-list">
                  <div><dt>Duration</dt><dd>{formatTime(selectedMedia.duration, true)}</dd></div>
                  <div><dt>Frame</dt><dd>{selectedMedia.width} × {selectedMedia.height}</dd></div>
                  <div><dt>Video</dt><dd>{selectedMedia.videoCodec || 'None'}</dd></div>
                  <div><dt>Audio</dt><dd>{selectedMedia.audioCodec || 'None'}</dd></div>
                </dl>
              </section>
              <button className="secondary-button" type="button" onClick={() => addMediaToTimeline([{ ...selectedMedia, id: crypto.randomUUID() }])}>
                <Plus size={16} />
                Add another copy
              </button>
            </div>
          ) : (
            <div className="inspector-content">
              <section className="property-section">
                <div className="property-heading">
                  <h3>Canvas</h3>
                  <span>{project.canvas.aspect}</span>
                </div>
                <dl className="property-list">
                  <div><dt>Aspect</dt><dd>{project.canvas.aspect}</dd></div>
                  <div><dt>Resolution</dt><dd>{project.canvas.width} × {project.canvas.height}</dd></div>
                  <div><dt>Frame rate</dt><dd>{project.canvas.frameRate} fps</dd></div>
                </dl>
              </section>
              <div className="inspector-empty">
                <strong>Select a clip</strong>
                <span>Timing and transform controls will appear here.</span>
              </div>
            </div>
          )}
        </aside>
      </main>

      <PanelDivider panel="timeline" label="Resize timeline" controls="workspace-timeline" layout={layout} />
      <section id="workspace-timeline" className="timeline" aria-label="Timeline editor">
        <div className="timeline-toolbar">
          <div className="timeline-tools">
            <IconButton label="Split at playhead" onClick={splitAtPlayhead} disabled={!canSplit || autoBusy}>
              <Scissors size={17} />
            </IconButton>
            <IconButton label="Delete selected clip" onClick={removeSelectedClip} disabled={!selectedClip || autoBusy}>
              <Trash2 size={17} />
            </IconButton>
            <span className="toolbar-separator" aria-hidden="true" />
            <button className="magnet-control" type="button" aria-pressed={snap} disabled={autoBusy} onClick={() => setSnap((current) => !current)}>
              <Magnet size={16} />
              Snap
            </button>
            <span className="toolbar-separator" aria-hidden="true" />
            <button
              className="secondary-button auto-edit-button"
              type="button"
              disabled={!canAutoEdit}
              onClick={() => runAutoEdit(false)}
              title="Remove pauses and close gaps across the main video track"
            >
              <WandSparkles size={17} aria-hidden="true" />
              Remove pauses
            </button>
            <button
              className="secondary-button auto-export-button"
              type="button"
              aria-label="Auto-edit and export"
              disabled={!canAutoEdit}
              onClick={() => runAutoEdit(true)}
              title="Remove pauses, close gaps, and export an MP4"
            >
              <Download size={16} aria-hidden="true" />
              <span>Auto-edit &amp; export</span>
            </button>
          </div>
          <div className={`timeline-status${autoEditStatus ? ' has-auto-status' : ''}`}>
            {autoEditStatus ? (
              <div className="auto-edit-feedback">
                <p
                  role={autoEdit.phase === 'failed' ? 'alert' : 'status'}
                  title={autoEdit.filePath || autoEditStatus}
                >
                  {autoEditStatus}
                </p>
                {['analyzing', 'exporting'].includes(autoEdit.phase) && (
                  <button className="text-button" type="button" onClick={cancelAutoEdit}>Cancel</button>
                )}
              </div>
            ) : (
              <>
            <span>{project.clips.length} element{project.clips.length === 1 ? '' : 's'}</span>
            <span>{formatTime(project.duration, true)}</span>
              </>
            )}
          </div>
          <div className="zoom-controls">
            <ZoomOut size={15} aria-hidden="true" />
            <input
              aria-label="Timeline zoom"
              type="range"
              min="0.6"
              max="2.2"
              step="0.1"
              value={zoom}
              onChange={(event) => setZoom(Number(event.target.value))}
            />
            <ZoomIn size={15} aria-hidden="true" />
          </div>
        </div>

        <div className="timeline-scroll" tabIndex={0} aria-label="Timeline tracks" inert={autoBusy}>
            <div className="timeline-content" style={{ '--timeline-content-width': `${timelineWidth}px` }}>
              <div className="track-label ruler-label" aria-hidden="true">Tracks</div>
              <div className="ruler">
                {timelineTicks.map((tick) => (
                  <button
                    className="ruler-tick"
                    key={tick}
                    type="button"
                    aria-label={`Seek to ${tick} seconds`}
                    style={{ transform: `translateX(${tick * pixelsPerSecond}px)` }}
                    onClick={() => seekTimeline(tick)}
                  >
                    {tick % 5 === 0 ? formatTime(tick) : ''}
                  </button>
                ))}
                <div className="playhead" style={{ transform: `translateX(${playhead * pixelsPerSecond}px)` }} aria-hidden="true">
                  <span />
                </div>
              </div>

              {tracks.map(({ id, name, icon: TrackIcon }) => (
                <Fragment key={id}>
                  <div className="track-label" aria-hidden="true">
                    <TrackIcon size={15} />
                    <span>{name}</span>
                  </div>
                <div
                  className="track-lane"
                  role="group"
                  aria-label={`${name} track`}
                  onPointerDown={(event) => {
                    if (event.button !== 0 || event.target !== event.currentTarget) return;
                    const rect = event.currentTarget.getBoundingClientRect();
                    seekTimeline((event.clientX - rect.left) / pixelsPerSecond);
                  }}
                >
                  {project.clips
                    .filter((clip) => clip.trackId === id)
                    .map((clip) => {
                      const media = project.media.find((item) => item.id === clip.mediaId);
                      const moving = draggedClip?.id === clip.id;
                      return (
                        <button
                          className={`timeline-clip ${clip.kind === 'text' ? 'timeline-clip-text' : ''}`}
                          key={clip.id}
                          type="button"
                          aria-pressed={selectedClipId === clip.id}
                          data-dragging={moving || undefined}
                          style={{
                            transform: `translateX(${(moving ? draggedClip.start : clip.start) * pixelsPerSecond}px)`,
                            width: `${Math.max(28, clipDuration(clip) * pixelsPerSecond)}px`,
                          }}
                          onPointerDown={(event) => startClipDrag(event, clip)}
                          onPointerMove={moveClipDrag}
                          onPointerUp={(event) => finishClipDrag(event, true)}
                          onPointerCancel={(event) => finishClipDrag(event, false)}
                          onLostPointerCapture={(event) => finishClipDrag(event, false)}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (suppressClipClick.current === clip.id && event.detail > 0) {
                              suppressClipClick.current = null;
                              return;
                            }
                            pendingPlayback.current = null;
                            videoRef.current?.pause();
                            setSelectedClipId(clip.id);
                            setSelectedMediaId(media?.id ?? null);
                            setPlayhead(clip.start);
                          }}
                        >
                          <span>{clip.name}</span>
                          <small>{formatTime(clipDuration(clip), true)}</small>
                        </button>
                      );
                    })}
                  {!project.clips.some((clip) => clip.trackId === id) && id === 'video-main' && (
                    <button className="lane-empty" type="button" onClick={importMedia}>
                      Import a clip to build the cut
                    </button>
                  )}
                  <div className="playhead" style={{ transform: `translateX(${playhead * pixelsPerSecond}px)` }} aria-hidden="true" />
                </div>
                </Fragment>
              ))}
            </div>
        </div>
      </section>
    </div>
  );
}

export default App;
