/** Brand Canvas data model: a brand is a small set of tokens; every board on the canvas derives from them. */
export type Swatch = { id: string; name: string; hex: string };
export type Brand = {
  id: string;
  name: string;
  tagline: string;
  version: string;
  updatedAt: string;
  mode: 'dark' | 'light';
  brand: Swatch[];
  neutral: Swatch[];
  fonts: { display: string; body: string; mono: string };
  typeRatio: number;
  radius: number;
  space: 4 | 8;
  elevation: number;
  breakpoints: { mobile: number; tablet: number; laptop: number };
};
export type BrandStarter = { id: string; label: string; note: string; make: () => Omit<Brand, 'id' | 'updatedAt'> };

export const BRAND_STORAGE_KEY = 'agentsam.design-canvas.brands.v1';
export const BRAND_EXPORT_SCHEMA = 'agentsam.brand-canvas.v1';
export const FONT_SUGGESTIONS = [
  'Inter, system-ui, sans-serif',
  '"Space Grotesk", system-ui, sans-serif',
  '"Hanken Grotesk", system-ui, sans-serif',
  'Georgia, "Times New Roman", serif',
  '"Iowan Old Style", Palatino, serif',
  'ui-monospace, "SF Mono", Menlo, monospace',
];

export function makeBrandId(prefix = 'brand') {
  return prefix + '_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
}
const swatch = (name: string, hex: string): Swatch => ({ id: makeBrandId('sw'), name, hex });

export const STARTERS: BrandStarter[] = [
  { id: 'clean', label: 'Clean', note: 'Blue accent, cool neutrals', make: () => ({
    name: 'Untitled brand', tagline: '', version: '1.0', mode: 'dark',
    brand: [swatch('Primary', '#2563eb'), swatch('Deep', '#1e40af'), swatch('Success', '#10b981'), swatch('Warning', '#f59e0b'), swatch('Danger', '#ef4444'), swatch('Accent', '#8b5cf6')],
    neutral: [swatch('Ink', '#0f172a'), swatch('Surface', '#1e293b'), swatch('Line', '#334155'), swatch('Muted', '#64748b'), swatch('Soft', '#cbd5e1'), swatch('Paper', '#f8fafc')],
    fonts: { display: FONT_SUGGESTIONS[0], body: FONT_SUGGESTIONS[0], mono: FONT_SUGGESTIONS[5] },
    typeRatio: 1.25, radius: 10, space: 8, elevation: 50, breakpoints: { mobile: 768, tablet: 1024, laptop: 1440 },
  }) },
  { id: 'editorial', label: 'Editorial', note: 'Serif display, warm paper', make: () => ({
    name: 'Untitled brand', tagline: '', version: '1.0', mode: 'light',
    brand: [swatch('Primary', '#9a3412'), swatch('Deep', '#7c2d12'), swatch('Success', '#15803d'), swatch('Warning', '#b45309'), swatch('Danger', '#b91c1c'), swatch('Accent', '#1d4ed8')],
    neutral: [swatch('Ink', '#1c1917'), swatch('Surface', '#44403c'), swatch('Line', '#d6d3d1'), swatch('Muted', '#78716c'), swatch('Soft', '#e7e5e4'), swatch('Paper', '#faf7f2')],
    fonts: { display: FONT_SUGGESTIONS[3], body: FONT_SUGGESTIONS[0], mono: FONT_SUGGESTIONS[5] },
    typeRatio: 1.333, radius: 4, space: 8, elevation: 30, breakpoints: { mobile: 768, tablet: 1024, laptop: 1440 },
  }) },
  { id: 'bold', label: 'Bold', note: 'High contrast, sharp corners', make: () => ({
    name: 'Untitled brand', tagline: '', version: '1.0', mode: 'dark',
    brand: [swatch('Primary', '#22d3ee'), swatch('Deep', '#0891b2'), swatch('Success', '#4ade80'), swatch('Warning', '#facc15'), swatch('Danger', '#fb7185'), swatch('Accent', '#c084fc')],
    neutral: [swatch('Ink', '#09090b'), swatch('Surface', '#18181b'), swatch('Line', '#3f3f46'), swatch('Muted', '#71717a'), swatch('Soft', '#d4d4d8'), swatch('Paper', '#fafafa')],
    fonts: { display: FONT_SUGGESTIONS[1], body: FONT_SUGGESTIONS[2], mono: FONT_SUGGESTIONS[5] },
    typeRatio: 1.2, radius: 2, space: 4, elevation: 70, breakpoints: { mobile: 768, tablet: 1024, laptop: 1440 },
  }) },
];

