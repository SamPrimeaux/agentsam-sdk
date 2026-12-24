import type { SettingsTheme } from '@inneranimalmedia/agentsam-settings/contracts';
import { THEME_PROJECTS_CHANGED, themeProjectStore } from './projects';
// @ts-ignore Public portable JavaScript theme authoring contract.
import { THEME_PROJECT_SCHEMA, extractThemePage, validateThemeProject } from '@inneranimalmedia/ecommerce-cms-agentsam/theme-editor/project';
import {
  projectStudioShellAppearance,
  applyStudioShellAppearance,
  writeStudioAppearanceCache,
} from '../../../../shared/shell-appearance.mjs';

/**
 * Packaged desktop without the Tauri bridge (static preview / smoke server)
 * has no API transport: desktop-api-fetch only installs when the native
 * invoke bridge exists, so /api/* would 404 against the static file server.
 * Reads degrade truthfully to "no registry themes" instead of a console
 * error; the real desktop app (bridge present) and hosted web are unaffected.
 * Mutations still go through registryRequest and fail loudly.
 */
function themeRegistryUnavailable(): boolean {
  if (typeof window === 'undefined') return true;
  const w = window as Window & {
    __AGENTSAM_DESKTOP__?: boolean;
    __TAURI__?: { core?: { invoke?: unknown } };
    __AGENTSAM_DESKTOP_API_FETCH_INSTALLED__?: boolean;
  };
  return Boolean(w.__AGENTSAM_DESKTOP__)
    && typeof w.__TAURI__?.core?.invoke !== 'function'
    && !w.__AGENTSAM_DESKTOP_API_FETCH_INSTALLED__;
}

async function registryRequest(path: string, method = 'GET', body?: unknown) {
  const response = await fetch(path, {
    method, credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.ok === false) throw new Error(String(payload?.error || 'theme_request_failed_' + response.status));
  return payload;
}

function apiTheme(value: any): SettingsTheme {
  return {
    ...value,
    id: String(value.id),
    name: String(value.name || 'Untitled theme'),
    packageName: String(value.packageName || 'AgentSam appearance'),
    category: String(value.category || value.themeFamily || 'Appearance'),
    swatches: Array.isArray(value.swatches) ? value.swatches : [],
    cssVars: value.cssVars && typeof value.cssVars === 'object' ? value.cssVars : {},
    capabilities: value.capabilities || { preview: true, editable: value.source === 'account-custom', duplicable: true, publishable: false },
  } as SettingsTheme;
}

const activeThemeVariableNames = new Set<string>();
let activeStudioTheme: SettingsTheme | null = null;
let activeThemeLoadPromise: Promise<SettingsTheme | null> | null = null;
const ACTIVE_STUDIO_THEME_EVENT = 'agentsam:cms-theme-changed';

const THEME_STYLESHEET_ID = 'agentsam-cms-theme-stylesheet';

function loadStudioThemeStylesheet(theme: SettingsTheme): void {
  if (typeof document === 'undefined') return;
  const head = document.head;
  if (!head) return;
  let link = document.getElementById(THEME_STYLESHEET_ID) as HTMLLinkElement | null;
  if (!theme.cssUrl) {
    link?.remove();
    return;
  }
  if (link?.href === theme.cssUrl) return;
  if (!link) {
    link = document.createElement('link');
    link.id = THEME_STYLESHEET_ID;
    link.rel = 'stylesheet';
    link.addEventListener('load', () => {
      window.dispatchEvent(new CustomEvent('agentsam:cms-theme-css-loaded', {
        detail: { themeId: link?.dataset.themeId || theme.id },
      }));
    });
    head.appendChild(link);
  }
  link.dataset.themeId = theme.id;
  link.href = theme.cssUrl;
}

function applyThemeVariables(theme: SettingsTheme | undefined) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  for (const key of activeThemeVariableNames) root.style.removeProperty(key);
  activeThemeVariableNames.clear();
  if (theme?.cssVars) for (const [key, value] of Object.entries(theme.cssVars)) {
    if (/^--[a-zA-Z0-9_-]{1,78}$/.test(key) && typeof value === 'string' && value.length <= 120) {
      root.style.setProperty(key, value);
      activeThemeVariableNames.add(key);
    }
  }
  if (theme?.id) root.dataset.studioThemeId = theme.id;
  else delete root.dataset.studioThemeId;
  if (theme?.slug) root.dataset.cmsTheme = theme.slug;
  else delete root.dataset.cmsTheme;
  window.dispatchEvent(new CustomEvent('iam:invalidate-active-theme-fetch'));
}

