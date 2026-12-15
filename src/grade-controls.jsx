import { useEffect, useState } from 'react';
import { defaultGrade, gradingControls, normalizeGrade } from '../electron/color-grade.mjs';

export function GradeControls({ grade, onPreview, onApply }) {
  const [values, setValues] = useState(() => normalizeGrade(grade));
  useEffect(() => setValues(normalizeGrade(grade)), [grade]);

  const update = (key, value) => {
    const next = { ...values, [key]: value };
    setValues(next);
    onPreview(next);
  };

  return (
    <section className="property-section">
      <div className="property-heading"><h3>Color grade</h3></div>
      {gradingControls.map(({ key, label, min, max, step }) => (
        <label key={key} className="clip-field">
          <span className="grade-label"><span>{label}</span><span className="grade-value" aria-hidden="true">{values[key]}</span></span>
          <input aria-label={label} type="range" min={min} max={max} step={step} value={values[key]} onChange={(event) => {
            update(key, event.target.valueAsNumber);
          }} />
        </label>
      ))}
      <div className="effect-actions">
        <button className="secondary-button small-button" type="button" onClick={() => onApply(values)}>Apply grade</button>
        <button className="secondary-button small-button" type="button" onClick={() => {
          setValues(defaultGrade);
          onApply(defaultGrade);
        }}>Reset grade</button>
      </div>
    </section>
  );
}
