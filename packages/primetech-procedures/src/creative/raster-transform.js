import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { ensureProjectDirectory, readProjectFile, resolveProjectPath, sha256, writeFileAtomic, writeJsonAtomic } from './paths.js';

const MAX_OPERATIONS = 12;
const MAX_PIXELS = 64 * 1024 * 1024;
const HEX = /^#(?:[0-9a-f]{6})$/i;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

const rgb = hex => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) });

async function toRaw(buffer) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, info };
}

const fromRaw = ({ data, info }) => sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();

async function removeBackground(buffer, { color = 'auto', tolerance = 24, feather = 12 }) {
  const raw = await toRaw(buffer);
  const { data, info } = raw;
  const at = (x, y) => (y * info.width + x) * 4;
  let target;
  if (color === 'auto') {
    const corners = [at(0, 0), at(info.width - 1, 0), at(0, info.height - 1), at(info.width - 1, info.height - 1)].map(i => [data[i], data[i + 1], data[i + 2]]);
    const spread = Math.max(...[0, 1, 2].map(c => Math.max(...corners.map(p => p[c])) - Math.min(...corners.map(p => p[c]))));
    if (spread > tolerance) throw fail('raster_background_not_uniform');
    target = { r: corners[0][0], g: corners[0][1], b: corners[0][2] };
  } else {
    if (!HEX.test(color)) throw fail('raster_color_invalid');
    target = rgb(color);
  }
  // Flood from the border so interior areas with the same color (eyes, counters) stay opaque.
  const visited = new Uint8Array(info.width * info.height);
  const distance = i => Math.max(Math.abs(data[i] - target.r), Math.abs(data[i + 1] - target.g), Math.abs(data[i + 2] - target.b));
  const stack = [];
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= info.width || y >= info.height) return;
    const k = y * info.width + x;
    if (visited[k] || distance(k * 4) > tolerance + feather) return;
    visited[k] = 1;
    stack.push(k);
  };
  for (let x = 0; x < info.width; x += 1) { push(x, 0); push(x, info.height - 1); }
  for (let y = 0; y < info.height; y += 1) { push(0, y); push(info.width - 1, y); }
  while (stack.length) {
    const k = stack.pop();
    const x = k % info.width;
    const y = (k - x) / info.width;
    push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1);
  }
  let cleared = 0;
  for (let k = 0; k < visited.length; k += 1) {
    if (!visited[k]) continue;
    const d = distance(k * 4);
    const alpha = d <= tolerance ? 0 : Math.round(255 * (d - tolerance) / feather);
    if (alpha < data[k * 4 + 3]) { data[k * 4 + 3] = alpha; cleared += 1; }
  }
  if (!cleared) throw fail('raster_background_nothing_removed');
  return fromRaw(raw);
}

async function recolor(buffer, { color }) {
  if (!HEX.test(color ?? '')) throw fail('raster_color_invalid');
  const { r, g, b } = rgb(color);
  const raw = await toRaw(buffer);
  for (let i = 0; i < raw.data.length; i += 4) { raw.data[i] = r; raw.data[i + 1] = g; raw.data[i + 2] = b; }
  return fromRaw(raw);
}

