import { lazy, Suspense, type ComponentProps } from "react";

/**
 * The shell, Side Stage and full-page routes share one deferred entry per feature.
 * Keep this module lightweight: no runtime imports of the underlying surfaces.
 * React retains each resolved module after first use; the host still controls
 * mounting, visibility and session lifetime.
 */
const Files = lazy(() => import("./files").then(m => ({ default: m.FilesStage })));
const Terminal = lazy(() => import("./terminal").then(m => ({ default: m.TerminalPane })));
const Browser = lazy(() => import("./browser").then(m => ({ default: m.BrowserStage })));
const Database = lazy(() => import("./database-stage").then(m => ({ default: m.DatabaseStage })));
const Code = lazy(() => import("./code-workspace").then(m => ({ default: m.CodeWorkspace })));
const DatabaseWorkspace = lazy(() => import("../database/DatabasePage").then(m => ({ default: m.DatabasePage })));
const Canvas = lazy(() => import("./creative-workspace-stage").then(m => ({ default: m.CreativeWorkspaceStage })));
const CanvasEntry = lazy(() => import("./canvas-entry-stage").then(m => ({ default: m.CanvasEntryStage })));
const ThemeEditor = lazy(() => import("../themes/CmsThemeCodeEditor").then(m => ({ default: m.CmsThemeCodeEditor })));

function CanvasLoading() {
  return <div role="status" className="grid h-full min-h-[200px] place-items-center text-sm text-muted-foreground">Opening workspace…</div>;
}

function SurfaceLoading({ label }: { label: string }) {
  return <div role="status" className="grid h-full min-h-0 w-full place-items-center text-sm text-muted-foreground">Opening {label}…</div>;
}

export function FilesStage(props: ComponentProps<typeof Files>) {
  return <Suspense fallback={<SurfaceLoading label="Files" />}><Files {...props} /></Suspense>;
}
export function TerminalPane(props: ComponentProps<typeof Terminal>) {
  return <Suspense fallback={<SurfaceLoading label="Terminal" />}><Terminal {...props} /></Suspense>;
}
export function BrowserStage(props: ComponentProps<typeof Browser>) {
  return <Suspense fallback={<SurfaceLoading label="Browser" />}><Browser {...props} /></Suspense>;
}
export function DatabaseStage() {
  return <Suspense fallback={<SurfaceLoading label="Database" />}><Database /></Suspense>;
}
export function CodeWorkspace(props: ComponentProps<typeof Code>) {
  return <Suspense fallback={<SurfaceLoading label="Code" />}><Code {...props} /></Suspense>;
}
export function DatabasePage() {
  return <Suspense fallback={<SurfaceLoading label="Database" />}><DatabaseWorkspace /></Suspense>;
}
export function CmsThemeCodeEditor(props: ComponentProps<typeof ThemeEditor>) {
  return <Suspense fallback={<SurfaceLoading label="Theme code editor" />}><ThemeEditor {...props} /></Suspense>;
}

export function CreativeWorkspaceStage(props: ComponentProps<typeof Canvas>) {
  return <Suspense fallback={<CanvasLoading />}><Canvas {...props} /></Suspense>;
}
export function CanvasEntryStage(props: ComponentProps<typeof CanvasEntry>) {
  return <Suspense fallback={<CanvasLoading />}><CanvasEntry {...props} /></Suspense>;
}
