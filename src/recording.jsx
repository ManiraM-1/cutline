import { useCallback, useEffect, useRef, useState } from 'react';
import { Circle, Mic, Monitor, Square, Video, X } from 'lucide-react';

const defaultOptions = { mode: 'screen', sourceId: '', microphone: false };

export function useRecording(bridge, onSaved, onError) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState(defaultOptions);
  const [sources, setSources] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState('idle');
  const [savedCount, setSavedCount] = useState(0);
  const [startedAt, setStartedAt] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const job = useRef(null);

  const configure = useCallback((request = {}) => {
    if (phase !== 'idle' || open || job.current) throw new Error('A recording is already in progress.');
    setOptions({ ...defaultOptions, ...request, sourceId: '' });
    setError('');
    setOpen(true);
    return { ok: true, awaitingApproval: true };
  }, [open, phase]);

  useEffect(() => {
    if (!open || options.mode === 'webcam') return;
    let active = true;
    setLoading(true);
    bridge.recordingSources().then((items) => {
      if (!active) return;
      setSources(items);
      setOptions((current) => ({
        ...current, sourceId: items.some(({ id }) => id === current.sourceId) ? current.sourceId : '',
      }));
    }, (cause) => { if (active) setError(cause.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [bridge, open, options.mode]);

  useEffect(() => {
    if (phase !== 'recording') return;
    const tick = () => setElapsed(Math.floor((Date.now() - startedAt) / 1000));
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [phase, startedAt]);

  useEffect(() => {
    if (!savedCount) return;
    const timer = setTimeout(() => setSavedCount(0), 4500);
    return () => clearTimeout(timer);
  }, [savedCount]);

  const stop = useCallback(() => {
    const current = job.current;
    if (!current || !current.running || !current.recorders.length) return { ok: false, state: phase };
    if (current.stopping) return { ok: true, state: 'saving' };
    current.stopping = true;
    setPhase('saving');
    for (const { recorder } of current.recorders) {
      if (recorder.state !== 'inactive') recorder.stop();
    }
    Promise.all(current.recorders.map(({ stopped }) => stopped)).then(async () => {
      await current.writes;
      if (current.error) throw current.error;
      const result = await bridge.finishRecording(current.id);
      onSaved(result);
      setSavedCount(result.media.length);
    }).catch(async (cause) => {
      await bridge.cancelRecording(current.id).catch(() => {});
      onError(cause.message);
    }).finally(() => {
      current.tracks.forEach((track) => track.stop());
      job.current = null;
      setPhase('idle');
    });
    current.tracks.forEach((track) => track.stop());
    return { ok: true, state: 'saving' };
  }, [bridge, onError, onSaved, phase]);

  const start = async () => {
    if (job.current || phase !== 'idle') return;
    const current = { id: null, recorders: [], tracks: new Set(), writes: Promise.resolve(), stopping: false };
    job.current = current;
    setError('');
    setSavedCount(0);
    setPhase('preparing');
    const collect = (stream) => {
      stream.getTracks().forEach((track) => current.tracks.add(track));
      return stream;
    };

    try {
      const prepared = await bridge.beginRecording(options);
      if (!prepared) { job.current = null; setPhase('idle'); return; }
      current.id = prepared.id;
      const wantsScreen = options.mode !== 'webcam';
      const wantsCamera = options.mode !== 'screen';
      const display = wantsScreen ? collect(await navigator.mediaDevices.getDisplayMedia({
        video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { ideal: 30, max: 30 } }, audio: false,
      })) : null;
      const devices = wantsCamera || options.microphone ? collect(await navigator.mediaDevices.getUserMedia({
        video: wantsCamera ? { width: { ideal: 1280, max: 1920 }, height: { ideal: 720, max: 1080 }, frameRate: { ideal: 30, max: 30 } } : false,
        audio: options.microphone,
      })) : null;
      const audio = devices?.getAudioTracks() ?? [];
      const outputs = [];
      if (display) outputs.push(new MediaStream([...display.getVideoTracks(), ...audio]));
      if (wantsCamera) outputs.push(new MediaStream([...devices.getVideoTracks(), ...(display ? [] : audio)]));
      const mimeType = ['video/webm;codecs=vp8,opus', 'video/webm'].find((type) => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error('This Windows build cannot record WebM.');
      outputs.forEach((stream, index) => {
        const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5_000_000 });
        const stopped = new Promise((resolve) => recorder.addEventListener('stop', resolve, { once: true }));
        recorder.addEventListener('dataavailable', (event) => {
          if (!event.data.size) return;
          current.writes = current.writes.then(async () => {
            const bytes = await event.data.arrayBuffer();
            await bridge.appendRecording(current.id, index, bytes);
          }).catch((error) => {
            current.error = error;
            stop();
          });
        });
        recorder.addEventListener('error', (event) => {
          current.error = event.error ?? new Error('Recording stopped unexpectedly.');
          stop();
        });
        current.recorders.push({ recorder, stopped });
      });
      for (const track of current.tracks) track.addEventListener('ended', stop, { once: true });
      if ([...current.tracks].some((track) => track.readyState !== 'live')) throw new Error('The chosen source stopped before capture could start.');
      await bridge.recordingStarted(current.id);
      for (const { recorder } of current.recorders) recorder.start(750);
      current.running = true;
      setOpen(false);
      setStartedAt(Date.now());
      setPhase('recording');
    } catch (cause) {
      current.stopping = true;
      for (const { recorder } of current.recorders) if (recorder.state !== 'inactive') recorder.stop();
      current.tracks.forEach((track) => track.stop());
      if (current.id) await bridge.cancelRecording(current.id).catch(() => {});
      job.current = null;
      setPhase('idle');
      setError(cause.message.replace(/^Error invoking remote method '[^']+': Error: /, ''));
    }
  };

  return { open, close: () => { if (phase === 'idle') setOpen(false); }, configure, options, setOptions,
    sources, loading, error, phase, elapsed, savedCount, start, stop };
}

export function RecordingDialog({ recording }) {
  const dialog = useRef(null);
  const { open, options, sources, phase } = recording;
  useEffect(() => {
    if (open && !dialog.current.open) dialog.current.showModal();
    if (!open && dialog.current.open) dialog.current.close();
  }, [open]);
  const update = (key, value) => recording.setOptions((current) => ({ ...current, [key]: value }));

  return (
    <dialog className="recording-dialog" ref={dialog} aria-labelledby="recording-title"
      onCancel={(event) => { event.preventDefault(); recording.close(); }}>
      <div className="recording-dialog-heading">
        <h2 id="recording-title">Record to Cutline</h2>
        <button className="icon-button" type="button" aria-label="Close recording setup" onClick={recording.close} disabled={phase !== 'idle'}>
          <X size={17} aria-hidden="true" />
        </button>
      </div>
      <div className="recording-fields">
        <label className="clip-field">
          <span>Capture mode</span>
          <select value={options.mode} onChange={(event) => update('mode', event.target.value)} disabled={phase !== 'idle'}>
            <option value="screen">Screen or window</option>
            <option value="webcam">Webcam</option>
            <option value="screen-webcam">Screen and webcam</option>
          </select>
        </label>
        {options.mode !== 'webcam' && (
          <label className="clip-field">
            <span>Screen or window to record</span>
            <select value={options.sourceId} onChange={(event) => update('sourceId', event.target.value)}
              disabled={phase !== 'idle' || recording.loading}>
              <option value="">{recording.loading ? 'Loading sources…' : 'Choose a source'}</option>
              {sources.map(({ id, name, type }) => <option key={id} value={id}>{type === 'screen' ? 'Screen' : 'Window'} · {name}</option>)}
            </select>
          </label>
        )}
        <label className="recording-mic">
          <input type="checkbox" checked={options.microphone} onChange={(event) => update('microphone', event.target.checked)} disabled={phase !== 'idle'} />
          <Mic size={16} aria-hidden="true" /> Include microphone
        </label>
        <p className="recording-info">Saved in Videos/Cutline and added to the timeline.</p>
        {recording.error && <p role="alert" className="dialog-error">{recording.error}</p>}
        <button type="button" className="primary-button" onClick={recording.start}
          disabled={phase !== 'idle' || (options.mode !== 'webcam' && (recording.loading || !options.sourceId))}>
          {options.mode === 'webcam' ? <Video size={17} aria-hidden="true" /> : <Monitor size={17} aria-hidden="true" />}
          {phase === 'preparing' ? 'Opening capture…' : 'Start recording'}
        </button>
      </div>
    </dialog>
  );
}

export function RecordingStatus({ recording }) {
  if (recording.phase === 'idle' && !recording.savedCount) return null;
  const time = Math.floor(recording.elapsed / 60) + ':' + String(recording.elapsed % 60).padStart(2, '0');
  return (
    <div className="recording-status">
      {recording.phase === 'recording' && <>
        <Circle size={10} fill="currentColor" aria-hidden="true" />
        <span role="status">Recording</span><span className="num" aria-hidden="true">{time}</span>
        <button className="secondary-button small-button" type="button" onClick={recording.stop}>
          <Square size={14} fill="currentColor" aria-hidden="true" /> Stop recording
        </button>
      </>}
      {recording.phase === 'saving' && <span role="status">Saving recording…</span>}
      {recording.phase === 'idle' && <span role="status">{recording.savedCount === 1 ? 'Recording added' : 'Screen and webcam added'}</span>}
    </div>
  );
}