export function newBrand(starter = STARTERS[0], name = 'Untitled brand'): Brand {
  return { ...starter.make(), name, id: makeBrandId(), updatedAt: new Date().toISOString() };
}

const HEX = /^#[0-9a-f]{6}$/i;
export function isHex(value: unknown): value is string { return typeof value === 'string' && HEX.test(value); }
export function luminance(hex: string) {
  const channel = (i: number) => { const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); };
  return .2126 * channel(0) + .7152 * channel(1) + .0722 * channel(2);
}
/** Ink that stays readable on a given fill. */
export function onColor(hex: string) { return luminance(isHex(hex) ? hex : '#000000') > .4 ? '#0b0d12' : '#ffffff'; }
export function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + .05) / (lo + .05);
}

function cleanSwatches(list: unknown, fallback: Swatch[]): Swatch[] {
  if (!Array.isArray(list)) return fallback;
  const out = list.filter((s): s is Swatch => !!s && typeof (s as Swatch).name === 'string' && isHex((s as Swatch).hex)).slice(0, 12)
    .map((s) => ({ id: typeof s.id === 'string' ? s.id : makeBrandId('sw'), name: s.name.slice(0, 40), hex: s.hex.toLowerCase() }));
  return out.length ? out : fallback;
}
const num = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === 'number' && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const text = (v: unknown, max: number, fallback = '') => (typeof v === 'string' ? v.slice(0, max) : fallback);

/** Accepts stored or imported data and returns only well-formed brands. */
export function normalizeBrands(input: unknown): Brand[] {
  if (!Array.isArray(input)) return [];
  const base = STARTERS[0].make();
  return input.filter((b) => b && typeof b === 'object').map((raw) => {
    const b = raw as Partial<Brand>;
    const fonts = (b.fonts || {}) as Partial<Brand['fonts']>;
    const bp = (b.breakpoints || {}) as Partial<Brand['breakpoints']>;
    return {
      id: text(b.id, 60) || makeBrandId(), name: text(b.name, 80, 'Untitled brand') || 'Untitled brand', tagline: text(b.tagline, 160), version: text(b.version, 12, '1.0') || '1.0',
      updatedAt: typeof b.updatedAt === 'string' ? b.updatedAt : new Date().toISOString(), mode: b.mode === 'light' ? 'light' : 'dark',
      brand: cleanSwatches(b.brand, base.brand), neutral: cleanSwatches(b.neutral, base.neutral),
      fonts: { display: text(fonts.display, 160, base.fonts.display) || base.fonts.display, body: text(fonts.body, 160, base.fonts.body) || base.fonts.body, mono: text(fonts.mono, 160, base.fonts.mono) || base.fonts.mono },
      typeRatio: num(b.typeRatio, 1.1, 1.6, 1.25), radius: num(b.radius, 0, 32, 10), space: b.space === 4 ? 4 : 8, elevation: num(b.elevation, 0, 100, 50),
      breakpoints: { mobile: num(bp.mobile, 320, 1200, 768), tablet: num(bp.tablet, 600, 1800, 1024), laptop: num(bp.laptop, 900, 2600, 1440) },
    } as Brand;
  });
}
export function readBrands(): Brand[] {
  try { return normalizeBrands(JSON.parse(localStorage.getItem(BRAND_STORAGE_KEY) || '[]')); } catch { return []; }
}
export function writeBrands(brands: Brand[]) { localStorage.setItem(BRAND_STORAGE_KEY, JSON.stringify(brands)); }

export function brandCss(brand: Brand): string {
  const lines: string[] = [];
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'color';
  brand.brand.forEach((c) => lines.push('  --brand-' + slug(c.name) + ': ' + c.hex + ';'));
  brand.neutral.forEach((c) => lines.push('  --neutral-' + slug(c.name) + ': ' + c.hex + ';'));
  lines.push('  --font-display: ' + brand.fonts.display + ';', '  --font-body: ' + brand.fonts.body + ';', '  --font-mono: ' + brand.fonts.mono + ';');
  lines.push('  --radius: ' + brand.radius + 'px;', '  --space: ' + brand.space + 'px;', '  --type-ratio: ' + brand.typeRatio + ';');
  return '/* ' + brand.name + ' v' + brand.version + ' */\n:root {\n' + lines.join('\n') + '\n}\n';
}
