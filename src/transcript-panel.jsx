import { useEffect, useRef } from 'react';

export function TranscriptPanel({ open, onClose, transcript, ids, setIds, plan, onApply, onJump, formatTime }) {
  const dialog = useRef(null);
  useEffect(() => {
    if (open && !dialog.current.open) dialog.current.showModal();
    if (!open && dialog.current.open) dialog.current.close();
  }, [open]);

  return (
    <dialog ref={dialog} className="automation-dialog transcript-dialog" aria-labelledby="transcript-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <div className="automation-panel">
        <div className="automation-panel-heading">
          <h2 id="transcript-title">Transcript</h2>
          <button type="button" className="secondary-button" onClick={onClose}>Close</button>
        </div>
        {transcript.status !== 'ready' ? (
          <p>{transcript.status === 'stale' ? 'The Video track changed. Generate new auto captions to refresh the transcript.' : 'Generate auto captions to transcribe the Video track.'}</p>
        ) : transcript.cues.length === 0 ? <p>No passages remain in this transcript.</p> : (
          <>
            <p>Select passages to remove from every track and close the gaps.</p>
            {plan?.reason && <p className="transcript-reason">{plan.reason}</p>}
            <ul className="transcript-list">
              {transcript.cues.map(({ id, start, text }) => (
                <li key={id}>
                  <button type="button" className="text-button num" aria-label={'Jump to ' + formatTime(start, true)}
                    onClick={() => onJump(start)}>{formatTime(start, true)}</button>
                  <label>
                    <input type="checkbox" checked={ids.includes(id)} onChange={(event) =>
                      setIds(event.target.checked ? [...ids, id] : ids.filter((item) => item !== id))} />
                    {text}
                  </label>
                </li>
              ))}
            </ul>
            <div className="transcript-actions">
              <span role="status">{ids.length ? ids.length + ' selected / ' + formatTime(plan?.removed ?? 0, true) + ' to remove' : 'Select passages to make a cut.'}</span>
              <button type="button" className="primary-button" disabled={!plan} onClick={onApply}>Remove selected passages</button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
