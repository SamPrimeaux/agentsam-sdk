/** Host projection of cms_themes semantic roles. Used by React and static
 * Console pages; neither consumer owns a second theme registry.
 *
 * Account Theme Studio (`cms_themes` + `cms_theme_preferences`) is the
 * appearance authority. localStorage only caches the last successful apply
 * for first paint — it never overrides a newer server response. */
export const STUDIO_APPEARANCE_CACHE_PREFIX = 'agentsam-studio-appearance-v1:';
export const STUDIO_APPEARANCE_CACHE_LAST = 'agentsam-studio-appearance-v1:last';

const palettes = {
  dark: {
    canvas: '#191c22', sidebar: '#20242c', surface: '#282d36', popover: '#2f343e',
    text: '#f2f4f7', muted: '#aab2c0', border: '#3a414d', hover: '#303743',
    selected: '#273348', danger: '#d46f7a', success: '#63b58d', warning: '#cda45e',
    topbar: '#20242c', search: '#242a34', ink: '#f2f4f7', inkMuted: '#aab2c0', radius: '12px',
    primary: '#5c72b1', 'primary-foreground': '#ffffff', 'primary-hover': '#6c83c4',
    accent: '#9bbce7', 'accent-strong': '#b4cfee', 'accent-foreground': '#1d2634',
    input: '#242a34', focus: '#9bbce7', disabled: '#778292', strong: '#f6f7f9',
    scrim: 'rgba(0,0,0,.56)', 'surface-2': '#303743', panel: '#2c323c',
    'danger-foreground': '#ffffff',
  },
  light: {
    canvas: '#f7f8fa', sidebar: '#edf0f4', surface: '#ffffff', popover: '#ffffff',
    text: '#202733', muted: '#657184', border: '#d9dee7', hover: '#eef2f7',
    selected: '#e4edf8', danger: '#b54756', success: '#287a53', warning: '#94661d',
    topbar: '#f7f8fa', search: '#eef1f5', ink: '#202733', inkMuted: '#657184', radius: '12px',
    primary: '#245fb5', 'primary-foreground': '#ffffff', 'primary-hover': '#1c4f9a',
    accent: '#2e68ba', 'accent-strong': '#245fb5', 'accent-foreground': '#ffffff',
    input: '#ffffff', focus: '#2e68ba', disabled: '#8792a1', strong: '#151c27',
    scrim: 'rgba(18,24,33,.32)', 'surface-2': '#f1f3f6', panel: '#ffffff',
    'danger-foreground': '#ffffff',
  },
};
const roles = {
  canvas: ['--bg-canvas', '--bg-app', '--bg-primary'],
  sidebar: ['--bg-nav', '--bg-sidebar', '--bg-shell'],
  surface: ['--bg-surface', '--bg-card', '--bg-secondary'],
  popover: ['--bg-elevated', '--bg-panel', '--bg-card'],
  text: ['--text-nav', '--text-sidebar', '--text-primary', '--text-main', '--color-text'],
  muted: ['--text-muted', '--text-secondary', '--text-nav-muted'],
  // Page content and nav chrome share the CMS semantic text tokens.
  ink: ['--text-primary', '--text-main', '--color-text', '--text-heading'],
  inkMuted: ['--text-muted', '--text-secondary'],
  border: ['--border', '--border-nav', '--border-subtle', '--color-border'],
  hover: ['--bg-hover', '--primary-dim', '--bg-secondary'],
  selected: ['--primary-dim', '--bg-selected', '--bg-hover'],
  danger: ['--accent-danger', '--danger', '--color-error', '--color-destructive'],
  success: ['--accent-success', '--success', '--color-success'],
  warning: ['--accent-warning', '--warning', '--color-warning'],
  radius: ['--radius'],
  topbar: ['--bg-header', '--bg-topbar', '--c-topbar'],
  search: ['--bg-input', '--bg-search', '--c-search-bg'],
  primary: ['--color-primary', '--primary'],
  'primary-foreground': ['--on-primary', '--color-primary-foreground'],
  'primary-hover': ['--color-primary-hover', '--accent-hover'],
  accent: ['--accent', '--accent-primary'],
  'accent-strong': ['--accent-hover', '--accent'],
  'accent-foreground': ['--on-accent'],
  'danger-foreground': ['--on-danger'],
  input: ['--bg-input', '--input'],
  focus: ['--border-focus', '--focus'],
  disabled: ['--text-disabled'],
  strong: ['--text-strong'],
  scrim: ['--scrim'],
  'surface-2': ['--bg-surface-2', '--bg-card'],
  panel: ['--bg-panel', '--bg-elevated'],
};
const consoleRoles = {
  '--c-bg': 'canvas',
  '--c-surface': 'surface',
  '--c-surface-2': 'sidebar',
  '--c-topbar': 'topbar',
  '--c-topbar-hover': 'hover',
  '--c-search-bg': 'search',
  '--c-ink': 'ink',
  '--c-ink-2': 'inkMuted',
  '--c-muted': 'inkMuted',
  '--c-soft': 'inkMuted',
  '--c-line': 'border',
  '--c-line-2': 'border',
  '--c-hover': 'hover',
  '--c-active': 'selected',
};
const homeRoles = {
  '--home-line': 'border',
  '--home-ink': 'ink',
  '--home-muted': 'inkMuted',
  '--home-card': 'surface',
  '--home-field': 'surface',
  '--home-soft': 'hover',
  '--home-ink-soft': 'inkMuted',
};
// Tailwind/shadcn semantic tokens used by React routes. Projected from the
// same roles so html/body never fall back to the static dark defaults.
const tailwindRoles = {
  '--color-background': 'canvas',
  '--color-foreground': 'ink',
  '--color-card': 'surface',
  '--color-card-foreground': 'ink',
  '--color-popover': 'popover',
  '--color-popover-foreground': 'ink',
  '--color-primary': 'primary',
  '--color-primary-foreground': 'primary-foreground',
  '--color-secondary': 'surface',
  '--color-secondary-foreground': 'ink',
  '--color-muted': 'hover',
  '--color-muted-foreground': 'inkMuted',
  '--color-accent': 'accent',
  '--color-accent-foreground': 'accent-foreground',
  '--color-border': 'border',
  '--color-input': 'input',
  '--color-ring': 'focus',
  '--color-destructive': 'danger',
  '--color-destructive-foreground': 'danger-foreground',
  '--color-success': 'success',
  '--color-warning': 'warning',
  '--color-sidebar': 'sidebar',
  '--color-sidebar-foreground': 'text',
  '--color-sidebar-primary': 'primary',
  '--color-sidebar-primary-foreground': 'primary-foreground',
  '--color-sidebar-accent': 'selected',
  '--color-sidebar-accent-foreground': 'text',
  '--color-sidebar-border': 'border',
  '--color-sidebar-ring': 'focus',
  '--color-surface': 'surface',
  '--color-text': 'ink',
  '--color-text-muted': 'inkMuted',
  '--color-chart-1': 'primary',
  '--color-chart-2': 'success',
  '--color-chart-3': 'warning',
  '--color-chart-4': 'accent',
  '--color-chart-5': 'danger',
};
const legacyRoles = {
  '--background': 'canvas', '--foreground': 'ink',
  '--card': 'surface', '--card-foreground': 'ink',
  '--popover': 'popover', '--popover-foreground': 'ink',
  '--primary': 'primary', '--primary-foreground': 'primary-foreground',
  '--secondary': 'surface', '--secondary-foreground': 'ink',
  '--muted': 'hover', '--muted-foreground': 'inkMuted',
  '--accent': 'accent', '--accent-foreground': 'accent-foreground',
  '--border': 'border', '--input': 'input', '--ring': 'focus',
  '--destructive': 'danger', '--surface': 'surface',
};

