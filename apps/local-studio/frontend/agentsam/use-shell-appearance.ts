import { useEffect, useState, type RefObject } from 'react';
import type { NavTheme, NavTokens } from '@inneranimalmedia/agentsam-nav';
import {
  projectStudioShellAppearance,
  applyStudioShellAppearance,
  bootstrapStudioAppearanceFromCache,
  writeStudioAppearanceCache,
} from '../../shared/shell-appearance.mjs';
import { applyActiveStudioTheme } from '@/lib/themes/inventory';
import { THEME_PROJECTS_CHANGED } from '@/lib/themes/projects';
import { knownHostedAccountId, resolveHostedAccountId } from '@/lib/themes/hosted-account';

const DEFAULT_ACCENTS = ['#8B5CF6', '#2563EB', '#0D9488', '#BE185D'] as const;

let bootstrappedAppearance: ReturnType<typeof bootstrapStudioAppearanceFromCache> | undefined;

function initialCachedAppearance() {
  if (typeof window === 'undefined') return null;
  if (bootstrappedAppearance === undefined) {
    bootstrappedAppearance = bootstrapStudioAppearanceFromCache(undefined, document.documentElement);
  }
  return bootstrappedAppearance;
}

/**
 * Owns the appearance lifecycle: cache-first paint, account theme registry
 * reconciliation, stale-request protection, and the account-scoped cache.
 */
export function useShellAppearance(hostedAccountId: string | null, identityRevision: string) {
  const [theme, setTheme] = useState<NavTheme>(() => initialCachedAppearance()?.theme || 'dark');
  const [accent, setAccent] = useState(() => initialCachedAppearance()?.accentColor || DEFAULT_ACCENTS[0]);
  const [navTokens, setNavTokens] = useState<NavTokens>(() => initialCachedAppearance()?.tokens || {});

  useEffect(() => {
    let themeSyncRevision = 0;
    const sessionAccountId = hostedAccountId;

    const paint = (
      appearance: ReturnType<typeof projectStudioShellAppearance>,
      accountId: string | null,
    ) => {
      applyStudioShellAppearance(appearance, document.documentElement);
      setNavTokens(appearance.tokens);
      setAccent(appearance.accentColor);
      setTheme(appearance.theme);
      if (accountId) writeStudioAppearanceCache(accountId, appearance);
      window.dispatchEvent(new CustomEvent('agentsam:theme-applied', { detail: appearance }));
    };

    const syncRegistryTheme = async () => {
      const revision = ++themeSyncRevision;
      const cached = bootstrapStudioAppearanceFromCache(
        sessionAccountId || knownHostedAccountId() || undefined,
        document.documentElement,
      );
      if (cached && revision === themeSyncRevision) {
        setNavTokens(cached.tokens);
        setAccent(cached.accentColor);
        setTheme(cached.theme);
      }

      const fallbackAccent = cached?.accentColor || DEFAULT_ACCENTS[0];
      const systemTheme = cached?.theme || (
        typeof window.matchMedia === 'function'
          && window.matchMedia('(prefers-color-scheme: light)').matches
          ? 'light'
          : 'dark'
      );

      try {
        const accountId = sessionAccountId || await resolveHostedAccountId();
        if (revision !== themeSyncRevision) return;
        const activeTheme = accountId ? await applyActiveStudioTheme() : null;
        if (revision !== themeSyncRevision) return;
        paint(projectStudioShellAppearance(activeTheme, {
          theme: systemTheme,
          accentColor: fallbackAccent,
        }), accountId);
      } catch (error) {
        if (revision !== themeSyncRevision) return;
        if (cached) {
          paint(cached, null);
          console.warn('[agentsam/theme-registry]', error);
          return;
        }
        paint(projectStudioShellAppearance(null, {
          theme: systemTheme,
          accentColor: fallbackAccent,
        }), null);
        console.warn('[agentsam/theme-registry]', error);
      }
    };

    void syncRegistryTheme();
    const onRegistryThemeChanged = () => { void syncRegistryTheme(); };
    window.addEventListener(THEME_PROJECTS_CHANGED, onRegistryThemeChanged);
    window.addEventListener('agentsam:theme-registry-changed', onRegistryThemeChanged);
    return () => {
      themeSyncRevision += 1;
      window.removeEventListener(THEME_PROJECTS_CHANGED, onRegistryThemeChanged);
      window.removeEventListener('agentsam:theme-registry-changed', onRegistryThemeChanged);
    };
  }, [hostedAccountId, identityRevision]);

  return { theme, accent, navTokens };
}

/** Mirrors theme tokens into the legacy, same-origin commerce home document. */
export function useEmbeddedHomeAppearance(
  frameRef: RefObject<HTMLIFrameElement | null>,
  pathname: string,
  theme: NavTheme,
  accent: string,
  navTokens: NavTokens,
) {
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;

    const sync = () => {
      let doc: Document | null = null;
      try {
        doc = frame.contentDocument;
      } catch {
        return;
      }
      if (!doc?.documentElement) return;

      doc.documentElement.dataset.theme = theme;
      const host = frame.closest('.agentsam-shell') ?? document.documentElement;
      const computed = getComputedStyle(host);
      const roles = {
        bg: 'canvas',
        surface: 'surface',
        'surface-2': 'hover',
        ink: 'text',
        'ink-2': 'muted',
        muted: 'muted',
        line: 'border',
        hover: 'hover',
        focus: 'accent',
        accent: 'accent',
      } as const;

      for (const [role, token] of Object.entries(roles)) {
        const color = computed.getPropertyValue('--nav-' + token).trim();
        if (color) doc.documentElement.style.setProperty('--c-' + role, color);
      }

      const foreground = computed.getPropertyValue('--nav-text').trim();
      if (foreground) {
        doc.documentElement.style.setProperty(
          '--c-accent-ink',
          computed.getPropertyValue('--nav-canvas').trim() || (theme === 'dark' ? '#101719' : '#ffffff'),
        );
      }
    };

    frame.addEventListener('load', sync);
    sync();
    return () => frame.removeEventListener('load', sync);
  }, [frameRef, pathname, theme, accent, navTokens]);
}
