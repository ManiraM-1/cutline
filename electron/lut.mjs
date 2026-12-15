const MAX_SIZE = 33;
export const maxLutBytes = 4 * 1024 * 1024;
const numberPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

export function validateLut(lut) {
  const { name, size, domainMin, domainMax, values } = lut;
  const triplet = (value) => Array.isArray(value) && value.length === 3 && value.every((number) => Number.isFinite(number) && Math.abs(number) <= 65504);
  if (typeof name !== 'string' || !name.trim() || name.length > 120 ||
      !Number.isInteger(size) || size < 2 || size > MAX_SIZE ||
      !triplet(domainMin) || !triplet(domainMax) ||
      domainMin.some((min, index) => domainMax[index] - min < 0.000001 || Math.fround(min) >= Math.fround(domainMax[index])) ||
      !Array.isArray(values) || values.length !== 3 * size ** 3 || values.some((value) => !Number.isFinite(value) || Math.abs(value) > 65504)) {
    throw new Error('Choose a valid 3D .cube LUT with a grid size from 2 to ' + MAX_SIZE + '.');
  }
  return lut;
}

export function parseCube(text, filename) {
  let size;
  let name = filename;
  let domainMin = [0, 0, 0];
  let domainMax = [1, 1, 1];
  const values = [];
  for (const line of text.split(/\r?\n/)) {
    const cleaned = line.trim();
    if (!cleaned || cleaned.startsWith('#')) continue;
    const title = cleaned.match(/^TITLE\s+"([^"]+)"\s*(?:#.*)?$/);
    if (title) {
      name = title[1];
      continue;
    }
    const fields = cleaned.split('#')[0].trim().split(/\s+/);
    const [key, ...rest] = fields;
    if (key === 'LUT_3D_SIZE' && rest.length === 1 && /^\d+$/.test(rest[0])) size = Number(rest[0]);
    else if (key === 'DOMAIN_MIN' && rest.length === 3 && rest.every((field) => numberPattern.test(field))) domainMin = rest.map(Number);
    else if (key === 'DOMAIN_MAX' && rest.length === 3 && rest.every((field) => numberPattern.test(field))) domainMax = rest.map(Number);
    else if (fields.length === 3 && fields.every((field) => numberPattern.test(field))) values.push(...fields.map(Number));
    else throw new Error('The .cube file must contain a single 3D LUT.');
    if (values.length > MAX_SIZE ** 3 * 3) throw new Error('The .cube grid is larger than Cutline supports.');
  }
  return validateLut({ name: name.trim().slice(0, 120), size, domainMin, domainMax, values });
}

export function cubeText(lut, { standardDomain = false } = {}) {
  const { size, domainMin, domainMax, values } = validateLut(lut);
  const lines = [
    'LUT_3D_SIZE ' + size,
    'DOMAIN_MIN ' + (standardDomain ? '0 0 0' : domainMin.join(' ')),
    'DOMAIN_MAX ' + (standardDomain ? '1 1 1' : domainMax.join(' ')),
  ];
  for (let i = 0; i < values.length; i += 3) lines.push(values.slice(i, i + 3).join(' '));
  return lines.join('\n') + '\n';
}
