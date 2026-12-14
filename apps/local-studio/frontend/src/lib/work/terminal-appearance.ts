/**
 * Terminal appearance — one theme authority, per-session overrides on top.
 *
 *   base      account theme projection (active cms_themes CSS variables)
 *   profile   named palette: "cms" (follow base) or a Local/Remote/Sandbox lane
 *   override  per-session background / foreground / font size / line height
 *
 * Lane profiles preserve LOCAL / CLOUD(remote) / SANDBOX identity in cursor accents
 * while all surfaces continue to follow the CMS theme. Changing one session writes
 * only that session's override; it never touches the app theme or other sessions.
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { useEffect, useState } from "react";

export type TerminalProfileId = "cms" | "local" | "remote" | "sandbox";

export const TERMINAL_PROFILES: ReadonlyArray<{ id: TerminalProfileId; label: string; hint: string }> = [
  { id: "cms", label: "Theme Default", hint: "Follows the account theme" },
  { id: "local", label: "Local", hint: "Your computer" },
  { id: "remote", label: "Remote", hint: "Connected remote runtime" },
  { id: "sandbox", label: "Sandbox", hint: "Isolated disposable runtime" },
];

export type TerminalFontId = "system" | "menlo" | "plex" | "jetbrains";

export const TERMINAL_FONTS: ReadonlyArray<{ id: TerminalFontId; label: string; family: string }> = [
  { id: "system", label: "System Mono", family: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" },
  { id: "menlo", label: "Menlo", family: "Menlo, Monaco, Consolas, monospace" },
  { id: "plex", label: "IBM Plex Mono", family: "'IBM Plex Mono', ui-monospace, Menlo, monospace" },
  { id: "jetbrains", label: "JetBrains Mono", family: "'JetBrains Mono', ui-monospace, Menlo, monospace" },
];

export type TerminalFontWeight = 300 | 400 | 500 | 600 | 700;
export const TERMINAL_FONT_WEIGHTS = [300, 400, 500, 600, 700] as const;

export type SessionAppearance = {
  fontWeight?: TerminalFontWeight;
  profileId?: TerminalProfileId;
  background?: string;
  foreground?: string;
  fontSize?: number;
  lineHeight?: number;
  fontId?: TerminalFontId;
};

export type XtermPalette = {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  selectionForeground?: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed?: string;
  brightGreen?: string;
  brightYellow?: string;
  brightBlue?: string;
  brightMagenta?: string;
  brightCyan?: string;
  brightWhite: string;
};

export type ResolvedAppearance = {
  profileId: TerminalProfileId;
  profileLabel: string;
  theme: XtermPalette;
  fontSize: number;
  lineHeight: number;
  fontId: TerminalFontId;
  fontFamily: string;
  fontWeight: TerminalFontWeight;
  minimumContrastRatio: number;
  /** WCAG contrast of foreground on background; xterm also enforces the minimum per cell. */
  contrast: number;
  customized: boolean;
};

export const DEFAULT_FONT_SIZE = 12.5;
export const DEFAULT_LINE_HEIGHT = 1.35;
export const FONT_SIZE_RANGE = { min: 10, max: 24 } as const;
export const LINE_HEIGHT_RANGE = { min: 1, max: 2 } as const;
export const MIN_CONTRAST_RATIO = 4.5;

export type CmsTerminalTokens = {
  background: string;
  foreground: string;
  accent: string;
  clay: string;
  destructive: string;
  success: string;
  warning: string;
};

/** Read terminal colors from the CSS variables projected from the active cms_themes row. */
export function readCmsTerminalTokens(): CmsTerminalTokens {
  const style = typeof document !== "undefined" ? getComputedStyle(document.documentElement) : null;
  const read = (names: string[], fallback: string) => {
    for (const name of names) {
      const value = style?.getPropertyValue(name).trim();
      if (value && normalizeHex(value)) return normalizeHex(value)!;
    }
    return fallback;
  };
  return {
    background: read(["--bg-canvas", "--color-background"], "#191c22"),
    foreground: read(["--text-primary", "--color-foreground"], "#f2f4f7"),
    accent: read(["--color-primary", "--accent"], "#5c72b1"),
    clay: read(["--text-muted", "--color-muted-foreground"], "#aab2c0"),
    destructive: read(["--accent-danger", "--color-destructive"], "#d46f7a"),
    success: read(["--accent-success", "--color-success"], "#63b58d"),
    warning: read(["--accent-warning", "--color-warning"], "#cda45e"),
  };
}

