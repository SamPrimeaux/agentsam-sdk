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


/** Every surface already drawn as a canvas, catalogued as a system component: [name, surface, what it is, source canvases]. */
const CANVAS_COMPONENTS: [string, string, string, string][] = [
  ['App shell', 'Shell', 'Top bar, sidenav, thread column and details panel. Panels collapse independently.', 'Agent Sam shell, App shell light, Shell with panels collapsed'],
  ['Thread menu', 'Shell', 'Schedule, turn into skill, copy session ID, pin, rename, add to project, archive, delete.', 'Shell with thread menu'],
  ['Model picker', 'Shell', 'Deep, Balanced, Fast and Instant tiers with an effort row and a more-models row.', 'Shell with model picker'],
  ['Details panel', 'Shell', 'Progress, Outputs and Context sections with suggested connectors.', 'Agent Sam shell'],
  ['Composer', 'Shell', 'Message field with attachment tiles, add menu, run mode, model label, voice and send. Lit edge while active.', 'Agent Sam shell, Side Assistant'],
  ['Side assistant', 'Assistant', 'Docked assistant beside a document. Collapses to a handle and opens as a sheet on mobile.', 'Side Assistant, collapsed, mobile sheet, light'],
  ['Agent workspace', 'Assistant', 'Co-worker threads running beside the lead agent, each with its own quiet accent.', 'Agent workspace'],
  ['Mini AgentSam', 'Assistant', 'Ask-for-changes pill and slide drawer on any canvas, with settings and publish confirm.', 'Mini AgentSam on canvas, settings open, light, Publish confirm'],
  ['Canvas editor', 'Canvas', 'Artboards, structure list, insert menu, zoom and a floating tool bar.', 'Canvas editor, Design canvas editor, light'],
  ['Jump to', 'Canvas', 'Search across artboards and layers.', 'Design canvas, Jump to'],
  ['Screen sizes', 'Canvas', 'Preset device sizes for an artboard.', 'Design canvas, screen sizes'],
  ['Theme settings', 'Canvas', 'Per-document colorway and token overrides.', 'Design canvas, theme settings'],
  ['Publish popover', 'Canvas', 'Publish target, visibility and confirm.', 'Design canvas, publish, Publish confirm'],
  ['Play-through', 'Canvas', 'Present artboards in order.', 'Design canvas, play-through'],
  ['Editor embeds', 'Canvas', 'Installed apps embedded inside an editor.', 'Editor with app embeds'],
  ['Canvas library', 'Library', 'Browse, search and open saved canvases.', 'Canvas library'],
  ['Save to library', 'Library', 'Name, tag and save a canvas as a reusable template.', 'Save to library'],
  ['App listing', 'Apps', 'Store page for an installable app.', 'App listing'],
  ['Install app', 'Apps', 'Permissions review and install confirm.', 'Install app'],
  ['Installed app', 'Apps', 'Post-install state with next steps.', 'Installed app'],
  ['Plan picker', 'Onboarding', 'Choose a plan with a comparison and trial call to action.', 'Choose a plan'],
  ['Trial checkout', 'Onboarding', 'Payment form for starting a trial.', 'Start your trial'],
  ['Setup goals', 'Onboarding', 'Pick what you want to do first.', 'What can we help you do'],
  ['Workspace setup', 'Onboarding', 'Name the workspace and invite people.', 'Workspace setup'],
  ['Welcome home', 'Onboarding', 'First-run home with suggested starts.', 'Welcome home'],
  ['Button variants', 'Controls', 'Primary, secondary, ghost, danger and icon buttons across sizes and states.', 'Button variants, light'],
  ['Loading states', 'Controls', 'Skeletons, spinners and progress for every surface.', 'Loading states, light'],
  ['Style spec', 'Controls', 'Type, color and spacing reference sheet.', 'Style spec'],
  ['Mobile navigation', 'Mobile', 'Chats, spaces, files, workflows, menu and more menu.', 'Mobile Chats, Spaces, Files, Workflows, Menu, More menu'],
  ['Mobile thread', 'Mobile', 'Chat thread with composer and the AgentSam mobile layout.', 'Mobile Chat thread, AgentSam mobile'],
  ['Mobile drawers', 'Mobile', 'Insert, pages, comments and share drawers.', 'Mobile Insert drawer, Pages drawer, Comments drawer, Share'],
  ['Mobile canvas', 'Mobile', 'Open an artboard, play, properties and tap-to-comment.', 'Mobile Canvas, Open an artboard, Play, Properties and AgentSam, Add a comment'],
  ['Workbench decks', 'Workbench', 'Decks view at desktop, tablet and tablet landscape.', 'Workbench Decks'],
  ['Workbench fonts', 'Workbench', 'Fonts view at three sizes.', 'Workbench Fonts'],
  ['Workbench icons', 'Workbench', 'Icons view at three sizes.', 'Workbench Icons'],
  ['Workbench themes', 'Workbench', 'Themes view from tablet to wide.', 'Workbench Themes'],
  ['Workbench workflows', 'Workbench', 'Workflows view at three sizes.', 'Workbench Workflows'],
  ['CMS editor workspace', 'Workbench', 'Theme and content editor with the assistant docked.', 'CMS editor workspace'],
  ['Browser control', 'Reference', 'How the assistant drives a browser, shown as a reference.', 'Browser control reference'],
];
const canvasComponents = () => CANVAS_COMPONENTS.map(([name, variant, about, from]) => ({ id: makeId('component'), name, variant, description: about + ' Source canvas: ' + from + '.' }));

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
    components: canvasComponents(),
    ...systemFromTokens(agentsamUiTokens),
  };
}
