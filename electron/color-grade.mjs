export const defaultGrade = Object.freeze({ exposure: 0, contrast: 100, saturation: 100 });

export const gradingControls = [
  { key: 'exposure', label: 'Exposure (stops)', min: -2, max: 2, step: 0.1 },
  { key: 'contrast', label: 'Contrast (%)', min: 50, max: 150, step: 1 },
  { key: 'saturation', label: 'Saturation (%)', min: 0, max: 200, step: 1 },
];

export function normalizeGrade(value = {}) {
  const result = { ...defaultGrade };
  for (const { key, min, max } of gradingControls) {
    if (value?.[key] === undefined) continue;
    if (!Number.isFinite(value[key]) || value[key] < min || value[key] > max) {
      throw new Error('Color grade ' + key + ' is out of range.');
    }
    result[key] = value[key];
  }
  return result;
}

export function hasGrade(grade) {
  return gradingControls.some(({ key }) => grade?.[key] !== undefined && grade[key] !== defaultGrade[key]);
}

export function gradeFilter(grade) {
  if (!hasGrade(grade)) return undefined;
  const { exposure, contrast, saturation } = normalizeGrade(grade);
  return 'brightness(' + (2 ** exposure) + ') contrast(' + contrast + '%) saturate(' + saturation + '%)';
}
