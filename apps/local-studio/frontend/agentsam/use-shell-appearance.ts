import { useEffect, useRef, useState, type RefObject } from 'react';
import type { NavTheme, NavTokens } from '@inneranimalmedia/agentsam-nav';
import type { SettingsTheme } from '@inneranimalmedia/agentsam-settings/contracts';
import { projectStudioShellAppearance } from '../../shared/shell-appearance.mjs';
import {
  applyActiveStudioTheme,
  getActiveStudioTheme,
  subscribeToActiveStudioTheme,
} from '@/lib/themes/inventory';

function projectCmsTheme(theme: SettingsTheme) {
  const themeFamily = String(theme.themeFamily || theme.category || 'custom');
  const mode = theme.isDark === false || themeFamily.toLowerCase() === 'light' ? 'light' : 'dark';
  return projectStudioShellAppearance({
    id: theme.id,
    themeFamily,
    cssVars: theme.cssVars || {},
  }, { theme: mode, accentColor: undefined });
}

/**
 * Reads the account's active cms_themes record. The registry module owns
 * fetching, applying CSS variables, and caching; this hook only mirrors its
 * current theme into the navigation and embedded-home consumers.
 */
export function useShellAppearance(hostedAccountId: string | null, identityRevision: string) {
  const identityKey = `${hostedAccountId || ''}:${identityRevision}`;
  const previousIdentityKey = useRef(identityKey);
  const initialTheme = getActiveStudioTheme();
  const initialAppearance = initialTheme ? projectCmsTheme(initialTheme) : null;
  const [theme, setTheme] = useState<NavTheme>(() =>
    initialAppearance?.theme || (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'),
  );
  const [accent, setAccent] = useState(() => initialAppearance?.accentColor || '');
  const [navTokens, setNavTokens] = useState<NavTokens>(() => (initialAppearance?.tokens || {}) as NavTokens);

  useEffect(() => {
    let live = true;
    const update = (cmsTheme: SettingsTheme) => {
      const appearance = projectCmsTheme(cmsTheme);
      setNavTokens(appearance.tokens as NavTokens);
      setAccent(appearance.accentColor);
      setTheme(appearance.theme as NavTheme);
    };
    const unsubscribe = subscribeToActiveStudioTheme(update);
    const identityChanged = previousIdentityKey.current !== identityKey;
    previousIdentityKey.current = identityKey;
    const active = getActiveStudioTheme();
    if (active && !identityChanged) update(active);
    else {
      void applyActiveStudioTheme(identityChanged).then((cmsTheme) => {
        if (live && cmsTheme) update(cmsTheme);
      }).catch((error) => {
        console.warn('[agentsam/theme-registry]', error);
      });
    }
    return () => {
      live = false;
      unsubscribe();
    };
  }, [identityKey]);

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
        'surface-2': 'surface-2',
        ink: 'text',
        'ink-2': 'muted',
        muted: 'muted',
        line: 'border',
        hover: 'hover',
        focus: 'focus',
        accent: 'accent',
      } as const;

      for (const [role, token] of Object.entries(roles)) {
        const color = computed.getPropertyValue('--nav-' + token).trim();
        if (color) doc.documentElement.style.setProperty('--c-' + role, color);
      }

      const accentForeground = computed.getPropertyValue('--nav-accent-foreground').trim()
        || computed.getPropertyValue('--nav-primary-foreground').trim();
      if (accentForeground) doc.documentElement.style.setProperty('--c-accent-ink', accentForeground);
    };

    frame.addEventListener('load', sync);
    sync();
    return () => frame.removeEventListener('load', sync);
  }, [frameRef, pathname, theme, accent, navTokens]);
}
