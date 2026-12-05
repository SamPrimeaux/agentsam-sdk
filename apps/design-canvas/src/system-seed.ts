import { makeId } from './creative-model';
import type { ColorToken, DesignSystemDocument, ScaleToken, ShadowToken, TypeToken } from './creative-model';
import agentsamUiTokens from '../design-system/agentsam-ui.tokens.json';

type Colorway = { id: string; name: string };
const GROUPS: [RegExp, string][] = [
  [/^(accent-danger|accent-success|accent-warning|accent-info|on-danger)$/, 'Status'],
  [/^(color-primary|primary-|on-primary|accent$|border-focus)/, 'Brand and accent'],
  [/^bg-/, 'Backgrounds'], [/^text-/, 'Text'], [/^border/, 'Borders'], [/^glass-/, 'Glass'], [/^scrim$/, 'Overlays'],
];
const groupOf = (name: string) => (GROUPS.find(([re]) => re.test(name)) || [null, 'Palette'])[1];
const SHADOW = /^(-?[\d.]+)(?:px)?\s+(-?[\d.]+)(?:px)?\s+(-?[\d.]+)(?:px)?(?:\s+(-?[\d.]+)(?:px)?)?\s+(.+)$/;

/** Reads a tokens.json in the AgentSam cms_themes vocabulary (color.themes + per-theme token values). */
export function systemFromTokens(parsed: any): Partial<DesignSystemDocument> {
  const themes: Colorway[] = (parsed?.color?.themes || []).map((t: any) => ({ id: String(t.id), name: String(t.name || t.id) }));
  const first = themes[0]?.id;
  const pick = (value: any) => (value && typeof value === 'object' ? String(value[first] ?? Object.values(value)[0] ?? '') : String(value ?? ''));
  const colors: ColorToken[] = (parsed?.color?.tokens || []).map((t: any) => ({
    id: makeId('color'), name: String(t.name), value: pick(t.value), group: groupOf(String(t.name)), note: String(t.usage || ''),
    modes: t.value && typeof t.value === 'object' ? Object.fromEntries(Object.entries(t.value).map(([k, v]) => [k, String(v)])) : undefined,
  }));
  const scale = (list: any[]): ScaleToken[] => (list || []).map((t) => ({ id: makeId('scale'), name: String(t.name), value: parseFloat(String(t.value)), unit: 'px' })).filter((t) => Number.isFinite(t.value));
  const shadows: ShadowToken[] = (parsed?.shadow?.tokens || []).flatMap((t: any) => {
    const m = SHADOW.exec(pick(t.value).trim());
    return m ? [{ id: makeId('shadow'), name: String(t.name), x: +m[1], y: +m[2], blur: +m[3], spread: +(m[4] || 0), color: m[5] }] : [];
  });
  const fam = parsed?.type?.families || {};
  const typography: TypeToken[] = ([['Display', fam.display, 32], ['Body', fam.sans, 15], ['Mono', fam.mono, 13]] as [string, string, number][])
    .filter(([, family]) => family).map(([role, family, size]) => ({ id: makeId('type'), role, family, size, weight: 400, lineHeight: 1.5 }));
  return { colorways: themes, colors, radii: scale(parsed?.radius?.tokens), spacing: scale(parsed?.spacing?.tokens), shadows, typography };
}

/** The AgentSam UI design system as a ready-to-edit starter (guidance plus every token). */
export function agentsamUiSystem(): Partial<DesignSystemDocument> {
  return {
    description: 'A quiet workspace in cool greys with one clear blue. Every color is a cms_themes token, so any colorway recolors every component. Slate, Light and Graphite are the three references.',
    principles: [
      'Write in sentence case, second person, plain verbs. Name an action by what it does.',
      'Every color comes from a token, never a literal.',
      'Never show developer text in the interface. Ship a working default instead.',
      'Light glass on dark surfaces, dark glass on light surfaces.',
    ],
    guidance: {
      tokens: 'Page uses bg-canvas, sidebars bg-surface, cards, composer, menus and dialogs bg-elevated. Text runs text-primary, text-secondary, text-muted in that order.',
      components: 'Build menus, selects, dialogs and the composer from the shared primitives so colorways apply everywhere. Hover and selected rows use bg-hover.',
      accessibility: 'Body text clears 4.5:1 and control outlines 3:1 in every colorway. Focus is a solid 2px border-focus ring.',
    },
    ...systemFromTokens(agentsamUiTokens),
  };
}
