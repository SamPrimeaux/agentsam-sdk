import type { AgentSamEditorPalette, AgentSamMonacoThemeData } from '@inneranimalmedia/agentsam-ide/monaco';
import type { SettingsTheme } from '@inneranimalmedia/agentsam-settings/contracts';

const MONACO_BASES = new Set(['vs', 'vs-dark', 'hc-black', 'hc-light']);

/** Build the portable Monaco palette from the active cms_themes record. */
export function fromCmsStudioTheme(theme: SettingsTheme | null | undefined): AgentSamEditorPalette {
  const cssVars = theme?.cssVars || {};
  const themeData = (theme?.monacoThemeData || null) as AgentSamMonacoThemeData | null;
  const colors = themeData?.colors || {};
  const rules = themeData?.rules || [];
  const rootStyle = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null;
  const read = (names: string[], fallback: string): string => {
    for (const name of names) {
      const value = cssVars[name] || rootStyle?.getPropertyValue(name).trim();
      if (value) return value;
    }
    return fallback;
  };
  const ruleColor = (token: string): string | undefined =>
    rules.find((rule) => rule.token === token)?.foreground;
  const isLight = theme?.isDark === false || String(theme?.themeFamily || theme?.category || '').toLowerCase() === 'light'
    || (!theme && typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light');
  const requestedBase = themeData?.base;
  const base = requestedBase && MONACO_BASES.has(requestedBase) ? requestedBase : isLight ? 'vs' : 'vs-dark';
  const background = colors['editor.background'] || theme?.monacoBg || read(['--bg-canvas', '--background'], isLight ? '#f7f8fa' : '#191c22');
  const foreground = colors['editor.foreground'] || read(['--text-primary', '--foreground'], isLight ? '#202733' : '#f2f4f7');
  const accent = colors['editorCursor.foreground'] || read(['--color-primary', '--accent'], isLight ? '#245fb5' : '#5c72b1');
  const muted = colors['editorLineNumber.foreground'] || read(['--text-muted'], isLight ? '#657184' : '#aab2c0');

  return {
    base,
    themeId: theme?.monacoTheme || 'agentsam-cms-theme',
    monacoThemeData: themeData || undefined,
    background,
    foreground,
    panel: colors['editorWidget.background'] || read(['--bg-panel', '--bg-surface', '--card'], background),
    border: colors['editorWidget.border'] || read(['--border', '--color-border'], muted),
    muted,
    accent,
    comment: ruleColor('comment') || muted,
    string: ruleColor('string') || read(['--accent-success'], accent),
    keyword: ruleColor('keyword') || read(['--accent'], accent),
  };
}
