// Generates the static PrimeTech icon set from frontend/src/brand/primetech-brand.json,
// so the React <PrimeMark/> and every file under public/brand share one source.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const fe = resolve(fileURLToPath(new URL('../', import.meta.url)), 'frontend');
const brand = JSON.parse(readFileSync(resolve(fe, 'src/brand/primetech-brand.json'), 'utf8'));
const icons = resolve(fe, 'public/brand/primetech/icons');
mkdirSync(icons, { recursive: true });
const [w, h] = brand.viewBox;
const t = brand.tile;
const paths = (way) => brand.facets.map((f) => '<path d="' + brand.geometry[f] + '" fill="' + way[f] + '"/>').join('');
const write = (name, body) => writeFileSync(resolve(icons, name), body);
const slug = (key) => key.replace(/^prime-/, '');
for (const [key, way] of Object.entries(brand.colorways)) {
  write('p-prime-' + slug(key) + '.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="PrimeTech P icon">' + paths(way) + '</svg>\n');
  write('p-prime-' + slug(key) + '-tile.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + t.size + ' ' + t.size + '" role="img" aria-label="PrimeTech P icon"><rect width="' + t.size + '" height="' + t.size + '" rx="' + t.radius + '" fill="' + way.tile + '"/><g transform="translate(' + t.translate[0] + ' ' + t.translate[1] + ') scale(' + t.scale + ')">' + paths(way) + '</g></svg>\n');
}
const brandRoot = resolve(fe, 'public');
writeFileSync(resolve(brandRoot, 'favicon.svg'), readFileSync(resolve(icons, 'p-prime-' + slug(brand.entryPoints.app) + '-tile.svg')));
writeFileSync(resolve(brandRoot, 'site.webmanifest'), JSON.stringify({
  name: brand.name, short_name: brand.name, start_url: './', display: 'standalone',
  background_color: brand.colorways[brand.entryPoints.app].tile, theme_color: brand.colorways[brand.entryPoints.app].tile,
  icons: [{ src: './favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
}, null, 2) + '\n');

// --- favicon.ico: stdlib-only rasteriser (supersampled coverage) + PNG-in-ICO writer ---
const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const polys = Object.fromEntries(brand.facets.map((f) => [f, [...brand.geometry[f].matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => [Number(m[1]), Number(m[2])])]));
const inside = (pts, x, y) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i], [xj, yj] = pts[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };
const inTile = (x, y, r) => { const cx = Math.min(Math.max(x, r), 1 - r), cy = Math.min(Math.max(y, r), 1 - r); return (x - cx) ** 2 + (y - cy) ** 2 <= r * r; };
function rasterise(size, way) {
  const SS = 4, rgba = Buffer.alloc(size * size * 4), r = t.radius / t.size;
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    let a = 0, R = 0, G = 0, B = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const x = (px + (sx + 0.5) / SS) / size, y = (py + (sy + 0.5) / SS) / size;
      if (!inTile(x, y, r)) continue;
      let col = hex(way.tile);
      const gx = (x * t.size - t.translate[0]) / t.scale, gy = (y * t.size - t.translate[1]) / t.scale;
      for (const f of brand.facets) if (inside(polys[f], gx, gy)) { col = hex(way[f]); break; }
      a++; R += col[0]; G += col[1]; B += col[2];
    }
    const o = (py * size + px) * 4, n = SS * SS;
    if (a) { rgba[o] = Math.round(R / a); rgba[o + 1] = Math.round(G / a); rgba[o + 2] = Math.round(B / a); rgba[o + 3] = Math.round((a / n) * 255); }
  }
  return rgba;
}
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function png(size, rgba) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function ico(sizes, way) {
  const images = sizes.map((n) => png(n, rasterise(n, way)));
  const head = Buffer.alloc(6 + 16 * sizes.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((n, i) => { const o = 6 + i * 16; head[o] = n; head[o + 1] = n; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(images[i].length, o + 8); head.writeUInt32LE(offset, o + 12); offset += images[i].length; });
  return Buffer.concat([head, ...images]);
}
writeFileSync(resolve(brandRoot, 'favicon.ico'), ico([16, 32, 48], brand.colorways[brand.entryPoints.app]));
writeFileSync(resolve(brandRoot, 'apple-touch-icon.png'), png(180, rasterise(180, brand.colorways[brand.entryPoints.app])));
console.log('PrimeTech brand icons generated:', Object.keys(brand.colorways).length, 'colorways');