function applyStudioThemeRecord(theme: SettingsTheme, accountId?: string | null): SettingsTheme {
  applyThemeVariables(theme);
  loadStudioThemeStylesheet(theme);
  const themeFamily = String(theme.themeFamily || theme.category || 'custom');
  const mode = theme.isDark === false || themeFamily.toLowerCase() === 'light' ? 'light' : 'dark';
  const appearance = projectStudioShellAppearance({
    id: theme.id,
    themeFamily,
    cssVars: theme.cssVars || {},
  }, { theme: mode, accentColor: undefined });
  applyStudioShellAppearance(appearance, document.documentElement);
  const resolvedAccountId = accountId
    || ((window as Window & { __shellUser?: { id?: string } }).__shellUser?.id || null);
  if (resolvedAccountId) writeStudioAppearanceCache(resolvedAccountId, appearance);
  activeStudioTheme = { ...theme, active: true };
  const detail = { theme: activeStudioTheme, appearance };
  window.dispatchEvent(new CustomEvent(ACTIVE_STUDIO_THEME_EVENT, { detail }));
  // Preserve the existing event contract for theme-aware surfaces.
  window.dispatchEvent(new CustomEvent('agentsam:theme-applied', { detail: appearance }));
  return activeStudioTheme;
}

export function getActiveStudioTheme(): SettingsTheme | null {
  return activeStudioTheme;
}

export function subscribeToActiveStudioTheme(callback: (theme: SettingsTheme) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ theme?: SettingsTheme }>).detail;
    const theme = detail?.theme || activeStudioTheme;
    if (theme) callback(theme);
  };
  window.addEventListener(ACTIVE_STUDIO_THEME_EVENT, listener);
  return () => window.removeEventListener(ACTIVE_STUDIO_THEME_EVENT, listener);
}

/** The Settings theme inventory is exclusively the account-scoped cms_themes registry. */
export async function listStudioThemes(): Promise<SettingsTheme[]> {
  if (typeof window === 'undefined' || themeRegistryUnavailable()) return [];
  const registry = await registryRequest('/api/studio/themes');
  const themes: SettingsTheme[] = Array.isArray(registry?.themes) ? registry.themes.map(apiTheme) : [];
  const activeId = registry?.activeThemeId ? String(registry.activeThemeId) : undefined;
  const active = activeId ? themes.find(theme => theme.id === activeId) : undefined;
  if (active) applyStudioThemeRecord(active, registry?.accountId || null);
  return themes.map(theme => ({ ...theme, active: theme.id === activeId || Boolean(theme.active) }));
}

/** Apply the active cms_themes appearance record; storefront themes are not shell themes. */
export async function applyActiveStudioTheme(force = false): Promise<SettingsTheme | null> {
  if (typeof window === 'undefined' || themeRegistryUnavailable()) return null;
  if (!force && activeStudioTheme) return activeStudioTheme;
  if (!force && activeThemeLoadPromise) return activeThemeLoadPromise;
  const request = (async () => {
    const registry = await registryRequest('/api/studio/themes');
    const activeId = registry?.activeThemeId ? String(registry.activeThemeId) : '';
    const themes: SettingsTheme[] = Array.isArray(registry?.themes) ? registry.themes.map(apiTheme) : [];
    const active = activeId ? themes.find(theme => theme.id === activeId) || null : null;
    if (!active) return null;
    return applyStudioThemeRecord(active, registry?.accountId || null);
  })();
  activeThemeLoadPromise = request;
  try {
    return await request;
  } finally {
    if (activeThemeLoadPromise === request) activeThemeLoadPromise = null;
  }
}

/** Create a blank site-scoped theme project or duplicate an existing local draft. */
export async function createThemeDraft(id: string | null, name: string) {
  const source = id ? await themeProjectStore.get(id) : undefined;
  if (id && !source) throw new Error('theme_project_not_found');
  const now = new Date().toISOString();
  const project = source
    ? validateThemeProject({ ...source, id: 'theme_' + crypto.randomUUID().replaceAll('-', ''), name, revision: 0, createdAt: now, updatedAt: now })
    : validateThemeProject({
        schema: THEME_PROJECT_SCHEMA,
        id: 'theme_' + crypto.randomUUID().replaceAll('-', ''),
        name,
        version: '0.1.0',
        revision: 0,
        createdAt: now,
        updatedAt: now,
        tokens: {},
        pages: [extractThemePage('<!doctype html><html><head><title>New theme</title></head><body><main><section><h1>New theme</h1><p>Start with your content.</p></section></main></body></html>', { slug: 'home', title: 'Home' })],
      });
  return themeProjectStore.save(project, { expectedVersion: 0 });
}