const APPLY = {
  async trim(buffer, { threshold = 10 }) { return sharp(buffer).trim({ threshold }).png().toBuffer(); },
  async resize(buffer, { width, height, fit = 'inside' }) {
    if (!(width > 0 || height > 0)) throw fail('raster_resize_dimensions_required');
    if (!['inside', 'cover', 'contain', 'fill'].includes(fit)) throw fail('raster_resize_fit_invalid');
    return sharp(buffer).resize({ width, height, fit, withoutEnlargement: false, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  },
  async pad(buffer, { ratio = 0.1, px = null, background = null }) {
    const meta = await sharp(buffer).metadata();
    const amount = px ?? Math.round(Math.max(meta.width, meta.height) * ratio);
    if (!(amount >= 0 && amount <= 4096)) throw fail('raster_pad_invalid');
    const fill = background ? { ...rgb(background), alpha: 1 } : { r: 0, g: 0, b: 0, alpha: 0 };
    return sharp(buffer).extend({ top: amount, bottom: amount, left: amount, right: amount, background: fill }).png().toBuffer();
  },
  async square(buffer, { background = null }) {
    const meta = await sharp(buffer).metadata();
    const side = Math.max(meta.width, meta.height);
    const fill = background ? { ...rgb(background), alpha: 1 } : { r: 0, g: 0, b: 0, alpha: 0 };
    return sharp(buffer).resize(side, side, { fit: 'contain', background: fill }).png().toBuffer();
  },
  async flatten(buffer, { background = '#ffffff' }) {
    if (!HEX.test(background)) throw fail('raster_color_invalid');
    return sharp(buffer).flatten({ background }).png().toBuffer();
  },
  removeBackground,
  recolor,
};

export { removeBackground as removeBackgroundBuffer };
export const RASTER_OPERATIONS = Object.freeze(Object.keys(APPLY));

/** Apply an ordered list of deterministic transforms to a raster and write a new file; the source is never modified. */
export async function transformRaster({ projectRoot, sourcePath, operations, outputPath = null, format = 'png', quality = 90 } = {}) {
  if (!Array.isArray(operations) || operations.length < 1 || operations.length > MAX_OPERATIONS) throw fail('raster_operations_invalid');
  if (!['png', 'webp', 'jpeg'].includes(format)) throw fail('raster_format_invalid');
  const source = await readProjectFile(projectRoot, sourcePath, 64 * 1024 * 1024);
  const meta = await sharp(source.bytes).metadata();
  if (!meta.width || !meta.height || meta.width * meta.height > MAX_PIXELS) throw fail('raster_source_invalid_or_oversized');
  let current = await sharp(source.bytes).rotate().png().toBuffer();
  const applied = [];
  for (const operation of operations) {
    const name = operation?.op;
    if (!Object.hasOwn(APPLY, name)) throw fail(`raster_operation_unknown:${name}`);
    const { op, ...params } = operation;
    current = await APPLY[name](current, params);
    const dims = await sharp(current).metadata();
    applied.push({ op: name, params, width: dims.width, height: dims.height });
  }
  const finalImage = sharp(current);
  const bytes = format === 'png' ? await finalImage.png().toBuffer() : format === 'webp' ? await finalImage.webp({ quality }).toBuffer() : await finalImage.flatten({ background: '#ffffff' }).jpeg({ quality }).toBuffer();
  const parsed = path.parse(sourcePath);
  const target = outputPath ?? `${parsed.dir ? `${parsed.dir}/` : ''}${parsed.name}.transformed.${format === 'jpeg' ? 'jpg' : format}`;
  const realRoot = await fs.realpath(projectRoot);
  if (path.resolve(realRoot, target) === source.path || resolveProjectPath(projectRoot, target) === source.path) throw fail('raster_output_would_overwrite_source');
  if (path.dirname(target) !== '.') await ensureProjectDirectory(projectRoot, path.dirname(target));
  await writeFileAtomic(resolveProjectPath(projectRoot, target), bytes, 0o644);
  const out = await sharp(bytes).metadata();
  const record = {
    schema: 'primetech.raster-transform.v1',
    source: { path: sourcePath, sha256: sha256(source.bytes), width: meta.width, height: meta.height, originalPreserved: true },
    output: { path: target, sha256: sha256(bytes), width: out.width, height: out.height, format, bytes: bytes.length, hasAlpha: Boolean(out.hasAlpha) },
    operations: applied,
  };
  await writeJsonAtomic(resolveProjectPath(projectRoot, `${target}.transform.json`), record);
  return { ok: true, ...record, recordPath: `${target}.transform.json` };
}