/** @param {string} accent */
function accentInk(accent) {
  if (!/^#[0-9a-f]{6}$/i.test(accent || '')) return '#ffffff';
  const rgb = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16) / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  const luminance = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05) ? '#000000' : '#ffffff';
}

/** Product-specific tokens supplied by the existing account CMS theme. */
/**
 * @param {Record<string, unknown> | null | undefined} vars
 * @returns {Record<string, string>}
 */
function movieModeThemeTokens(vars) {
  if (!vars || typeof vars !== 'object' || Array.isArray(vars)) return {};
  /** @type {Record<string, string>} */
  const safe = {};
  for (const [name, raw] of Object.entries(vars)) {
    if (!/^--copro-[a-z0-9-]{1,66}$/.test(name) || typeof raw !== 'string' || raw.length > 120) continue;
    const value = raw.trim();
    if (!value || /[;{}<>\u0000-\u001f]/.test(value) || /(?:url\s*\(|expression\s*\(|javascript:|@import)/i.test(value)) continue;
    safe[name] = value;
  }
  return safe;
}

/**
 * @param {{id?:string,themeFamily?:string,cssVars?:Record<string,string>} | null | undefined} record
 * @param {{theme?:string,accentColor?:string|null}} fallback
 * @returns {{theme:'light'|'dark',tokens:Record<string,string>,productTokens:Record<string,string>,accentColor:string,themeId:string|null,accentInk:string}}
 */
export function projectStudioShellAppearance(record, fallback = {}) {
  const family = String(record?.themeFamily || '').toLowerCase();
  const theme = family === 'light' || family === 'dark' ? family : fallback.theme === 'light' ? 'light' : 'dark';
  const vars = record?.cssVars || {};
  /** @param {...string} keys */
  const pick = (...keys) => keys.map((key) => vars[key]).find((value) => typeof value === 'string' && value.trim() && value.length <= 120)?.trim();
  /** @type {Record<string,string>} */
  const tokens = { ...palettes[theme] };
  for (const [role, aliases] of Object.entries(roles)) {
    tokens[role] = pick('--nav-' + role, ...aliases) || tokens[role];
  }
  // Topbar/search stay chrome-dark in light themes unless the theme supplies them.
  if (!pick('--nav-topbar', '--bg-topbar', '--c-topbar')) {
    tokens.topbar = theme === 'light' ? '#141414' : tokens.sidebar;
  }
  if (!pick('--nav-search', '--bg-search', '--c-search-bg')) {
    tokens.search = theme === 'light' ? '#262626' : tokens.surface;
  }
  const font = pick('--nav-font', '--font-sans');
  if (font) tokens.font = font;
  // A theme that sets a fill color but no text color for it gets readable ink for
  // that fill, not the built-in palette's ink or the page text color.
  for (const fill of /** @type {const} */ (['accent', 'primary'])) {
    const ink = `${fill}-foreground`;
    if (pick('--nav-' + ink, ...roles[ink]) || tokens[fill] === palettes[theme][fill]) continue;
    if (/^#[0-9a-f]{6}$/i.test(tokens[fill])) tokens[ink] = accentInk(tokens[fill]);
  }
  const accentColor = tokens.accent || pick('--accent', '--accent-primary', '--nav-accent')
    || fallback.accentColor || tokens.primary || tokens.ink;
  const primaryColor = tokens.primary || pick('--color-primary', '--primary') || accentColor;
  tokens.primary = primaryColor;
  tokens['primary-foreground'] = tokens['primary-foreground'] || accentInk(primaryColor);
  tokens['primary-hover'] = tokens['primary-hover'] || tokens['accent-strong'] || primaryColor;
  tokens['accent-foreground'] = tokens['accent-foreground'] || accentInk(accentColor);
  tokens['danger-foreground'] = tokens['danger-foreground'] || accentInk(tokens.danger);
  return {
    theme,
    tokens,
    productTokens: movieModeThemeTokens(vars),
    accentColor,
    accentInk: tokens['accent-foreground'],
    themeId: record?.id || null,
  };
}

/**
 * @param {ReturnType<typeof projectStudioShellAppearance>} appearance
 * @param {HTMLElement} root
 */
export function applyStudioShellAppearance(appearance, root) {
  if (!appearance?.tokens || (appearance.theme !== 'light' && appearance.theme !== 'dark')) return;
  root.dataset.theme = appearance.theme;
  root.style.colorScheme = appearance.theme;
  root.classList.toggle('dark', appearance.theme === 'dark');
  root.classList.toggle('light', appearance.theme === 'light');
  for (const [role, value] of Object.entries(appearance.tokens)) {
    if (typeof value === 'string' && value) root.style.setProperty('--nav-' + role, value);
  }
  root.style.setProperty('--nav-accent', appearance.accentColor);
  root.style.setProperty('--nav-primary', appearance.tokens.primary);
  root.style.setProperty('--nav-primary-foreground', appearance.tokens['primary-foreground']);
  root.style.setProperty('--nav-danger-foreground', appearance.tokens['danger-foreground']);
  root.style.setProperty('--nav-primary-hover', appearance.tokens['primary-hover']);
  root.style.setProperty('--nav-accent-strong', appearance.tokens['accent-strong'] || appearance.accentColor);
  root.style.setProperty('--nav-accent-foreground', appearance.tokens['accent-foreground'] || appearance.accentInk);
  root.style.setProperty('--nav-accent-ink', appearance.tokens['accent-foreground'] || appearance.accentInk);
  root.style.setProperty('--nav-input', appearance.tokens.input);
  root.style.setProperty('--nav-focus', appearance.tokens.focus);
  root.style.setProperty('--nav-disabled', appearance.tokens.disabled);
  root.style.setProperty('--nav-strong', appearance.tokens.strong);
  root.style.setProperty('--nav-scrim', appearance.tokens.scrim);
  root.style.setProperty('--nav-panel', appearance.tokens.panel);
  root.style.setProperty('--nav-surface-2', appearance.tokens['surface-2']);
  for (const [name, role] of Object.entries(consoleRoles)) {
    root.style.setProperty(name, appearance.tokens[role]);
  }
  root.style.setProperty('--c-accent', appearance.accentColor);
  root.style.setProperty('--c-focus', appearance.tokens.focus || appearance.accentColor);
  root.style.setProperty('--c-accent-ink', appearance.accentInk || accentInk(appearance.accentColor));
  for (const [name, role] of Object.entries(homeRoles)) {
    root.style.setProperty(name, appearance.tokens[role]);
  }
  root.style.setProperty('--home-focus', appearance.tokens.focus || appearance.accentColor);
  // On account/theme changes remove stale product overrides; stylesheet defaults win.
  for (const name of (root.dataset.coproAppearanceTokens || '').split(',').filter(Boolean)) {
    root.style.removeProperty?.(name);
  }
  const productTokens = movieModeThemeTokens(appearance.productTokens);
  for (const [name, value] of Object.entries(productTokens)) {
    root.style.setProperty(name.replace(/^--copro-/, '--copro-theme-'), value);
  }
  root.dataset.coproAppearanceTokens = Object.keys(productTokens)
    .map((name) => name.replace(/^--copro-/, '--copro-theme-')).join(',');
  for (const [name, role] of Object.entries(tailwindRoles)) {
    const value = appearance.tokens[role] ?? appearance.tokens[role === 'ink' ? 'text' : role === 'inkMuted' ? 'muted' : role];
    if (value) root.style.setProperty(name, value);
  }
  for (const [name, role] of Object.entries(legacyRoles)) {
    const value = appearance.tokens[role] ?? appearance.tokens[role === 'ink' ? 'text' : role === 'inkMuted' ? 'muted' : role];
    if (value) root.style.setProperty(name, value);
  }
  root.style.setProperty('--composer-send-bg', appearance.tokens.primary);
  root.style.setProperty('--composer-send-fg', appearance.tokens['primary-foreground']);
  root.style.setProperty('--composer-send-disabled-bg', appearance.tokens.hover);
  root.style.setProperty('--composer-send-disabled-fg', appearance.tokens.muted);
  root.style.setProperty('--composer-control-hover', appearance.tokens['primary-hover'] || appearance.tokens.primary);
  if (appearance.tokens.font) root.style.setProperty('--font-sans', appearance.tokens.font);
  if (appearance.tokens.radius) root.style.setProperty('--radius', appearance.tokens.radius);
}

/** @param {string|null|undefined} accountId */
export function appearanceCacheKey(accountId) {
  return STUDIO_APPEARANCE_CACHE_PREFIX + (accountId || 'anonymous');
}

/**
 * @param {string|null|undefined} [accountId]
 * @param {Storage|null} [storage]
 * @returns {(ReturnType<typeof projectStudioShellAppearance> & {accountId?:string|null,updatedAt?:number}) | null}
 */
export function readStudioAppearanceCache(accountId, storage) {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return null;
  try {
    const resolvedKey = accountId
      ? appearanceCacheKey(accountId)
      : (store.getItem(STUDIO_APPEARANCE_CACHE_LAST) || appearanceCacheKey('anonymous'));
    const value = store.getItem(resolvedKey);
    if (!value) return null;
    const parsed = JSON.parse(value);
    if (!parsed || (parsed.theme !== 'light' && parsed.theme !== 'dark') || !parsed.tokens || typeof parsed.tokens !== 'object') {
      return null;
    }
    return {
      theme: parsed.theme,
      tokens: parsed.tokens,
      productTokens: movieModeThemeTokens(parsed.productTokens),
      accentColor: typeof parsed.accentColor === 'string' ? parsed.accentColor : (parsed.tokens.accent || parsed.tokens.primary || parsed.tokens.text || '#64748b'),
      accentInk: typeof parsed.accentInk === 'string' ? parsed.accentInk : accentInk(parsed.accentColor),
      themeId: parsed.themeId || null,
      accountId: parsed.accountId || accountId || null,
      updatedAt: Number(parsed.updatedAt) || 0,
    };
  } catch {
    return null;
  }
}

/**
 * @param {string|null|undefined} accountId
 * @param {ReturnType<typeof projectStudioShellAppearance>} appearance
 * @param {Storage|null} [storage]
 */
export function writeStudioAppearanceCache(accountId, appearance, storage) {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store || !appearance?.tokens || !accountId) return;
  try {
    const payload = JSON.stringify({
      theme: appearance.theme,
      tokens: appearance.tokens,
      productTokens: movieModeThemeTokens(appearance.productTokens),
      accentColor: appearance.accentColor,
      accentInk: appearance.accentInk || accentInk(appearance.accentColor),
      themeId: appearance.themeId,
      accountId,
      updatedAt: Date.now(),
    });
    store.setItem(appearanceCacheKey(accountId), payload);
    store.setItem(STUDIO_APPEARANCE_CACHE_LAST, appearanceCacheKey(accountId));
  } catch {
    /* Cache is best-effort for first paint. */
  }
}

/**
 * @param {string|null|undefined} accountId
 * @param {Storage|null} [storage]
 */
export function clearStudioAppearanceCache(accountId, storage) {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return;
  try {
    if (accountId) store.removeItem(appearanceCacheKey(accountId));
    const last = store.getItem(STUDIO_APPEARANCE_CACHE_LAST);
    if (!accountId || last === appearanceCacheKey(accountId)) store.removeItem(STUDIO_APPEARANCE_CACHE_LAST);
  } catch {
    /* ignore */
  }
}

/**
 * Apply last-known-good appearance synchronously before React/registry fetch.
 * @param {string|null|undefined} accountId
 * @param {HTMLElement} root
 * @returns {ReturnType<typeof projectStudioShellAppearance>|null}
 */
export function bootstrapStudioAppearanceFromCache(accountId, root) {
  const cached = readStudioAppearanceCache(accountId);
  if (!cached || !root) return null;
  applyStudioShellAppearance(cached, root);
  return cached;
}

/** Inline first-paint bootstrap for document <head> (no module graph). */
const FIRST_PAINT_ROLE_MAP = { ...consoleRoles, ...homeRoles, ...tailwindRoles, ...legacyRoles };
export const FIRST_PAINT_BOOTSTRAP_SCRIPT = `(function(){try{var P=${JSON.stringify(STUDIO_APPEARANCE_CACHE_PREFIX)},L=${JSON.stringify(STUDIO_APPEARANCE_CACHE_LAST)};var key=localStorage.getItem(L)||(P+'anonymous');var raw=localStorage.getItem(key);if(!raw)return;var a=JSON.parse(raw);if(!a||(a.theme!=='light'&&a.theme!=='dark')||!a.tokens)return;var r=document.documentElement;r.dataset.theme=a.theme;r.style.colorScheme=a.theme;r.classList.toggle('dark',a.theme==='dark');r.classList.toggle('light',a.theme==='light');var t=a.tokens;for(var k in t){if(Object.prototype.hasOwnProperty.call(t,k))r.style.setProperty('--nav-'+k,t[k]);}if(a.accentColor){r.style.setProperty('--nav-accent',a.accentColor);r.style.setProperty('--c-accent',a.accentColor);r.style.setProperty('--c-focus',a.accentColor);r.style.setProperty('--home-focus',a.accentColor);}var map=${JSON.stringify(FIRST_PAINT_ROLE_MAP)};var fb={ink:'text',inkMuted:'muted'};for(var n in map){var v=t[map[n]]||t[fb[map[n]]];if(v)r.style.setProperty(n,v);}if(a.accentInk)r.style.setProperty('--c-accent-ink',a.accentInk);if(t.primary)r.style.setProperty('--composer-send-bg',t.primary);if(t['primary-foreground'])r.style.setProperty('--composer-send-fg',t['primary-foreground']);if(t['primary-hover'])r.style.setProperty('--composer-control-hover',t['primary-hover']);var p=a.productTokens||{},keys=[];for(var n in p){var v=p[n];if(/^--copro-[a-z0-9-]{1,66}$/.test(n)&&typeof v==='string'&&v.length<=120&&!/[;{}<>\\u0000-\\u001f]/.test(v)&&!/(?:url\\s*\\(|expression\\s*\\(|javascript:|@import)/i.test(v)){var k='--copro-theme-'+n.slice(8);r.style.setProperty(k,v);keys.push(k);}}r.dataset.coproAppearanceTokens=keys.join(',');}catch(e){}})();`;