export async function openThemeProject(id: string, siteId?: string) {
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(id)) throw new Error('theme_project_id_invalid');
  if (siteId && !/^[A-Za-z0-9_-]{1,160}$/.test(siteId)) throw new Error('cms_site_context_invalid');
  const page = siteId ? '/admin/sites/' + encodeURIComponent(siteId) + '/themes/' + encodeURIComponent(id) + '/editor/home' : '/admin/theme-editor?' + new URLSearchParams({project:id,page:'home'});
  const destination = '/apps/ecommerce-cms-agentsam?' + new URLSearchParams({ page });
  if (window.location.hash.startsWith('#/')) window.location.hash = '#' + destination;
  else window.location.assign(destination);
}

async function applyCmsTheme(id: string) {
  const payload = await registryRequest('/api/studio/themes/' + encodeURIComponent(id) + '/apply', 'POST', {});
  if (!payload.theme) throw new Error('theme_apply_response_missing');
  const theme = apiTheme(payload.theme);
  activeThemeLoadPromise = null;
  applyStudioThemeRecord(theme, typeof payload.accountId === 'string' ? payload.accountId : null);
  window.dispatchEvent(new Event(THEME_PROJECTS_CHANGED));
  window.dispatchEvent(new Event('agentsam:theme-registry-changed'));
}

function downloadJson(filename: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const themeManagement = {
  async activateTheme(id: string) { await applyCmsTheme(id); },
  async applyTheme(id: string) { await applyCmsTheme(id); },
  async duplicateTheme(id: string, name: string, style: { themeFamily?: string; cssVars?: Record<string, string> } = {}) {
    const payload = await registryRequest('/api/studio/themes', 'POST', {
      name, source_theme_id: id, theme_family: style.themeFamily, css_vars: style.cssVars,
    });
    window.dispatchEvent(new Event(THEME_PROJECTS_CHANGED));
    return apiTheme(payload.theme);
  },
  async createTheme(name: string, style: { themeFamily?: string; cssVars?: Record<string, string> } = {}) {
    const payload = await registryRequest('/api/studio/themes', 'POST', {
      name, theme_family: style.themeFamily, css_vars: style.cssVars,
    });
    window.dispatchEvent(new Event(THEME_PROJECTS_CHANGED));
    return apiTheme(payload.theme);
  },
  async updateTheme(id: string, style: { name?: string; themeFamily?: string; cssVars?: Record<string, string> }) {
    const payload = await registryRequest('/api/studio/themes/' + encodeURIComponent(id), 'PUT', {
      name: style.name, theme_family: style.themeFamily, css_vars: style.cssVars,
    });
    window.dispatchEvent(new Event(THEME_PROJECTS_CHANGED));
    return apiTheme(payload.theme);
  },
  async archiveTheme(id: string) {
    await registryRequest('/api/studio/themes/' + encodeURIComponent(id), 'DELETE');
    window.dispatchEvent(new Event(THEME_PROJECTS_CHANGED));
  },
  async restoreTheme(id: string) {
    await registryRequest('/api/studio/themes/' + encodeURIComponent(id) + '/restore', 'POST', {});
    window.dispatchEvent(new Event(THEME_PROJECTS_CHANGED));
  },
  async importTheme(value: unknown) {
    const input = value as any;
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const themeFamily = typeof input?.themeFamily === 'string' ? input.themeFamily : 'custom';
    const cssVars = input?.cssVars && typeof input.cssVars === 'object' && !Array.isArray(input.cssVars) ? input.cssVars : {};
    if (!name) throw new Error('theme_name_required');
    await registryRequest('/api/studio/themes', 'POST', { name, theme_family: themeFamily, css_vars: cssVars });
    window.dispatchEvent(new Event(THEME_PROJECTS_CHANGED));
  },
  async exportTheme(id: string) {
    const theme = (await listStudioThemes()).find(item => item.id === id);
    if (!theme) throw new Error('theme_not_found_or_not_owned');
    downloadJson(theme.id + '.appearance-theme.json', {
      name: theme.name,
      themeFamily: (theme as any).themeFamily || theme.category,
      cssVars: theme.cssVars || {},
    });
  },
};