const HEX = /^#[0-9a-f]{6}$/i;
const LIGHT_TEXT = "#f3f1ec";
const DARK_TEXT = "#070708";

export function normalizeHex(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const prefixed = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  return HEX.test(prefixed) ? prefixed.toLowerCase() : null;
}

function channel(value: number) {
  const s = value / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const h = normalizeHex(hex);
  if (!h) return 0;
  const r = parseInt(h.slice(1, 3), 16);
  const g = parseInt(h.slice(3, 5), 16);
  const b = parseInt(h.slice(5, 7), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const [hi, lo] = a >= b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

/** Keep `preferred` when it is readable on `background`; otherwise pick light or dark text. */
export function readableForeground(background: string, preferred: string): string {
  if (contrastRatio(preferred, background) >= MIN_CONTRAST_RATIO) return preferred;
  return contrastRatio(LIGHT_TEXT, background) >= contrastRatio(DARK_TEXT, background) ? LIGHT_TEXT : DARK_TEXT;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function clampFontSize(value: number) {
  return Math.round(clamp(value, FONT_SIZE_RANGE.min, FONT_SIZE_RANGE.max) * 2) / 2;
}

export function clampLineHeight(value: number) {
  return Math.round(clamp(value, LINE_HEIGHT_RANGE.min, LINE_HEIGHT_RANGE.max) * 20) / 20;
}

/** ANSI colors and surfaces are derived from the active CMS theme tokens. */
export function cmsPalette(tokens: CmsTerminalTokens): XtermPalette {
  return {
    background: tokens.background,
    foreground: tokens.foreground,
    cursor: tokens.accent,
    cursorAccent: tokens.background,
    selectionBackground: `${tokens.accent}55`,
    selectionForeground: tokens.foreground,
    black: tokens.background,
    red: tokens.destructive,
    green: tokens.success,
    yellow: tokens.warning,
    blue: tokens.accent,
    magenta: tokens.accent,
    cyan: tokens.clay,
    white: tokens.foreground,
    brightBlack: tokens.clay,
    brightRed: tokens.destructive,
    brightGreen: tokens.success,
    brightYellow: tokens.warning,
    brightBlue: tokens.accent,
    brightMagenta: tokens.accent,
    brightCyan: tokens.clay,
    brightWhite: tokens.foreground,
  };
}

/** Keep lane identity in the cursor/selection only; surfaces always follow cms_themes. */
export function lanePalette(lane: "local" | "remote" | "sandbox", tokens: CmsTerminalTokens): XtermPalette {
  const palette = cmsPalette(tokens);
  const cursor = lane === "local" ? tokens.success : lane === "remote" ? tokens.accent : tokens.warning;
  return {
    ...palette,
    cursor,
    cursorAccent: tokens.background,
    selectionBackground: `${cursor}44`,
    selectionForeground: tokens.foreground,
  };
}

export type ResolveInput = {
  tokens: CmsTerminalTokens;
  defaultProfileId: TerminalProfileId;
  defaultFontId?: TerminalFontId;
  override?: SessionAppearance;
};

export function resolveAppearance({ tokens, defaultProfileId, defaultFontId = "system", override }: ResolveInput): ResolvedAppearance {
  const profileId = override?.profileId ?? defaultProfileId;
  const theme = profileId === "cms" ? cmsPalette(tokens) : lanePalette(profileId, tokens);
  const background = normalizeHex(override?.background);
  const foreground = normalizeHex(override?.foreground);
  if (background) {
    theme.background = background;
    theme.cursorAccent = background;
    // A custom background must stay legible without the user also picking a foreground.
    theme.foreground = readableForeground(background, theme.foreground);
    theme.brightWhite = theme.foreground;
    if (profileId === "cms") {
      theme.black = background;
      theme.white = theme.foreground;
    }
  }
  if (foreground) {
    theme.foreground = foreground;
    theme.brightWhite = foreground;
  }
  const label = TERMINAL_PROFILES.find((p) => p.id === profileId)?.label ?? "Theme Default";
  const fontId = TERMINAL_FONTS.some((font) => font.id === override?.fontId)
    ? override!.fontId! : (TERMINAL_FONTS.some((font) => font.id === defaultFontId) ? defaultFontId! : "system");
  return {
    fontId,
    fontWeight: TERMINAL_FONT_WEIGHTS.includes(override?.fontWeight as TerminalFontWeight) ? override!.fontWeight! : 400,
    fontFamily: TERMINAL_FONTS.find((font) => font.id === fontId)!.family,
    profileId,
    profileLabel: label,
    theme,
    fontSize: clampFontSize(override?.fontSize ?? DEFAULT_FONT_SIZE),
    lineHeight: clampLineHeight(override?.lineHeight ?? DEFAULT_LINE_HEIGHT),
    minimumContrastRatio: MIN_CONTRAST_RATIO,
    contrast: contrastRatio(theme.foreground, theme.background),
    customized: Boolean(override && Object.values(override).some((v) => v !== undefined)),
  };
}

export type SavedTerminalProfile = {id:string; name:string; appearance:SessionAppearance};
type AppearanceState = {
  savedProfiles: SavedTerminalProfile[];
  saveProfile(sessionId:string,name:string): string;
  applySavedProfile(sessionId:string,id:string): void;
  defaultProfileId: TerminalProfileId;
  defaultFontId: TerminalFontId;
  sessions: Record<string, SessionAppearance>;
  setDefaultProfile(id: TerminalProfileId): void;
  setDefaultFont(id: TerminalFontId): void;
  patchSession(sessionId: string, patch: SessionAppearance): void;
  setProfile(sessionId: string, id: TerminalProfileId): void;
  resetSession(sessionId: string): void;
  prune(validSessionIds: string[]): void;
};

const PROFILE_IDS = new Set<string>(TERMINAL_PROFILES.map((p) => p.id));
const FONT_IDS = new Set<string>(TERMINAL_FONTS.map((f) => f.id));

function sanitize(patch: SessionAppearance): SessionAppearance {
  const out: SessionAppearance = {};
  if (patch.fontWeight !== undefined && TERMINAL_FONT_WEIGHTS.includes(patch.fontWeight)) out.fontWeight = patch.fontWeight;
  if (patch.profileId !== undefined && PROFILE_IDS.has(patch.profileId)) out.profileId = patch.profileId;
  const bg = normalizeHex(patch.background);
  if (bg) out.background = bg;
  const fg = normalizeHex(patch.foreground);
  if (fg) out.foreground = fg;
  if (typeof patch.fontId === "string" && FONT_IDS.has(patch.fontId)) out.fontId = patch.fontId;
  if (typeof patch.fontSize === "number" && Number.isFinite(patch.fontSize)) out.fontSize = clampFontSize(patch.fontSize);
  if (typeof patch.lineHeight === "number" && Number.isFinite(patch.lineHeight)) out.lineHeight = clampLineHeight(patch.lineHeight);
  return out;
}

export const useTerminalAppearanceStore = create<AppearanceState>()(
  persist(
    (set) => ({
      defaultProfileId: "cms",
      defaultFontId: "system",
      sessions: {},
      savedProfiles: [],
      saveProfile(sessionId,name) {
        const clean = name.trim().slice(0,60);
        if (!clean) return "";
        const current = resolveSessionAppearance(sessionId);
        const profile = {id:crypto.randomUUID(),name:clean,appearance:sanitize({profileId:current.profileId,background:current.theme.background,foreground:current.theme.foreground,fontId:current.fontId,fontSize:current.fontSize,fontWeight:current.fontWeight,lineHeight:current.lineHeight})};
        set(state=>({savedProfiles:[...state.savedProfiles,profile]}));
        return profile.id;
      },
      applySavedProfile(sessionId,id) {
        set(state=>{const profile=state.savedProfiles.find(p=>p.id===id);return profile?{sessions:{...state.sessions,[sessionId]:sanitize(profile.appearance)}}:state;});
      },
      setDefaultProfile(id) {
        if (PROFILE_IDS.has(id)) set({ defaultProfileId: id });
      },
      setDefaultFont(id) {
        if (FONT_IDS.has(id)) set({ defaultFontId: id });
      },
      patchSession(sessionId, patch) {
        if (!sessionId) return;
        set((state) => ({
          sessions: { ...state.sessions, [sessionId]: { ...state.sessions[sessionId], ...sanitize(patch) } },
        }));
      },
      setProfile(sessionId, id) {
        if (!sessionId || !PROFILE_IDS.has(id)) return;
        set((state) => {
          // Choosing a named profile replaces that session's custom colors only.
          const { fontSize, lineHeight, fontId, fontWeight } = state.sessions[sessionId] ?? {};
          return { sessions: { ...state.sessions, [sessionId]: { profileId: id, fontSize, lineHeight, fontId, fontWeight } } };
        });
      },
      resetSession(sessionId) {
        set((state) => {
          if (!(sessionId in state.sessions)) return state;
          const { [sessionId]: _removed, ...rest } = state.sessions;
          return { sessions: rest };
        });
      },
      prune(validSessionIds) {
        const valid = new Set(validSessionIds);
        set((state) => {
          const keys = Object.keys(state.sessions);
          if (keys.every((key) => valid.has(key))) return state;
          return { sessions: Object.fromEntries(Object.entries(state.sessions).filter(([key]) => valid.has(key))) };
        });
      },
    }),
    {
      name: "agentsam-terminal-appearance-v1",
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ defaultProfileId: state.defaultProfileId, defaultFontId: state.defaultFontId, sessions: state.sessions, savedProfiles: state.savedProfiles }),
    },
  ),
);

export function resolveSessionAppearance(sessionId: string): ResolvedAppearance {
  const { defaultProfileId, defaultFontId, sessions } = useTerminalAppearanceStore.getState();
  return resolveAppearance({ tokens: readCmsTerminalTokens(), defaultProfileId, defaultFontId, override: sessions[sessionId] });
}

/** Re-resolve when this session's override, the default profile, or the account theme changes. */
export function watchSessionAppearance(sessionId: string, apply: (next: ResolvedAppearance) => void): () => void {
  let last = JSON.stringify(resolveSessionAppearance(sessionId));
  const check = () => {
    const next = resolveSessionAppearance(sessionId);
    const key = JSON.stringify(next);
    if (key === last) return;
    last = key;
    apply(next);
  };
  const unsubscribe = useTerminalAppearanceStore.subscribe(check);
  const onTheme = () => check();
  if (typeof window !== "undefined") window.addEventListener("agentsam:cms-theme-changed", onTheme);
  return () => {
    unsubscribe();
    if (typeof window !== "undefined") window.removeEventListener("agentsam:cms-theme-changed", onTheme);
  };
}

export function useSessionAppearance(sessionId: string): ResolvedAppearance {
  const [appearance, setAppearance] = useState(() => resolveSessionAppearance(sessionId));
  useEffect(() => {
    setAppearance(resolveSessionAppearance(sessionId));
    return watchSessionAppearance(sessionId, setAppearance);
  }, [sessionId]);
  return appearance;
}

/** Native NSColorPanel (and the in-app picker) write a live background for one session. */
export function applySessionBackground(sessionId: string, hex: string) {
  const normalized = normalizeHex(hex);
  if (!normalized) return false;
  useTerminalAppearanceStore.getState().patchSession(sessionId, { background: normalized });
  return true;
}
