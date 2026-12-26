import {AgentSamMark} from './components/AgentSamMark';
import { lazy, Suspense, type ComponentProps, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  ArrowLeft, BarChart3, Bold, Check, ChevronDown, Circle, Code2, Copy, Download, FileText,
  FolderOpen, Grid3X3, Hand, Image, Layers, LayoutGrid, Library, MessageSquare,
  Maximize2, Minimize2, PanelRight, PanelRightClose, MoreHorizontal, MousePointer2, Palette, PenTool, Play, Plus, Presentation, List, Star,
  Redo2, Search, Share2, Shapes, SlidersHorizontal, Square, StickyNote, SwatchBook, Table2, Trash2, Type,
  Undo2, Upload, X, ZoomIn, ZoomOut, Ruler, Component, FileUp, Settings2, type LucideIcon
} from 'lucide-react';
import { DesignWorkspaceFrame } from '@inneranimalmedia/agentsam-workbench/design';
import { safeWidgetMediaUrl } from '@inneranimalmedia/agentsam-workbench/widgets';
import type { DesignWorkspaceSnapshot } from '@inneranimalmedia/agentsam-contracts';
import type { DesignCanvasAgentContext } from './creative-model';
import { CREATIVE_KIND_REGISTRY, getCreativeKind } from './creative-registry';
import { sanitizeInlineSvg } from './svg';
export type { DesignCanvasAgentContext } from './creative-model';
import { WorkflowWorkspace, createWorkflowFromTemplate, workflowTemplates } from './WorkflowWorkspace';
import type { SourceTemplateDraft, SourceTemplateRecord } from './SourceLibraryApp';
import sourceManifest from '../public/sources/manifest.json';
import { systemFromTokens } from './system-token-import';
// Reference library, brand drafts and portfolio catalog are whole-screen routes opened on demand.
const LazySourceLibraryApp = lazy(() => import('./SourceLibraryApp').then(module => ({ default: module.SourceLibraryApp })));
const LazyBrandCanvasApp = lazy(() => import('./BrandCanvasApp').then(module => ({ default: module.BrandCanvasApp })));
const LazyPortfolioCatalog = lazy(() => import('./components/PortfolioCatalog').then(module => ({ default: module.PortfolioCatalog })));
const SourceLibraryApp = (props: ComponentProps<typeof LazySourceLibraryApp>) => <Suspense fallback={null}><LazySourceLibraryApp {...props}/></Suspense>;
const BrandCanvasApp = (props: ComponentProps<typeof LazyBrandCanvasApp>) => <Suspense fallback={null}><LazyBrandCanvasApp {...props}/></Suspense>;
const PortfolioCatalog = (props: ComponentProps<typeof LazyPortfolioCatalog>) => <Suspense fallback={null}><LazyPortfolioCatalog {...props}/></Suspense>;
import {
  Artboard, AssetToken, CodeDocument, ColorToken, CreativeArtifact, CreativeObject, CreativeType, CreativeComment, ChartType,
  DesignDocument, DesignSystemDocument, PageDocument, TextDocument, SpreadsheetDocument, ScaleToken, ShadowToken, Slide, SlidesDocument,
  TypeToken, artifactHasImages, contrastRatio, duplicateArtifact, makeArtifact, makeId, makeSlidePreset, reorderSlides,
  normalizeArtifacts, readArtifacts, writeArtifacts, STORAGE_KEY, isPageDocument, isTextDocument, isSpreadsheetDocument, isCodeDocument, isCreativeDocumentProfile, reidentifyCreativeData
} from './creative-model';
import { ArtboardMenu, CreationMenu, DocumentActionsMenu, InsertMenu, PresentMenu, SlideInsertToolbar, SlideLayoutMenu, ViewMenu, ZoomControls, MenuPopover, MenuAction, MenuDivider, type ShapeKind } from './components/EditorMenus';
import { SelectionFormattingToolbar } from './components/SelectionFormattingToolbar';
import { useCanvasZoom } from './components/canvas-zoom';
import '@inneranimalmedia/agentsam-workbench/design/design-workspace.css';
import './design-canvas.css';
import './design-canvas-clean.css';
import { CREATIVE_WIDGET_COVERS } from '@inneranimalmedia/agentsam-workbench/creative-covers';
import { TemplateBrowserDialog, type TemplateBrowserItem, type TemplateCategory } from './components/TemplateBrowserDialog';
import { PageEditor, DocumentEditor, SpreadsheetEditor } from './components/StructuredEditors';
import { loadCreativeArtifacts, persistCreativeArtifact, archiveCreativeArtifact, type CreativeStorageRecord } from './creative-artifact-store';
import { mergeHydratedArtifacts } from './creative-artifact-hydration.mjs';

const slidesCover=CREATIVE_WIDGET_COVERS.slides,designCover=CREATIVE_WIDGET_COVERS.design,codeCover=CREATIVE_WIDGET_COVERS['design-in-code'],systemCover=CREATIVE_WIDGET_COVERS['design-system'],whiteboardCover=CREATIVE_WIDGET_COVERS.whiteboard;
type CreativeKindIcon = (typeof CREATIVE_KIND_REGISTRY)[number]["icon"];
const CREATIVE_KIND_ICONS: Record<CreativeKindIcon, LucideIcon> = {
  "file-text": FileText, table: Table2, presentation: Presentation, palette: Palette,
  component: Component, "sticky-note": StickyNote, code: Code2,
};

function Tooltip({ label, children }: { label: string; children: ReactNode }) {
  return <span className="dcx-help-wrap">{children}<span className="dcx-help-tip" role="tooltip">{label}</span></span>;
}

type AskContext = DesignCanvasAgentContext;
type EditorChromeProps = {
  leading?: ReactNode;
  documentActions?: ReactNode;
  assistant?: ReactNode;
  assistantOpen?: boolean;
  onAssistantOpenChange?: (open: boolean) => void;
  assistantDock?: 'left' | 'right';
  onAssistantDockChange?: (dock: 'left' | 'right') => void;
};
export type DesignCanvasAppProps = {
  onAskAgentSam?: (context: AskContext) => void;
  canvasTools?: ReactNode;
  onOpenWorkflowChat?: (title: string, comment: string, intent?: "create" | "preview" | "discuss") => void;
  /** Existing agentsam-workbench conversation surface. The host owns its thread and composer. */
  assistant?: ReactNode;
  assistantOpen?: boolean;
  onAssistantOpenChange?: (open: boolean) => void;
  assistantDock?: 'left' | 'right';
  onAssistantDockChange?: (dock: 'left' | 'right') => void;
  initialArtifacts?: CreativeArtifact[];
  initialWorkspace?: CreativeType;
  initialName?: string;
  initialTemplateId?: string;
  initialTemplateEditId?: string;
  initialActiveId?: string;
  initialReferenceBoardId?: string;
  initialRoute?: 'gallery' | 'references' | 'brands' | 'workflows' | 'automations' | 'templates';
  workflowPreview?:boolean;
  workflowPreviewEmpty?:boolean;
  onArtifactsChange?: (artifacts: CreativeArtifact[]) => void;
  onActiveArtifactChange?: (artifactId: string | null, artifact?: CreativeArtifact | null) => void;
  onOpenCode?: (context?: AskContext) => void;
  onMoveArtifact?: (artifact: CreativeArtifact) => void;
  onRefreshArtifact?: (artifact: CreativeArtifact) => void;
  onManagePermissions?: (artifact: CreativeArtifact) => void;
  onGiveFeedback?: (artifact: CreativeArtifact) => void;
  onToggleOutputs?: () => void;
  outputsOpen?: boolean;
  onSaveStatusChange?: (state: 'saving' | 'saved' | 'error') => void;
  onShareArtifact?: (artifact: CreativeArtifact) => void;
  onSaveToLibrary?: (artifact: CreativeArtifact) => void;
  embedded?: boolean;
};
type Section = 'overview' | 'colors' | 'typography' | 'spacing' | 'layout' | 'radii' | 'shadows' | 'components' | 'assets' | 'files';
type Tool = 'select' | 'hand' | 'text' | 'shape' | 'image' | 'media' | 'chart' | 'table' | 'pen' | 'comment' | 'note' | 'frame' | 'rect' | 'ellipse';
type AlignCommand = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
type TokenModal = 'color' | 'type' | 'scale' | 'layout' | 'shadow' | 'component' | null;
type StudioTemplate = TemplateBrowserItem;
const sourceTemplates: TemplateBrowserItem[] = sourceManifest.boards.map(board => ({
  id: 'source-reference:' + board.id,
  kind: 'source_reference',
  title: board.title,
  category: board.category,
  description: board.interactive ? 'Interactive source · preview, inspect and export HTML' : 'Source reference · preview and export',
  payloadUrl: null,
  specs: { sourceBoardId: board.id, width: board.width, height: board.height, family: board.family, filename: board.filename },
}));
const localWorkflowTemplates: TemplateBrowserItem[] = workflowTemplates.map((template, index) => ({
  id: 'local-workflow:' + template.id,
  kind: 'automation_template',
  title: template.title,
  description: template.description,
  category: template.category || 'Workflow drafts',
  payloadUrl: null,
  localWorkflowTemplateId: template.id,
  specs: { stage_count: template.steps.length },
  sortOrder: index,
}));
type StudioTemplatePayload = { type?: string; prompt?: string; data?: unknown; workflows?: Array<Record<string, unknown>>; collection?: Record<string, unknown>; [key: string]: unknown };
type TemplateEditSession = { template: StudioTemplate; payload: StudioTemplatePayload; payloadHash: string; artifactId: string; preserveArtifactOnExit?: boolean };
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));


function snapshotFor(artifact: CreativeArtifact, selection?: { id: string; kind: string }): DesignWorkspaceSnapshot {
  return {
    contract: 'agentsam.design-workspace.v1',
    resource: {
      id: artifact.id,
      kind: artifact.type === 'slides' ? 'slides' : artifact.type === 'whiteboard' ? 'whiteboard' : artifact.type === 'code' ? 'code' : 'design',
      appId: 'agentsam-design-canvas',
      title: artifact.name,
      href: typeof window === 'undefined' ? '/design-canvas' : window.location.href,
      accountId: ''
    },
    capabilities: ['create', 'open', 'select', 'inspect', 'modify', 'preview', 'save', 'undo', 'redo', 'export'],
    revision: artifact.updatedAt,
    savedRevision: artifact.updatedAt,
    dirty: false,
    selection: selection ? [{ id: selection.id, kind: selection.kind }] : [],
    status: 'ready'
  };
}
function formatDate(value: string) {
  try { return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(value)); }
  catch { return ''; }
}
function download(name: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1200);
}
function makeObject(type: Tool, x = 420, y = 230, shapeKind: ShapeKind = 'rect'): CreativeObject {
  const id = makeId('object');
  if (type === 'text') return { id, type: 'text', name: 'Text', x, y, w: 360, h: 100, text: 'Add your text', color: '#17191d', fontSize: 42, weight: 600 };
  if (type === 'image') return { id, type: 'image', name: 'Image', x, y, w: 320, h: 220, fill: '#e5e7eb', label: 'Add image', imageFit: 'cover' };
  if (type === 'media') return { id, type: 'media', name: 'Video', x, y, w: 420, h: 236, mediaType: 'video', label: 'Add video' };
  if (type === 'chart') return { id, type: 'chart', name: 'Bar chart', x, y, w: 360, h: 230, chartType: 'bar', chartData: [{ label: 'A', value: 48 }, { label: 'B', value: 78 }, { label: 'C', value: 62 }, { label: 'D', value: 92 }] };
  if (type === 'table') return { id, type: 'table', name: 'Table', x, y, w: 430, h: 220, tableData: [['Category', 'Value'], ['Item A', '24'], ['Item B', '38'], ['Item C', '52']] };
  return { id, type: 'shape', name: shapeKind === 'circle' ? 'Ellipse' : shapeKind === 'rect' ? 'Rectangle' : shapeKind[0].toUpperCase() + shapeKind.slice(1), x, y, w: 220, h: 150, fill: '#397ff2', shape: shapeKind, radius: 12 };
}
function objectStyle(object: CreativeObject, width: number, height: number): CSSProperties {
  return {
    left: (object.x / width * 100) + '%',
    top: (object.y / height * 100) + '%',
    width: (object.w / width * 100) + '%',
    height: (object.h / height * 100) + '%',
    '--object-font-size': object.fontSize || 28,
    '--object-font-scale': (100 / width) + 'cqw',
    '--object-radius': object.radius || 10,
    opacity: object.opacity ?? 1,
    boxShadow: object.shadow || undefined
  } as CSSProperties;
}
function ChartPreview({ object }: { object: CreativeObject }) {
  const data = object.chartData || [];
  const colors = ['#397ff2','#8a6cf0','#25a783','#e69a45','#d75c78'];
  const total = Math.max(1, data.reduce((sum, item) => sum + Math.max(0, item.value), 0));
  const max = Math.max(1, ...data.map((item) => item.value));
  if (object.chartType === 'treemap') return <div className="dcx-treemap">{data.map((item, i) => <div key={item.label} style={{ flex: Math.max(1, item.value), background: colors[i % colors.length] }}>{item.label}</div>)}</div>;
  if (object.chartType === 'funnel') return <div className="dcx-chart-funnel">{data.map((item, i) => <div key={item.label} style={{ width: Math.max(22, item.value / max * 100) + '%', background: colors[i % colors.length] }}><span>{item.label}</span><b>{item.value}</b></div>)}</div>;
  if (object.chartType === 'scatter') return <div className="dcx-chart-line-wrap"><svg viewBox="0 0 100 100" preserveAspectRatio="none"><path d="M5 92 H95 M5 53 H95 M5 14 H95 M5 14 V92" stroke="#e5e7eb" strokeWidth="1" fill="none"/>{data.map((item, i) => <circle key={item.label} cx={data.length <= 1 ? 50 : i / (data.length - 1) * 90 + 5} cy={92 - item.value / max * 78} r="3.2" fill={colors[i % colors.length]}/>)}</svg><div className="dcx-chart-labels">{data.map((item) => <span key={item.label}>{item.label}</span>)}</div></div>;
  if (object.chartType === 'area') {
    const points = data.map((item, i) => ((data.length <= 1 ? 50 : i / (data.length - 1) * 90 + 5) + ',' + (92 - item.value / max * 78))).join(' ');
    return <div className="dcx-chart-line-wrap"><svg viewBox="0 0 100 100" preserveAspectRatio="none"><path d="M5 92 H95 M5 53 H95 M5 14 H95" stroke="#e5e7eb" strokeWidth="1" fill="none"/><polygon points={'5,92 ' + points + ' 95,92'} fill="#397ff2" opacity=".2"/><polyline points={points} fill="none" stroke="#397ff2" strokeWidth="3" vectorEffect="non-scaling-stroke"/></svg><div className="dcx-chart-labels">{data.map((item) => <span key={item.label}>{item.label}</span>)}</div></div>;
  }
  if (object.chartType === 'waterfall') {
    let running = 0;
    const steps = data.map((item) => { const start = running; running += item.value; return { ...item, start, end: running }; });
    const range = Math.max(1, ...steps.map((item) => Math.max(item.start, item.end)));
    return <div className="dcx-chart-waterfall">{steps.map((item, i) => <div key={item.label}><i style={{ bottom: Math.min(item.start, item.end) / range * 86 + '%', height: Math.max(5, Math.abs(item.value) / range * 86) + '%', background: colors[i % colors.length] }}/><span>{item.label}</span></div>)}</div>;
  }
  if (object.chartType === 'pie') {
    let cursor = 0;
    const stops = data.map((item, i) => { const start = cursor; cursor += Math.max(0, item.value) / total * 100; return colors[i % colors.length] + ' ' + start + '% ' + cursor + '%'; }).join(',');
    return <div className="dcx-chart-pie-wrap"><div className="dcx-chart-pie" style={{ background: 'conic-gradient(' + stops + ')' }}/><div className="dcx-chart-legend">{data.map((item, i) => <span key={item.label}><i style={{ background: colors[i % colors.length] }}/>{item.label}</span>)}</div></div>;
  }
  if (object.chartType === 'line') {
    const points = data.map((item, i) => ((data.length <= 1 ? 50 : i / (data.length - 1) * 90 + 5) + ',' + (92 - item.value / max * 78))).join(' ');
    return <div className="dcx-chart-line-wrap"><svg viewBox="0 0 100 100" preserveAspectRatio="none"><path d="M5 92 H95 M5 53 H95 M5 14 H95" stroke="#e5e7eb" strokeWidth="1" fill="none"/><polyline points={points} fill="none" stroke="#397ff2" strokeWidth="3" vectorEffect="non-scaling-stroke"/>{data.map((item, i) => <circle key={item.label} cx={data.length <= 1 ? 50 : i / (data.length - 1) * 90 + 5} cy={92 - item.value / max * 78} r="2.5" fill="#397ff2"/> )}</svg><div className="dcx-chart-labels">{data.map((item) => <span key={item.label}>{item.label}</span>)}</div></div>;
  }
  return <div className="dcx-chart-preview"><div className="dcx-chart-grid">{[0,1,2,3].map((n) => <i key={n}/>)}</div><div className="dcx-chart-bars">{data.map((item, i) => <div key={item.label}><i style={{ height: Math.max(8, item.value / max * 86) + '%', background: colors[i % colors.length] }}/><span>{item.label}</span></div>)}</div></div>;
}
function InlineSvg({ markup, title }: { markup: string; title: string }) {
  const safeMarkup = useMemo(() => {
    try { return sanitizeInlineSvg(markup); }
    catch { return ''; }
  }, [markup]);
  return safeMarkup
    ? <div className="dcx-object-svg-content" role="img" aria-label={title} dangerouslySetInnerHTML={{ __html: safeMarkup }}/>
    : <div className="dcx-object-svg-invalid" role="img" aria-label={title + ' — invalid SVG'}>SVG source needs review</div>;
}

function EditableSurface({
  width, height, background, objects, selectedId, onSelect, onChange, onPlace, onDraw, className = '', snapToGrid = false, showBounds = false, showGuides = false, panEnabled = false
}: {
  width: number; height: number; background: string; objects: CreativeObject[]; selectedId: string;
  onSelect: (id: string) => void; onChange: (id: string, patch: Partial<CreativeObject>) => void;
  onPlace?: (x: number, y: number) => void; onDraw?: (points: { x: number; y: number }[]) => void; className?: string; snapToGrid?: boolean; showBounds?: boolean; showGuides?: boolean; panEnabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; startX: number; startY: number; x: number; y: number; w: number; h: number; resize: boolean; pan?: boolean; scrollX?: number; scrollY?: number } | null>(null);
  const drawing = useRef<{ points: { x: number; y: number }[] } | null>(null);
  const [drawPreview, setDrawPreview] = useState<{ x: number; y: number }[] | null>(null);
  const snap = (value: number) => snapToGrid ? Math.round(value / 8) * 8 : value;
  const beginPan = (event: ReactPointerEvent<HTMLElement>) => {
    const viewport = ref.current?.parentElement;
    event.preventDefault(); event.stopPropagation();
    drag.current = { id: '', startX: event.clientX, startY: event.clientY, x: 0, y: 0, w: 0, h: 0, resize: false, pan: true, scrollX: viewport?.scrollLeft || 0, scrollY: viewport?.scrollTop || 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const startDrag = (event: ReactPointerEvent<HTMLElement>, object: CreativeObject, resize = false) => {
    if (event.button !== 0) return;
    if (panEnabled) { beginPan(event); return; }
    event.preventDefault(); event.stopPropagation();
    onSelect(object.id);
    drag.current = { id: object.id, startX: event.clientX, startY: event.clientY, x: object.x, y: object.y, w: object.w, h: object.h, resize };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pointAt = (clientX: number, clientY: number) => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: snap(Math.round((clientX - rect.left) / rect.width * width)), y: snap(Math.round((clientY - rect.top) / rect.height * height)) };
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drawing.current) {
      const point = pointAt(event.clientX, event.clientY);
      const points = drawing.current.points;
      const last = points[points.length - 1];
      if (!last || Math.hypot(point.x - last.x, point.y - last.y) >= 2) { points.push(point); setDrawPreview([...points]); }
      return;
    }
    if (!drag.current || !ref.current) return;
    if (drag.current.pan) {
      const viewport = ref.current.parentElement;
      if (viewport) {
        viewport.scrollLeft = (drag.current.scrollX || 0) - (event.clientX - drag.current.startX);
        viewport.scrollTop = (drag.current.scrollY || 0) - (event.clientY - drag.current.startY);
      }
      return;
    }
    const rect = ref.current.getBoundingClientRect();
    const dx = (event.clientX - drag.current.startX) / rect.width * width;
    const dy = (event.clientY - drag.current.startY) / rect.height * height;
    if (drag.current.resize) onChange(drag.current.id, { w: Math.max(32, snap(drag.current.w + dx)), h: Math.max(24, snap(drag.current.h + dy)) });
    else onChange(drag.current.id, { x: Math.max(0, Math.min(width - 24, snap(drag.current.x + dx))), y: Math.max(0, Math.min(height - 24, snap(drag.current.y + dy))) });
  };
  const end = () => {
    if (drawing.current) { const points = drawing.current.points; drawing.current = null; setDrawPreview(null); if (points.length > 1) onDraw?.(points); return; }
    drag.current = null;
  };
  return <div ref={ref} className={'dcx-editable-surface ' + className + (showBounds ? ' has-object-bounds' : '') + (panEnabled ? ' is-pan-enabled' : '')} style={{ aspectRatio: width + ' / ' + height, background }} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onPointerDown={(event) => {
    if (event.target !== event.currentTarget) return;
    if (panEnabled) { beginPan(event); return; }
    if (onDraw) { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); const point = pointAt(event.clientX, event.clientY); drawing.current = { points: [point] }; setDrawPreview([point]); return; }
    onSelect('');
    if (onPlace) { const point = pointAt(event.clientX, event.clientY); onPlace(point.x, point.y); }
  }}>
    {showGuides ? <div className="dcx-safe-guides" aria-hidden="true"><span/><span/></div> : null}
    {drawPreview && drawPreview.length > 1 ? <svg className="dcx-draw-preview" viewBox={'0 0 ' + width + ' ' + height} preserveAspectRatio="none"><polyline points={drawPreview.map((point) => point.x + ',' + point.y).join(' ')} fill="none" stroke="#1f2937" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/></svg> : null}
    {objects.map((object) => {
      const style = objectStyle(object, width, height);
      const selected = object.id === selectedId;
      return <div key={object.id} className={'dcx-object dcx-object-' + object.type + (selected ? ' is-selected' : '') + (showBounds ? ' has-bounds' : '')} style={{ ...style, border: object.borderStyle && object.borderStyle !== 'none' ? (object.borderWidth || 1) + 'px ' + object.borderStyle + ' ' + (object.borderColor || '#7b8794') : undefined }} onPointerDown={(event) => startDrag(event, object)} onDoubleClick={() => onSelect(object.id)}>
        {object.type === 'text' ? <div className="dcx-object-text" style={{ color: object.color || '#17191d', fontWeight: object.weight || 500, fontStyle: object.italic ? 'italic' : 'normal', textDecoration: object.underline ? 'underline' : 'none', textAlign: object.align || 'left', fontFamily: object.fontFamily || 'Inter', fontSize: 'calc(var(--object-font-size) * var(--object-font-scale))', display: 'flex', flexDirection: 'column', justifyContent: object.verticalAlign === 'middle' ? 'center' : object.verticalAlign === 'bottom' ? 'flex-end' : 'flex-start' }}>{object.text}</div> : null}
        {object.type === 'shape' ? <><div className={'dcx-object-shape shape-' + (object.shape || 'rect')} style={{ background: object.fillType === 'gradient' ? 'linear-gradient(' + (object.gradientAngle ?? 135) + 'deg,' + (object.gradientFrom || '#397ff2') + ',' + (object.gradientTo || '#8a6cf0') + ')' : object.fillType === 'image' && object.fillImage ? 'url(' + object.fillImage + ') center / cover no-repeat' : object.fill || '#397ff2', borderColor: object.borderColor || 'transparent', borderWidth: object.borderWidth || 0, borderStyle: object.borderStyle || 'solid', borderRadius: object.shape === 'circle' ? '50%' : 'calc(var(--object-radius) * var(--object-font-scale))', clipPath: object.shape === 'triangle' ? 'polygon(50% 0, 0 100%, 100% 100%)' : object.shape === 'diamond' ? 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)' : object.shape === 'star' ? 'polygon(50% 0, 62% 35%, 100% 38%, 72% 62%, 82% 100%, 50% 78%, 18% 100%, 28% 62%, 0 38%, 38% 35%)' : object.shape === 'arrow' ? 'polygon(0 28%, 62% 28%, 62% 0, 100% 50%, 62% 100%, 62% 72%, 0 72%)' : object.shape === 'plus' ? 'polygon(38% 0, 62% 0, 62% 38%, 100% 38%, 100% 62%, 62% 62%, 62% 100%, 38% 100%, 38% 62%, 0 62%, 0 38%, 38% 38%)' : object.shape === 'chevron' ? 'polygon(0 0, 54% 0, 100% 50%, 54% 100%, 0 100%, 46% 50%)' : object.shape === 'callout' ? 'polygon(0 0, 100% 0, 100% 78%, 64% 78%, 50% 100%, 42% 78%, 0 78%)' : undefined }}/>{object.text ? <span className="dcx-object-shape-text" style={{ color: object.color || '#ffffff', fontSize: object.fontSize ? 'calc(var(--object-font-size) * var(--object-font-scale))' : undefined, fontFamily: object.fontFamily || undefined, fontWeight: object.weight || 600, fontStyle: object.italic ? 'italic' : 'normal', textAlign: object.align || 'center' }}>{object.text}</span> : null}</> : null}
        {object.type === 'svg' ? <InlineSvg markup={object.svgMarkup || ''} title={object.name}/> : null}
        {object.type === 'image' ? object.src ? <img src={object.src} alt={object.name} draggable={false} style={{ objectFit: object.imageFit || 'cover', objectPosition: object.imagePosition || 'center' }}/> : <div className="dcx-image-placeholder"><Image size={22}/><span>{object.label || 'Add image'}</span></div> : null}
        {object.type === 'media' ? object.src ? <video src={object.src} aria-label={object.name} controls playsInline preload="metadata"/> : <div className="dcx-image-placeholder"><Play size={22}/><span>{object.label || 'Add video'}</span></div> : null}
        {object.type === 'path' ? <svg className="dcx-object-path" viewBox={'0 0 ' + Math.max(1, object.w) + ' ' + Math.max(1, object.h)} preserveAspectRatio="none"><polyline points={(object.points || []).map((point) => point.x + ',' + point.y).join(' ')} fill="none" stroke={object.strokeColor || '#1f2937'} strokeWidth={object.strokeWidth || 3} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/></svg> : null}
        {object.type === 'chart' ? <ChartPreview object={object}/> : null}
        {object.type === 'table' ? <table className="dcx-object-table"><tbody>{(object.tableData || []).map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody></table> : null}
        {selected ? <button className="dcx-resize-handle" aria-label="Resize selected object" onPointerDown={(event) => startDrag(event, object, true)}><span/></button> : null}
      </div>;
    })}
  </div>;
}
function ToolBar({ active, onChange, includeChart = false, includeTable = false, includeMedia = false, includeDesignTools = false, includeWhiteboardTools = false }: { active: Tool; onChange: (tool: Tool) => void; includeChart?: boolean; includeTable?: boolean; includeMedia?: boolean; includeDesignTools?: boolean; includeWhiteboardTools?: boolean }) {
  const tools: { id: Tool; label: string; icon: ReactNode }[] = [
    { id: 'select', label: 'Select', icon: <MousePointer2 size={16}/> },
    { id: 'hand', label: 'Hand / pan', icon: <Hand size={16}/> },
    { id: 'text', label: 'Text', icon: <Type size={16}/> },
    { id: 'shape', label: 'Shape', icon: <Square size={16}/> },
    { id: 'image', label: 'Image', icon: <Image size={16}/> },
    ...(includeMedia ? [{ id: 'media' as Tool, label: 'Video', icon: <Play size={16}/> }] : []),
    ...(includeDesignTools ? [{ id: 'frame' as Tool, label: 'Frame', icon: <LayoutGrid size={16}/> }, { id: 'pen' as Tool, label: 'Pen', icon: <PenTool size={16}/> }, { id: 'comment' as Tool, label: 'Comment', icon: <MessageSquare size={16}/> }, { id: 'rect' as Tool, label: 'Rectangle', icon: <Square size={16}/> }, { id: 'ellipse' as Tool, label: 'Ellipse', icon: <Circle size={16}/> }] : []),
    ...(includeWhiteboardTools ? [{ id: 'frame' as Tool, label: 'Frame', icon: <LayoutGrid size={16}/> }, { id: 'note' as Tool, label: 'Sticky note', icon: <StickyNote size={16}/> }, { id: 'pen' as Tool, label: 'Pen', icon: <PenTool size={16}/> }, { id: 'comment' as Tool, label: 'Comment', icon: <MessageSquare size={16}/> }, { id: 'rect' as Tool, label: 'Rectangle', icon: <Square size={16}/> }, { id: 'ellipse' as Tool, label: 'Ellipse', icon: <Circle size={16}/> }] : []),
    ...(includeChart ? [{ id: 'chart' as Tool, label: 'Chart', icon: <BarChart3 size={16}/> }] : []),
    ...(includeTable ? [{ id: 'table' as Tool, label: 'Table', icon: <Table2 size={16}/> }] : [])
  ];
  return <div className="dcx-floating-toolbar" role="toolbar" aria-label="Editing tools">{tools.map((tool) => <button key={tool.id} className={active === tool.id ? 'active' : ''} title={tool.label} aria-label={tool.label} aria-pressed={active === tool.id} onClick={() => onChange(tool.id)}>{tool.icon}</button>)}</div>;
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="dcx-field"><span>{label}</span>{children}</label>;
}
function AlignmentControls({ onAlign }: { onAlign: (alignment: AlignCommand) => void }) {
  const items: { id: AlignCommand; label: string }[] = [
    { id: 'left', label: 'Align left' }, { id: 'center', label: 'Center horizontally' }, { id: 'right', label: 'Align right' },
    { id: 'top', label: 'Align top' }, { id: 'middle', label: 'Center vertically' }, { id: 'bottom', label: 'Align bottom' }
  ];
  return <div className="dcx-align-grid" role="group" aria-label="Align selected object">{items.map((item) => <button type="button" key={item.id} title={item.label} aria-label={item.label} onClick={() => onAlign(item.id)}><span className={'align-' + item.id}/></button>)}</div>;
}
function EmptyState({ title, description, action, icon }: { title: string; description?: string; action?: ReactNode; icon?: ReactNode }) {
  return <div className="dcx-empty-state">{icon ? <div className="dcx-empty-icon">{icon}</div> : null}<strong>{title}</strong>{description ? <p>{description}</p> : null}{action ? <div className="dcx-empty-actions">{action}</div> : null}</div>;
}
type SelectionToolbarAnchor = { left: number; top: number; side: 'top' | 'bottom'; avoidRect: { left: number; top: number; right: number; bottom: number } } | null;
function useSelectionToolbarAnchor(areaRef: { current: HTMLDivElement | null }, selectedId: string, revision: string): SelectionToolbarAnchor {
  const [anchor, setAnchor] = useState<SelectionToolbarAnchor>(null);
  useEffect(() => {
    const area = areaRef.current;
    if (!area || !selectedId) { setAnchor(null); return; }
    const update = () => {
      const target = area.querySelector<HTMLElement>('.dcx-object.is-selected');
      if (!target) { setAnchor(null); return; }
      const areaRect = area.getBoundingClientRect();
      const rect = target.getBoundingClientRect();
      const visibleTop = rect.top - areaRect.top;
      const visibleBottom = rect.bottom - areaRect.top;
      const toolbar = area.querySelector<HTMLElement>('.dcx-selection-formatting-toolbar');
      const toolbarHeight = toolbar?.offsetHeight || 48;
      const placeAbove = visibleTop >= toolbarHeight + 8 || visibleBottom > area.clientHeight - toolbarHeight - 8;
      const toolbarHalf = Math.min((toolbar?.offsetWidth || 460) / 2, Math.max(0, area.clientWidth / 2 - 8));
      const minLeft = area.scrollLeft + toolbarHalf + 8;
      const maxLeft = area.scrollLeft + area.clientWidth - toolbarHalf - 8;
      const center = area.scrollLeft + rect.left - areaRect.left + rect.width / 2;
      const left = maxLeft < minLeft ? area.scrollLeft + area.clientWidth / 2 : Math.max(minLeft, Math.min(maxLeft, center));
      const top = area.scrollTop + Math.max(8, Math.min(area.clientHeight - toolbarHeight - 8, placeAbove ? visibleTop - toolbarHeight - 8 : visibleBottom + 8));
      const side = placeAbove ? 'top' : 'bottom';
      const avoidRect = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
      setAnchor(previous => previous?.left === left && previous?.top === top && previous?.side === side && previous.avoidRect?.left === avoidRect.left && previous.avoidRect?.top === avoidRect.top && previous.avoidRect?.right === avoidRect.right && previous.avoidRect?.bottom === avoidRect.bottom ? previous : { left, top, side, avoidRect });
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(area);
    let measured: HTMLElement | null = null;
    const observeToolbar = () => {
      const next = area.querySelector<HTMLElement>('.dcx-selection-formatting-toolbar');
      if (next === measured) return;
      if (measured) resize.unobserve(measured);
      measured = next;
      if (next) resize.observe(next);
      update();
    };
    const mutations = new MutationObserver(observeToolbar);
    mutations.observe(area, { childList: true, subtree: true });
    observeToolbar();
    area.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => { resize.disconnect(); mutations.disconnect(); area.removeEventListener('scroll', update); window.removeEventListener('resize', update); };
  }, [areaRef, selectedId, revision]);
  return anchor;
}

function SlideInspector({ slide, selected, commentsOpen, onSlide, onObject, onAddComment, onToggleComments, onUploadImage, onUploadSvg, onUploadBackground, onGenerateBackground, onAsk, onAskComment, onAlign }: {
  slide: Slide; selected?: CreativeObject; commentsOpen: boolean;
  onSlide: (patch: Partial<Slide>) => void; onObject: (patch: Partial<CreativeObject>) => void;
  onAddComment: (text: string) => void; onToggleComments: () => void; onUploadImage: () => void; onUploadSvg: () => void; onUploadBackground: () => void;
  onGenerateBackground?: () => void; onAsk?: () => void; onAskComment?: (text: string) => void; onAlign: (alignment: AlignCommand) => void;
}) {
  const [comment, setComment] = useState('');
  const [commentQuery, setCommentQuery] = useState('');
  const commentInputRef = useRef<HTMLTextAreaElement>(null);
  const [sendToAgent, setSendToAgent] = useState(false);
  const [svgDraft, setSvgDraft] = useState(selected?.type === 'svg' ? selected.svgMarkup || '' : '');
  const [svgError, setSvgError] = useState('');
  useEffect(() => {
    setSvgDraft(selected?.type === 'svg' ? selected.svgMarkup || '' : '');
    setSvgError('');
  }, [selected?.id, selected?.svgMarkup]);
  if (commentsOpen) {
    const visibleComments = slide.comments.filter((item) => !commentQuery || item.text.toLowerCase().includes(commentQuery.toLowerCase()));
    return <div className="dcx-inspector-content">
      <div className="dcx-inspector-heading dcx-comments-heading"><Tooltip label="Close comments"><button onClick={onToggleComments} aria-label="Close comments"><X size={17}/></button></Tooltip><strong>Comments ({slide.comments.length})</strong><Tooltip label="Add comment"><button className="dcx-comment-add" onClick={() => commentInputRef.current?.focus()} aria-label="Focus comment composer"><Plus size={18}/></button></Tooltip></div>
      <div className="dcx-comment-search"><Search size={14}/><input value={commentQuery} onChange={(event) => setCommentQuery(event.target.value)} placeholder="Search comments"/></div>
      {visibleComments.length ? <div className="dcx-comment-list">{visibleComments.map((item) => <div className="dcx-comment" key={item.id}><p>{item.text}</p><small>{item.targetId ? 'Attached to selected object' : 'Slide comment'} · {formatDate(item.createdAt)}</small></div>)}</div> : <EmptyState title={slide.comments.length ? 'No matching comments' : 'No comments yet'} description={slide.comments.length ? 'Try another search.' : 'Add a comment to start a conversation on this slide.'} icon={<MessageSquare size={18}/>} />}
      <form className="dcx-comment-entry" onSubmit={(event) => {
        event.preventDefault();
        const value = comment.trim();
        if (!value) return;
        onAddComment(value);
        if (sendToAgent) onAskComment?.(value);
        setComment('');
        setSendToAgent(false);
      }}>
        <div className="dcx-comment-target">{slide.name}{selected ? ' › ' + (selected.name || selected.type) : ''}</div>
        <div className="dcx-comment-composer">
          <textarea ref={commentInputRef} aria-label="Add a comment" value={comment} onChange={(event) => setComment(event.target.value)} placeholder="Add a comment" rows={2}/>
          <div className="dcx-comment-actions">
            {onAskComment ? <label className="dcx-comment-agent-toggle"><input type="checkbox" role="switch" checked={sendToAgent} onChange={(event) => setSendToAgent(event.target.checked)}/> Send to AgentSam</label> : null}
            <Tooltip label="Send comment"><button className="dcx-comment-submit" type="submit" aria-label="Add comment" disabled={!comment.trim()}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5m-6 6 6-6 6 6"/></svg></button></Tooltip>
          </div>
        </div>
      </form>
    </div>;
  }
  const tableRows = selected?.tableData || [];
  const updateTableCell = (rowIndex: number, columnIndex: number, value: string) => onObject({ tableData: tableRows.map((row, i) => i === rowIndex ? row.map((cell, j) => j === columnIndex ? value : cell) : row) });
  const removeTableRow = (rowIndex: number) => onObject({ tableData: tableRows.filter((_, i) => i !== rowIndex) });
  const addTableRow = () => { const columns = Math.max(1, ...tableRows.map((row) => row.length)); onObject({ tableData: [...tableRows, Array.from({ length: columns }, () => '')] }); };
  const addTableColumn = () => onObject({ tableData: tableRows.map((row) => [...row, '']) });
  const opacity = Math.round((selected?.opacity ?? 1) * 100);
  return <div className="dcx-inspector-content">
    <div className="dcx-inspector-heading"><strong>{selected ? selected.type === 'text' ? 'Text' : selected.type === 'shape' ? 'Shape' : selected.type === 'svg' ? 'SVG / Illustration' : selected.type === 'chart' ? 'Chart' : selected.type === 'table' ? 'Table' : 'Image' : 'Slide'}</strong><button onClick={onToggleComments} aria-label="Show comments"><MessageSquare size={15}/></button></div>
    {selected ? <>
      <Field label="Name"><input value={selected.name} onChange={(event) => onObject({ name: event.target.value })}/></Field>
      <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Size & position</div>
        <div className="dcx-field-grid"><Field label="X"><input type="number" value={Math.round(selected.x)} onChange={(event) => onObject({ x: Number(event.target.value) })}/></Field><Field label="Y"><input type="number" value={Math.round(selected.y)} onChange={(event) => onObject({ y: Number(event.target.value) })}/></Field></div>
        <div className="dcx-field-grid"><Field label="Width"><input type="number" min="24" value={Math.round(selected.w)} onChange={(event) => onObject({ w: Math.max(24, Number(event.target.value)) })}/></Field><Field label="Height"><input type="number" min="24" value={Math.round(selected.h)} onChange={(event) => onObject({ h: Math.max(24, Number(event.target.value)) })}/></Field></div>
      </section>
      {selected.type === 'text' ? <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Typography</div>
        <Field label="Text"><textarea rows={4} value={selected.text || ''} onChange={(event) => onObject({ text: event.target.value })}/></Field>
        <div className="dcx-field-grid"><Field label="Font size"><input type="number" min="8" max="240" value={selected.fontSize || 28} onChange={(event) => onObject({ fontSize: Number(event.target.value) })}/></Field><Field label="Weight"><select value={selected.weight || 500} onChange={(event) => onObject({ weight: Number(event.target.value) })}><option value="400">Regular</option><option value="500">Medium</option><option value="600">Semibold</option><option value="700">Bold</option></select></Field></div>
        <Field label="Typeface"><select value={selected.fontFamily || 'Inter'} onChange={(event) => onObject({ fontFamily: event.target.value })}><option>Inter</option><option>Arial</option><option>Helvetica Neue</option><option>Georgia</option><option>Times New Roman</option></select></Field>
        <div className="dcx-field-grid"><Field label="Text color"><input type="color" value={selected.color || '#17191d'} onChange={(event) => onObject({ color: event.target.value })}/></Field><Field label="Align"><select value={selected.align || 'left'} onChange={(event) => onObject({ align: event.target.value as CreativeObject['align'] })}><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></Field></div>
        <div className="dcx-field-grid"><Field label="Italic"><input type="checkbox" checked={!!selected.italic} onChange={(event) => onObject({ italic: event.target.checked })}/></Field><Field label="Underline"><input type="checkbox" checked={!!selected.underline} onChange={(event) => onObject({ underline: event.target.checked })}/></Field></div>
        <Field label="Vertical alignment"><select value={selected.verticalAlign || 'top'} onChange={(event) => onObject({ verticalAlign: event.target.value as CreativeObject['verticalAlign'] })}><option value="top">Top</option><option value="middle">Middle</option><option value="bottom">Bottom</option></select></Field>
        <Field label="Link URL"><input type="url" value={selected.link || ''} placeholder="https://…" onChange={(event) => onObject({ link: event.target.value || undefined })}/></Field>
      </section> : null}
      {selected.type === 'shape' ? <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Appearance</div>
        <Field label="Shape"><select value={selected.shape || 'rect'} onChange={(event) => onObject({ shape: event.target.value as CreativeObject['shape'] })}><option value="rect">Rectangle</option><option value="circle">Ellipse</option><option value="diamond">Diamond</option><option value="triangle">Triangle</option><option value="star">Star</option><option value="arrow">Arrow</option><option value="plus">Plus</option><option value="chevron">Chevron</option><option value="callout">Callout</option><option value="line">Line</option></select></Field>
        <Field label="Fill type"><select value={selected.fillType || 'solid'} onChange={(event) => onObject({ fillType: event.target.value as CreativeObject['fillType'] })}><option value="solid">Solid</option><option value="gradient">Gradient</option><option value="image">Image fill</option></select></Field>
        {selected.fillType === 'gradient' ? <><div className="dcx-field-grid"><Field label="Start color"><input type="color" value={selected.gradientFrom || selected.fill || '#397ff2'} onChange={(event) => onObject({ gradientFrom: event.target.value })}/></Field><Field label="End color"><input type="color" value={selected.gradientTo || '#8a6cf0'} onChange={(event) => onObject({ gradientTo: event.target.value })}/></Field></div><Field label="Gradient angle"><input type="number" min="0" max="360" value={selected.gradientAngle ?? 135} onChange={(event) => onObject({ gradientAngle: Number(event.target.value) })}/></Field></> : null}
        {selected.fillType !== 'gradient' ? <Field label="Fill"><input type="color" value={selected.fill || '#397ff2'} onChange={(event) => onObject({ fill: event.target.value, fillType: 'solid' })}/></Field> : null}
        <Field label="Image fill URL"><input type="url" value={selected.fillImage || ''} placeholder="https://…" onChange={(event) => onObject({ fillImage: event.target.value || undefined, fillType: 'image' })}/></Field><Field label="Shape text"><textarea rows={2} value={selected.text || ''} onChange={(event) => onObject({ text: event.target.value })} placeholder="Optional label"/></Field>
        <div className="dcx-field-grid"><Field label="Text color"><input type="color" value={selected.color || '#ffffff'} onChange={(event) => onObject({ color: event.target.value })}/></Field><Field label="Text size"><input type="number" min="8" max="96" value={selected.fontSize || 18} onChange={(event) => onObject({ fontSize: Number(event.target.value) })}/></Field></div><Field label="Text typeface"><select value={selected.fontFamily || 'Inter'} onChange={(event) => onObject({ fontFamily: event.target.value })}><option>Inter</option><option>Arial</option><option>Georgia</option><option>Times New Roman</option></select></Field>
        <div className="dcx-field-grid"><Field label="Corner radius"><input type="number" min="0" max="96" value={selected.radius || 0} onChange={(event) => onObject({ radius: Number(event.target.value) })}/></Field><Field label="Border"><input type="color" value={selected.borderColor || '#ffffff'} onChange={(event) => onObject({ borderColor: event.target.value, borderWidth: selected.borderWidth || 1, borderStyle: selected.borderStyle || 'solid' })}/></Field></div>
        <div className="dcx-field-grid"><Field label="Border width"><input type="number" min="0" max="24" value={selected.borderWidth || 0} onChange={(event) => onObject({ borderWidth: Number(event.target.value) })}/></Field><Field label="Border style"><select value={selected.borderStyle || 'none'} onChange={(event) => onObject({ borderStyle: event.target.value as CreativeObject['borderStyle'] })}><option value="none">None</option><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option></select></Field></div>
        <Field label="Shadow"><select value={selected.shadow || 'none'} onChange={(event) => onObject({ shadow: event.target.value === 'none' ? undefined : event.target.value })}><option value="none">None</option><option value="0 2px 8px rgba(0,0,0,.14)">Soft</option><option value="0 8px 22px rgba(0,0,0,.18)">Medium</option><option value="0 16px 40px rgba(0,0,0,.24)">Strong</option></select></Field>
      </section> : null}
      {selected.type === 'chart' ? <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Data</div><Field label="Chart type"><select value={selected.chartType || 'bar'} onChange={(event) => onObject({ chartType: event.target.value as CreativeObject['chartType'] })}><option value="bar">Bar</option><option value="line">Line</option><option value="pie">Pie</option><option value="area">Area</option><option value="scatter">Scatter</option><option value="histogram">Histogram</option><option value="waterfall">Waterfall</option><option value="funnel">Funnel</option><option value="treemap">Treemap</option></select></Field><div className="dcx-data-editor"><div className="dcx-data-editor-head"><span>Label</span><span>Value</span><span/></div>{(selected.chartData || []).map((item, index) => <div className="dcx-chart-data-row" key={index}><input value={item.label} aria-label="Data label" onChange={(event) => onObject({ chartData: (selected.chartData || []).map((value, i) => i === index ? { ...value, label: event.target.value } : value) })}/><input type="number" value={item.value} aria-label="Data value" onChange={(event) => onObject({ chartData: (selected.chartData || []).map((value, i) => i === index ? { ...value, value: Number(event.target.value) } : value) })}/><button aria-label="Remove data point" onClick={() => onObject({ chartData: (selected.chartData || []).filter((_, i) => i !== index) })}><X size={12}/></button></div>)}<button className="dcx-inline-action" onClick={() => onObject({ chartData: [...(selected.chartData || []), { label: 'New', value: 20 }] })}><Plus size={13}/> Add data point</button></div></section> : null}
      {selected.type === 'table' ? <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Table content</div><div className="dcx-data-editor">{tableRows.map((row, rowIndex) => <div className="dcx-table-edit-row" key={rowIndex}>{row.map((cell, columnIndex) => <input key={columnIndex} value={cell} aria-label={'Row ' + (rowIndex + 1) + ', column ' + (columnIndex + 1)} onChange={(event) => updateTableCell(rowIndex, columnIndex, event.target.value)}/>)}<button aria-label="Remove row" onClick={() => removeTableRow(rowIndex)}><X size={12}/></button></div>)}<div className="dcx-data-actions"><button className="dcx-inline-action" onClick={addTableRow}><Plus size={13}/> Add row</button><button className="dcx-inline-action" onClick={addTableColumn}><Plus size={13}/> Add column</button></div></div></section> : null}
      {selected.type === 'svg' ? <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Vector source</div>
        <Field label="Inline SVG markup"><textarea rows={12} spellCheck={false} value={svgDraft} onChange={(event) => { setSvgDraft(event.target.value); setSvgError(''); }} placeholder="Paste SVG markup or ask AgentSam to create an illustration…"/></Field>
        <p className="dcx-muted-copy">This stays editable vector source. Canvas transforms resize the artwork without flattening it.</p>
        {svgError ? <p className="dcx-svg-error" role="alert">{svgError}</p> : null}
        <div className="dcx-field-grid"><button className="dcx-secondary-button" onClick={() => { try { onObject({ svgMarkup: sanitizeInlineSvg(svgDraft) }); setSvgError(''); } catch (error) { setSvgError(error instanceof Error ? error.message : 'SVG source is invalid.'); } }}>Apply source</button><button className="dcx-secondary-button" onClick={onUploadSvg}><Upload size={14}/> Replace file</button></div>
        {onAsk ? <button className="dcx-inline-action" onClick={onAsk}><AgentSamMark size={13}/> Ask AgentSam to refine this SVG</button> : null}
      </section> : null}
      {selected.type === 'image' ? <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Image</div><button className="dcx-secondary-button" onClick={onUploadImage}><Upload size={14}/> Replace image</button><Field label="Crop / fit"><select value={selected.imageFit || 'cover'} onChange={(event) => onObject({ imageFit: event.target.value as CreativeObject['imageFit'] })}><option value="cover">Fill frame</option><option value="contain">Fit image</option><option value="fill">Stretch</option></select></Field><Field label="Crop position"><select value={selected.imagePosition || 'center'} onChange={(event) => onObject({ imagePosition: event.target.value as CreativeObject['imagePosition'] })}><option value="center">Center</option><option value="top">Top</option><option value="bottom">Bottom</option><option value="left">Left</option><option value="right">Right</option></select></Field><Field label="Link URL"><input type="url" value={selected.link || ''} placeholder="https://…" onChange={(event) => onObject({ link: event.target.value || undefined })}/></Field><div className="dcx-field-grid"><Field label="Border color"><input type="color" value={selected.borderColor || '#ffffff'} onChange={(event) => onObject({ borderColor: event.target.value, borderWidth: selected.borderWidth || 1, borderStyle: 'solid' })}/></Field><Field label="Border width"><input type="number" min="0" max="24" value={selected.borderWidth || 0} onChange={(event) => onObject({ borderWidth: Number(event.target.value), borderStyle: Number(event.target.value) ? 'solid' : 'none' })}/></Field></div><AlignmentControls onAlign={onAlign}/></section> : null}
      <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Appearance</div><Field label="Opacity"><input type="range" min="0" max="100" value={opacity} onChange={(event) => onObject({ opacity: Number(event.target.value) / 100 })}/></Field></section>
      <div className="dcx-inspector-actions"><button className="dcx-danger-button" onClick={() => onObject({ name: '__delete__' })}><Trash2 size={14}/> Delete object</button></div>
    </> : <>
      <Field label="Slide name"><input value={slide.name} onChange={(event) => onSlide({ name: event.target.value })}/></Field>
      <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Background</div><Field label="Color"><input type="color" value={slide.background} onChange={(event) => onSlide({ background: event.target.value })}/></Field>
        <button className="dcx-secondary-button" onClick={onUploadBackground}><Image size={14}/> {slide.backgroundImage ? 'Replace background image' : 'Add background image'}</button>
        {onGenerateBackground ? <button className="dcx-inline-action" onClick={onGenerateBackground}><Palette size={13}/> Generate with AgentSam</button> : null}
        {slide.backgroundImage ? <button className="dcx-inline-action" onClick={() => onSlide({ backgroundImage: undefined })}>Remove background image</button> : null}
      </section>
      <Field label="Speaker notes"><textarea rows={4} value={slide.notes} onChange={(event) => onSlide({ notes: event.target.value })} placeholder="Notes for this slide"/></Field>
      <p className="dcx-muted-copy">Select an object on the slide to edit its properties.</p>
    </>}
  </div>;
}

function SourcePanel({ title, value, filename }: { title: string; value: string; filename: string }) {
  const copy = () => { if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(value); };
  return <div className="dcx-source-panel"><div className="dcx-source-panel-heading"><div><strong>{title}</strong><small>{filename} · Read-only document source</small></div><div><button className="dcx-inline-action" onClick={copy}><Copy size={13}/> Copy</button><button className="dcx-inline-action" onClick={() => download(filename, JSON.parse(value))}><Download size={13}/> Export</button></div></div><textarea readOnly spellCheck={false} value={value} aria-label={title}/></div>;
}

function SlideEditor({ artifact, onChange, onAsk, leading, documentActions, assistant, assistantOpen, onAssistantOpenChange, assistantDock, onAssistantDockChange }: { artifact: CreativeArtifact; onChange: (data: SlidesDocument) => void; onAsk?: (context: AskContext) => void } & EditorChromeProps) {
  const doc = artifact.data as SlidesDocument;
  const [slideId, setSlideId] = useState(doc.slides[0]?.id || '');
  const [selectedId, setSelectedId] = useState('');
  const [tool, setTool] = useState<Tool>('select');
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [quickComment,setQuickComment]=useState(false);
  const [commentDraft,setCommentDraft]=useState("");
  const [sendCommentToAgent,setSendCommentToAgent]=useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [overview, setOverview] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches);
  const [present, setPresent] = useState(false);
  const [presentIndex, setPresentIndex] = useState(0);
  const [presentNotes, setPresentNotes] = useState(false);
  const [explorerTab, setExplorerTab] = useState<'slides' | 'layers'>('slides');
  const [draggedSlideId, setDraggedSlideId] = useState('');
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [snapToGrid, setSnapToGrid] = useState(false);
  const [showGuides, setShowGuides] = useState(false);
  const [showBounds, setShowBounds] = useState(false);
  const [history, setHistory] = useState<SlidesDocument[]>([doc]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const imageInput = useRef<HTMLInputElement>(null);
  const svgInput = useRef<HTMLInputElement>(null);
  const [svgImportError, setSvgImportError] = useState('');
  const backgroundInput = useRef<HTMLInputElement>(null);
  const videoInput = useRef<HTMLInputElement>(null);
  const slide = doc.slides.find((item) => item.id === slideId) || doc.slides[0];
  const selected = slide?.objects.find((item) => item.id === selectedId);
  const viewport = useCanvasZoom(1200, 675, !!slide, tool === 'hand');
  const { areaRef: canvasAreaRef, zoom, change: setZoom, fit: fitCanvas } = viewport;
  const selectionAnchor = useSelectionToolbarAnchor(canvasAreaRef, selected?.id || '', [zoom, selected?.x, selected?.y, selected?.w, selected?.h].join(':'));
  const documentColors = Array.from(new Set((slide?.objects || []).flatMap((item) => [item.color, item.fill, item.borderColor].filter((value): value is string => !!value))));
  const presentSlide = doc.slides[presentIndex] || doc.slides[0];
  useEffect(() => { if (!doc.slides.some((item) => item.id === slideId)) setSlideId(doc.slides[0]?.id || ''); }, [doc.slides, slideId]);
  useEffect(() => {
    const openComments = () => { setCommentsOpen(true); setInspectorOpen(true); };
    window.addEventListener('agentsam:design-open-comments', openComments);
    return () => window.removeEventListener('agentsam:design-open-comments', openComments);
  }, []);
  useEffect(() => {
    if (!present) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPresent(false);
      if (event.key === 'ArrowRight') setPresentIndex((index) => Math.min(doc.slides.length - 1, index + 1));
      if (event.key === 'ArrowLeft') setPresentIndex((index) => Math.max(0, index - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [present, doc.slides.length]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT','TEXTAREA','SELECT'].includes(target.tagName))) return;
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return;
      event.preventDefault();
      if (event.shiftKey && historyIndex < history.length - 1) {
        const nextIndex = historyIndex + 1; setHistoryIndex(nextIndex); onChange(history[nextIndex]);
      } else if (!event.shiftKey && historyIndex > 0) {
        const nextIndex = historyIndex - 1; setHistoryIndex(nextIndex); onChange(history[nextIndex]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [history, historyIndex, onChange]);
  const updateDoc = (next: SlidesDocument) => {
    const nextHistory = [...history.slice(0, historyIndex + 1), next];
    setHistory(nextHistory); setHistoryIndex(nextHistory.length - 1); onChange(next);
  };
  const undo = () => { if (historyIndex > 0) { const nextIndex = historyIndex - 1; setHistoryIndex(nextIndex); onChange(history[nextIndex]); } };
  const redo = () => { if (historyIndex < history.length - 1) { const nextIndex = historyIndex + 1; setHistoryIndex(nextIndex); onChange(history[nextIndex]); } };
  const updateSlide = (patch: Partial<Slide>) => updateDoc({ ...doc, slides: doc.slides.map((item) => item.id === slide.id ? { ...item, ...patch } : item) });
  const updateObject = (id: string, patch: Partial<CreativeObject>) => {
    updateSlide({ objects: patch.name === '__delete__' ? slide.objects.filter((item) => item.id !== id) : slide.objects.map((item) => item.id === id ? { ...item, ...patch } : item) });
    if (patch.name === '__delete__') setSelectedId('');
  };
  const addObjectAt = (type: Tool, x = 400, y = 240, shapeKind?: ShapeKind) => {
    if (!slide || type === 'select' || type === 'hand') return;
    const object = makeObject(type, type === 'text' ? Math.max(24, x) : x, type === 'text' ? Math.max(24, y) : y, shapeKind);
    updateSlide({ objects: [...slide.objects, object] });
    setSelectedId(object.id); setTool('select');
    if (type === 'media') uploadVideo();
  };
  const addObject = (type: Tool) => addObjectAt(type, type === 'text' ? 92 : 400, type === 'text' ? 90 : 240);
  const addShape = (kind: ShapeKind) => addObjectAt('shape', 400, 240, kind);
  const addChart = (chartType: ChartType) => {
    const object = makeObject('chart', 400, 240);
    object.chartType = chartType;
    object.name = chartType[0].toUpperCase() + chartType.slice(1) + ' chart';
    updateSlide({ objects: [...slide.objects, object] }); setSelectedId(object.id);
  };
  const uploadImage = () => imageInput.current?.click();
  const uploadSvg = () => svgInput.current?.click();
  const uploadVideo = () => videoInput.current?.click();
  const uploadBackground = () => backgroundInput.current?.click();
  const acceptBackground = (file?: File) => {
    if (!file || !slide || file.size > 3_000_000) return;
    const reader = new FileReader();
    reader.onload = () => { if (typeof reader.result === 'string') updateSlide({ backgroundImage: reader.result }); };
    reader.readAsDataURL(file);
  };
  const acceptImage = (file?: File) => {
    if (!file || !slide || file.size > 3_000_000) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      if (selected?.type === 'image') updateObject(selected.id, { src: reader.result, name: file.name, label: file.name });
      else {
        const object = { ...makeObject('image', 400, 220), src: reader.result, name: file.name, label: file.name };
        updateSlide({ objects: [...slide.objects, object] }); setSelectedId(object.id);
      }
    };
    reader.readAsDataURL(file);
  };
  const createSvg = () => {
    if (!slide) return;
    const object: CreativeObject = {
      id: makeId('object'),
      type: 'svg',
      name: 'New illustration',
      x: 420,
      y: 220,
      w: 320,
      h: 220,
      svgMarkup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 220"></svg>',
    };
    updateSlide({ objects: [...slide.objects, object] });
    setSelectedId(object.id);
    setInspectorOpen(true);
  };
  const acceptSvg = async (file?: File) => {
    if (!file || !slide || file.size > 256_000) return;
    try {
      const svgMarkup = sanitizeInlineSvg(await file.text());
      const name = file.name.replace(/\.svg$/i, '') || 'SVG illustration';
      if (selected?.type === 'svg') updateObject(selected.id, { svgMarkup, name });
      else {
        const object: CreativeObject = { id: makeId('object'), type: 'svg', name, x: 420, y: 220, w: 320, h: 220, svgMarkup };
        updateSlide({ objects: [...slide.objects, object] });
        setSelectedId(object.id);
      }
      setSvgImportError('');
      setInspectorOpen(true);
    } catch (error) {
      setSvgImportError(error instanceof Error ? error.message : 'SVG could not be imported.');
    }
  };
  const acceptVideo = (file?: File) => {
    if (!file || !slide || file.size > 3_000_000) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      if (selected?.type === 'media') updateObject(selected.id, { src: reader.result, name: file.name, label: file.name, mediaType: 'video' as const });
      else {
        const object = { ...makeObject('media', 400, 220), src: reader.result, name: file.name, label: file.name, mediaType: 'video' as const };
        updateSlide({ objects: [...slide.objects, object] }); setSelectedId(object.id);
      }
    };
    reader.readAsDataURL(file);
  };
  const addSlide = (kind: string) => {
    const next = makeSlidePreset(kind);
    next.name = kind === 'Blank' ? 'Slide ' + (doc.slides.length + 1) : kind;
    updateDoc({ slides: [...doc.slides, next] }); setSlideId(next.id); setSelectedId(''); setExplorerTab('slides');
  };
  const addComment = (value: string) => updateSlide({ comments: [...slide.comments, { id: makeId('comment'), text: value, targetId: selectedId || undefined, createdAt: new Date().toISOString() }] });
  const alignSelected = (alignment: AlignCommand) => {
    if (!selected || !slide) return;
    const patch = alignment === 'left' ? { x: 0 } : alignment === 'center' ? { x: Math.round((1200 - selected.w) / 2) } : alignment === 'right' ? { x: Math.max(0, 1200 - selected.w) } : alignment === 'top' ? { y: 0 } : alignment === 'middle' ? { y: Math.round((675 - selected.h) / 2) } : { y: Math.max(0, 675 - selected.h) };
    updateObject(selected.id, patch);
  };
  const duplicateLayer = (id: string) => {
    const original = slide.objects.find((item) => item.id === id);
    if (!original) return;
    const copy = { ...original, id: makeId('object'), name: original.name + ' copy', x: original.x + 24, y: original.y + 24 };
    updateSlide({ objects: [...slide.objects, copy] }); setSelectedId(copy.id);
  };
  const moveLayer = (id: string, direction: -1 | 1) => {
    const index = slide.objects.findIndex((item) => item.id === id);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= slide.objects.length) return;
    const objects = [...slide.objects];
    const [item] = objects.splice(index, 1);
    objects.splice(nextIndex, 0, item);
    updateSlide({ objects });
  };
  const startPresent = (withNotes: boolean) => {
    setPresentIndex(Math.max(0, doc.slides.findIndex((item) => item.id === slide.id)));
    setPresentNotes(withNotes); setPresent(true);
  };
  const explorer = <div className="dcx-explorer-content">
    <div className="dcx-panel-title"><strong>Structure</strong><span>{explorerTab === 'slides' ? doc.slides.length + ' slides' : slide.objects.length + ' layers'}</span></div>
    <div className="dcx-explorer-tabs" role="tablist" aria-label="Document structure"><button role="tab" aria-selected={explorerTab === 'slides'} className={explorerTab === 'slides' ? 'active' : ''} onClick={() => setExplorerTab('slides')}>Slides</button><button role="tab" aria-selected={explorerTab === 'layers'} className={explorerTab === 'layers' ? 'active' : ''} onClick={() => setExplorerTab('layers')}>Layers</button></div>
    {explorerTab === 'slides' ? <>
      <div className="dcx-slide-list" aria-label="Slides">{doc.slides.map((item, index) => <button
        key={item.id}
        draggable
        className={'dcx-slide-thumb' + (item.id === slide.id ? ' active' : '') + (draggedSlideId === item.id ? ' is-dragging' : '')}
        aria-label={'Slide ' + (index + 1) + ': ' + item.name + '. Drag to reorder'}
        onClick={() => { setSlideId(item.id); setSelectedId(''); setCommentsOpen(false); }}
        onDragStart={(event) => { setDraggedSlideId(item.id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', item.id); }}
        onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; }}
        onDrop={(event) => { event.preventDefault(); event.stopPropagation(); const sourceId = draggedSlideId || event.dataTransfer.getData('text/plain'); const slides = reorderSlides(doc.slides, sourceId, item.id); if (slides !== doc.slides) updateDoc({ ...doc, slides }); setDraggedSlideId(''); }}
        onDragEnd={() => setDraggedSlideId('')}
      ><span className="dcx-thumb-number">{index + 1}</span><span className="dcx-thumb-preview" aria-hidden="true"><EditableSurface width={1200} height={675} background={item.backgroundImage ? 'url("' + (safeWidgetMediaUrl(item.backgroundImage) || '') + '") center / cover no-repeat' : item.background} objects={item.objects} selectedId="" onSelect={() => undefined} onChange={() => undefined} className="dcx-slide-thumb-surface"/></span><span className="dcx-thumb-label">{item.name}</span></button>)}</div>
      <SlideLayoutMenu onAdd={addSlide} label="Add slide"/>
    </> : <>
      {slide.objects.length ? <div className="dcx-layer-list">{[...slide.objects].reverse().map((object) => <div className={'dcx-layer-row' + (object.id === selectedId ? ' active' : '')} key={object.id}><button className="dcx-layer-select" onClick={() => setSelectedId(object.id)}><span className="dcx-layer-kind">{object.type === 'text' ? <Type size={13}/> : object.type === 'image' ? <Image size={13}/> : object.type === 'svg' ? <Code2 size={13}/> : object.type === 'chart' ? <BarChart3 size={13}/> : object.type === 'table' ? <Table2 size={13}/> : <Square size={13}/>}</span><span>{object.name}</span></button><div className="dcx-layer-actions"><button title="Move up" aria-label={'Move ' + object.name + ' up'} onClick={() => moveLayer(object.id, 1)}>↑</button><button title="Move down" aria-label={'Move ' + object.name + ' down'} onClick={() => moveLayer(object.id, -1)}>↓</button><button title="Duplicate" aria-label={'Duplicate ' + object.name} onClick={() => duplicateLayer(object.id)}><Copy size={11}/></button><button title="Delete" aria-label={'Delete ' + object.name} onClick={() => updateObject(object.id, { name: '__delete__' })}><Trash2 size={11}/></button></div></div>)}</div> : <EmptyState title="No layers yet" description="Insert text, shapes, images, SVG illustrations, charts, or tables to build this slide."/>}
      <button className="dcx-add-slide" onClick={() => addObject('text')}><Plus size={15}/> Add text layer</button>
    </>}
  </div>;
  const inspector = inspectorOpen ? <div className="dcx-inspector-shell">
    <SlideInspector slide={slide} selected={selected} commentsOpen={commentsOpen} onSlide={updateSlide} onObject={(patch) => selected && updateObject(selected.id, patch)} onAddComment={addComment} onToggleComments={() => {
      if (commentsOpen) { setCommentsOpen(false); setInspectorOpen(false); }
      else { setCommentsOpen(true); setInspectorOpen(true); }
    }} onUploadImage={uploadImage} onUploadSvg={uploadSvg} onUploadBackground={uploadBackground} onGenerateBackground={onAsk ? () => onAsk({ artifactId: artifact.id, artifactType: 'slides', title: artifact.name, selection: { id: slide.id, kind: 'slide-background', label: 'Generate background image' } }) : undefined} onAsk={onAsk && selected ? () => onAsk({ artifactId: artifact.id, artifactType: 'slides', title: artifact.name, selection: { id: selected.id, kind: selected.type, label: selected.name, source: selected.type === 'svg' ? selected.svgMarkup?.slice(0, 12000) : undefined } }) : undefined} onAskComment={onAsk ? (comment) => onAsk({ artifactId: artifact.id, artifactType: 'slides', title: artifact.name, selection: selected ? { id: selected.id, kind: selected.type, label: selected.name } : { id: slide.id, kind: 'slide', label: slide.name }, comment }) : undefined} onAlign={alignSelected}/>
  </div> : undefined;
  const commands = <>
    <div className="dcx-command-group">
      {onAsk?<button className="dcx-command-button" onClick={()=>onAsk({artifactId:artifact.id,artifactType:"slides",title:artifact.name,selection:selected?{id:selected.id,kind:selected.type,label:selected.name}:undefined})}><AgentSamMark size={14}/> Ask for changes</button>:null}
      <SlideLayoutMenu onAdd={addSlide} label="New slide"/>
      <SlideInsertToolbar
          activeTool={tool === 'hand' ? 'hand' : 'select'}
          onToolChange={(value) => setTool(value)}
          onText={() => addObject('text')}
          onImage={uploadImage}
          onNewSvg={createSvg}
          onMedia={uploadVideo}
          onTable={() => addObject('table')}
          onShape={addShape}
          onChart={addChart}
          onComment={() => { setCommentsOpen(true); setInspectorOpen(true); }}
          onAsk={onAsk ? () => onAsk({ artifactId: artifact.id, artifactType: 'slides', title: artifact.name, selection: selected ? { id: selected.id, kind: selected.type, label: selected.name, source: selected.type === 'svg' ? selected.svgMarkup?.slice(0, 12000) : undefined } : undefined }) : undefined}
        />
      <ViewMenu grid={showGrid} snap={snapToGrid} guides={showGuides} bounds={showBounds} onToggleGrid={() => setShowGrid((value) => !value)} onToggleSnap={() => setSnapToGrid((value) => !value)} onToggleGuides={() => setShowGuides((value) => !value)} onToggleBounds={() => setShowBounds((value) => !value)}/>
      <button className={'dcx-command-button' + (notesOpen ? ' active' : '')} onClick={() => setNotesOpen(!notesOpen)}>Speaker notes</button>
      <button className={'dcx-command-icon' + (inspectorOpen ? ' active' : '')} title={inspectorOpen ? 'Hide properties' : 'Show properties'} aria-label={inspectorOpen ? 'Hide properties' : 'Show properties'} aria-pressed={inspectorOpen} onClick={() => setInspectorOpen((value) => !value)}><Settings2 size={15}/></button>
      <button className="dcx-command-icon" title="Undo" aria-label="Undo" disabled={historyIndex === 0} onClick={undo}><Undo2 size={15}/></button>
      <button className="dcx-command-icon" title="Redo" aria-label="Redo" disabled={historyIndex >= history.length - 1} onClick={redo}><Redo2 size={15}/></button>
    </div>
    <div className="dcx-command-group">
      <button className="dcx-command-icon" title="Comments" aria-label="Comments" onClick={()=>{setCommentsOpen(v=>!v);setInspectorOpen(true)}}><MessageSquare size={15}/></button>
      <MenuPopover label="Fit and zoom" trigger={<>Fit <ChevronDown size={12}/></>} triggerClassName="dcx-command-button">{close=><>{[25,50,100,200].map(value=><MenuAction key={value} label={value+'%'} onClick={()=>setZoom(value)} close={close}/>)}<MenuDivider/><MenuAction label="Fit" onClick={fitCanvas} close={close}/></>}</MenuPopover>
      <PresentMenu onPresent={() => startPresent(false)} onPresentWithNotes={() => startPresent(true)}/>
      <MenuPopover label="Presentation options" trigger={<MoreHorizontal size={16}/>} triggerClassName="dcx-command-icon">{close=><><MenuAction label="Grid view" onClick={()=>setOverview(true)} close={close}/><MenuAction label="Speaker notes" onClick={()=>setNotesOpen(v=>!v)} close={close}/><MenuAction label="Undo" onClick={undo} close={close}/><MenuAction label="Redo" onClick={redo} close={close}/></>}</MenuPopover>
      <button className="dcx-command-icon" title="Download editable presentation JSON" aria-label="Download presentation" onClick={() => download(artifact.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json', artifact)}><Download size={15}/></button>
    </div>
  </>;
  return <>
    {overview ? <section className="dcx-slide-overview" aria-label="Presentation overview">
      <header className="dcx-slide-overview-header">
        <div className="dcx-slide-overview-leading">{leading}</div>
        <div className="dcx-slide-overview-actions">
          <button className="dcx-command-button" onClick={() => setOverview(false)}><Type size={15}/> Edit</button>
          <PresentMenu onPresent={() => startPresent(false)} onPresentWithNotes={() => startPresent(true)}/>
        </div>
      </header>
      <div className="dcx-slide-overview-list">
        {doc.slides.map((item, index) => <div key={item.id} className={'dcx-slide-overview-card' + (item.id === slide?.id ? ' active' : '')}>
          <div inert className="dcx-slide-overview-preview"><EditableSurface width={1200} height={675} background={item.backgroundImage ? 'url("' + item.backgroundImage + '") center / cover no-repeat' : item.background} objects={item.objects} selectedId="" onSelect={() => {}} onChange={() => {}}/></div>
          <button className="dcx-slide-overview-select" aria-label={'Select slide ' + (index + 1) + ': ' + item.name} aria-pressed={item.id === slide?.id} onClick={() => { setSlideId(item.id); setSelectedId(''); }} />
        </div>)}
        {!doc.slides.length ? <EmptyState title="No slides yet" action={<button className="dcx-primary-button" onClick={() => { addSlide('Blank'); setOverview(false); }}>Add a slide</button>}/> : null}
      </div>
    </section> : <DesignWorkspaceFrame snapshot={snapshotFor(artifact, selected ? { id: selected.id, kind: selected.type } : { id: slide?.id || '', kind: 'slide' })} leading={leading} commands={commands} documentActions={documentActions} explorer={explorer} inspector={inspector} assistant={assistant} assistantOpen={assistantOpen} onAssistantOpenChange={onAssistantOpenChange} assistantDock={assistantDock} onAssistantDockChange={onAssistantDockChange} inspectorSheetOpen={inspectorOpen} onInspectorSheetDismiss={() => { setCommentsOpen(false); setInspectorOpen(false); }} stageLabel="Slides editor" className="dcx-shared-frame dcx-slides-frame">
      {slide ? <div className="dcx-editor-stage dcx-slides-stage">
        <div ref={canvasAreaRef} tabIndex={0} aria-label="Slide canvas; scroll to zoom, middle-drag to pan" className={'dcx-slide-canvas-area dcx-zoom-viewport' + (showGrid ? ' is-grid' : '') + (tool === 'hand' ? ' is-hand' : '')}>
          <div className="dcx-zoom-world" style={viewport.worldStyle}><div className="dcx-canvas-zoom-wrap" style={viewport.artboardStyle}>
            <EditableSurface width={1200} height={675} background={slide.backgroundImage ? 'url("' + slide.backgroundImage + '") center / cover no-repeat' : slide.background} objects={slide.objects} selectedId={selectedId} onSelect={id=>{setSelectedId(id);setQuickComment(false)}} onChange={updateObject} onPlace={tool === 'select' || tool === 'hand' ? undefined : (x, y) => addObjectAt(tool, x, y)} snapToGrid={snapToGrid} showBounds={showBounds} showGuides={showGuides} panEnabled={tool === 'hand'}/>
          </div></div>
          {selected && selectionAnchor && !quickComment ? <SelectionFormattingToolbar object={selected} anchor={selectionAnchor} colors={documentColors} onChange={(patch) => updateObject(selected.id, patch)} onMore={() => setInspectorOpen(true)} onComment={() => { setQuickComment(true); setCommentDraft(""); }} onAlign={alignSelected} onAsk={onAsk ? () => onAsk({ artifactId: artifact.id, artifactType: 'slides', title: artifact.name, selection: { id: selected.id, kind: selected.type, label: selected.name, source: selected.type === 'svg' ? selected.svgMarkup?.slice(0, 12000) : undefined } }) : undefined}/> : null}
          {quickComment&&selected&&selectionAnchor&&<form className="dcx-slide-comment-popover" style={{left:selectionAnchor.left,top:selectionAnchor.top}} onPointerDown={e=>e.stopPropagation()} onSubmit={e=>{e.preventDefault();const text=commentDraft.trim();if(!text)return;addComment(text);if(sendCommentToAgent&&onAsk)onAsk({artifactId:artifact.id,artifactType:'slides',title:artifact.name,selection:{id:selected.id,kind:selected.type,label:selected.name},comment:text});setQuickComment(false);setCommentDraft("");}}><textarea aria-label="Comment on selected slide object" autoFocus value={commentDraft} onChange={e=>setCommentDraft(e.target.value)} placeholder="Suggest an edit or leave a comment"/><div>{onAsk ? <label><input type="checkbox" checked={sendCommentToAgent} onChange={e=>setSendCommentToAgent(e.target.checked)}/> Send to AgentSam</label> : null}<button type="button" aria-label="Cancel comment" onClick={()=>setQuickComment(false)}><X size={14}/></button><button type="submit" disabled={!commentDraft.trim()} aria-label="Save comment"><span aria-hidden="true">↑</span></button></div></form>}
        </div>
        <nav className="dcx-mobile-filmstrip" aria-label="Slides">
          {doc.slides.map((item, index) => <button type="button" key={item.id} className={'dcx-mobile-filmstrip-item' + (item.id === slide.id ? ' active' : '')} aria-current={item.id === slide.id ? 'page' : undefined} aria-label={'Select slide ' + (index + 1) + ': ' + item.name} onClick={() => { setSlideId(item.id); setSelectedId(''); setCommentsOpen(false); }}>
            <span className="dcx-mobile-filmstrip-label">{index + 1} · {item.name}</span>
            <span className="dcx-mobile-filmstrip-preview"><ArtifactPreviewSurface width={1200} height={675} background={item.backgroundImage ? 'url("' + (safeWidgetMediaUrl(item.backgroundImage) || '') + '") center / cover no-repeat' : item.background} objects={item.objects || []}/></span>
          </button>)}
          <button type="button" className="dcx-mobile-filmstrip-add" aria-label="Add slide" onClick={() => addSlide('Blank')}><Plus size={18}/></button>
        </nav>
        {notesOpen ? <div className="dcx-speaker-notes"><textarea aria-label="Speaker notes" value={slide.notes} onChange={(event) => updateSlide({ notes: event.target.value })} placeholder="Add speaker notes for this slide"/></div> : null}
        <div className="dcx-stage-footer"><span>Slide {doc.slides.findIndex((item) => item.id === slide.id) + 1} of {doc.slides.length}</span><button onClick={() => setNotesOpen(!notesOpen)}>{notesOpen ? 'Hide speaker notes' : 'Speaker notes'}</button><span>16:9 · {zoom}%</span></div>
      </div> : <EmptyState title="No slides yet" action={<button className="dcx-primary-button" onClick={() => addSlide('Blank')}><Plus size={15}/> Add a slide</button>}/>}
    </DesignWorkspaceFrame>}
    <input ref={imageInput} hidden type="file" accept="image/*" onChange={(event) => { acceptImage(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    <input ref={svgInput} hidden type="file" accept=".svg,image/svg+xml" onChange={(event) => { void acceptSvg(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    {svgImportError ? <div className="dcx-svg-error" role="alert">{svgImportError}</div> : null}
    <input ref={backgroundInput} hidden type="file" accept="image/*" onChange={(event) => { acceptBackground(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    <input ref={videoInput} hidden type="file" accept="video/*" onChange={(event) => { acceptVideo(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    {present && presentSlide ? <div className="dcx-present-mode"><div className="dcx-present-topbar"><span>{artifact.name}</span><span>{presentIndex + 1} / {doc.slides.length}</span><button className="dcx-present-close" onClick={() => setPresent(false)}><X size={17}/> Exit</button></div><div className="dcx-present-slide"><EditableSurface width={1200} height={675} background={presentSlide.backgroundImage ? 'url("' + presentSlide.backgroundImage + '") center / cover no-repeat' : presentSlide.background} objects={presentSlide.objects} selectedId="" onSelect={() => {}} onChange={() => {}}/></div>{presentNotes && presentSlide.notes ? <div className="dcx-present-notes"><strong>Speaker notes</strong><p>{presentSlide.notes}</p></div> : null}<div className="dcx-present-controls"><button disabled={presentIndex === 0} onClick={() => setPresentIndex((index) => Math.max(0, index - 1))}>Previous</button><button disabled={presentIndex >= doc.slides.length - 1} onClick={() => setPresentIndex((index) => Math.min(doc.slides.length - 1, index + 1))}>Next</button></div></div> : null}
  </>;
}

function DesignCommentsPanel({ comments, selected, targetLabel, onAddComment, onResolve, onClose, onAskComment }: {
  comments: CreativeComment[]; selected?: CreativeObject; targetLabel: string; onAddComment: (text: string) => void; onResolve: (id: string) => void; onClose: () => void; onAskComment?: (text: string) => void;
}) {
  const [comment, setComment] = useState('');
  const [query, setQuery] = useState('');
  const [askAgent, setAskAgent] = useState(false);
  const commentInputRef = useRef<HTMLTextAreaElement>(null);
  const visible = comments.filter((item) => !query || item.text.toLowerCase().includes(query.toLowerCase()));
  return <div className="dcx-inspector-content">
    <div className="dcx-inspector-heading dcx-comments-heading"><button onClick={onClose} aria-label="Close comments"><X size={17}/></button><strong>Comments ({comments.length})</strong><button className="dcx-comment-add" onClick={() => commentInputRef.current?.focus()} aria-label="Focus comment composer"><Plus size={18}/></button></div>
    <div className="dcx-comment-search"><Search size={14}/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search comments"/></div>
    {visible.length ? <div className="dcx-comment-list">{visible.map((item) => <div className={'dcx-comment' + (item.resolved ? ' is-resolved' : '')} key={item.id}><p>{item.text}</p><small>{item.targetId ? 'Attached to selected object' : 'Canvas comment'} · {formatDate(item.createdAt)}</small><button className="dcx-inline-action" onClick={() => onResolve(item.id)}>{item.resolved ? 'Reopen' : 'Resolve'}</button></div>)}</div> : <EmptyState title={comments.length ? 'No matching comments' : 'No comments yet'} description={comments.length ? 'Try another search.' : 'Add a comment to start a conversation on this canvas.'} icon={<MessageSquare size={18}/>}/>}
    <form className="dcx-comment-entry" onSubmit={(event) => { event.preventDefault(); const text = comment.trim(); if (text) { onAddComment(text); if (askAgent) onAskComment?.(text); setComment(''); setAskAgent(false); } }}>
      <div className="dcx-comment-target">{targetLabel}{selected ? ' › ' + (selected.name || selected.type) : ''}</div>
      <div className="dcx-comment-composer">
        <textarea ref={commentInputRef} aria-label="Add a comment" value={comment} onChange={(event) => setComment(event.target.value)} placeholder="Add a comment" rows={2}/>
        <div className="dcx-comment-actions">
          {onAskComment ? <label className="dcx-comment-agent-toggle"><input type="checkbox" role="switch" checked={askAgent} onChange={(event) => setAskAgent(event.target.checked)}/> Send to AgentSam</label> : null}
          <button type="submit" className="dcx-comment-submit" aria-label="Add comment" disabled={!comment.trim()}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5m-6 6 6-6 6 6"/></svg></button>
        </div>
      </div>
    </form>
  </div>;
}

function NativeSelectionCode({value,split,onSplit,onApply}:{value:CreativeObject|Artboard;split:boolean;onSplit:()=>void;onApply:(patch:Partial<CreativeObject>|Partial<Artboard>)=>void}){
 const serial=JSON.stringify(value,null,2);
 const [draft,setDraft]=useState(serial);const [error,setError]=useState('');
 useEffect(()=>{setDraft(serial);setError('')},[serial]);
 const allowed='objects' in value?['name','width','height','background']:['name','x','y','w','h','text','color','fill','fontSize','fontFamily','weight','italic','underline','align','verticalAlign','radius','opacity','borderColor','borderWidth','borderStyle','shadow','strokeColor','strokeWidth','imageFit','imagePosition'];
 function apply(){try{const data=JSON.parse(draft);if(!data||Array.isArray(data)||typeof data!=='object')throw Error('Enter a JSON object.');
 const patch:Record<string,unknown>={};for(const key of allowed){if(!(key in data))continue;const val=data[key];if(['x','y','w','h','width','height','fontSize','weight','radius','opacity','borderWidth','strokeWidth'].includes(key)){if(typeof val!=='number'||!Number.isFinite(val)||(['w','h','width','height','fontSize'].includes(key)&&val<=0)||(key==='opacity'&&(val<0||val>1)))throw Error('Invalid '+key);}else if(['italic','underline'].includes(key)){if(typeof val!=='boolean')throw Error('Invalid '+key);}else if(typeof val!=='string')throw Error('Invalid '+key);patch[key]=val;}
 onApply(patch);setError('');}catch(e){setError(String(e));}}
 return <div className="dcx-native-code"><div className="dcx-code-toolbar"><strong>Selection source · JSON</strong><button className="dcx-command-button" onClick={onSplit}>{split?'Code only':'Split view'}</button></div><textarea aria-label="Edit selection JSON" spellCheck={false} value={draft} onChange={e=>setDraft(e.target.value)}/><div className="dcx-code-toolbar"><button className="dcx-command-button" disabled={draft===serial} onClick={apply}>Apply changes</button><button className="dcx-command-button" onClick={()=>setDraft(serial)}>Reset</button></div>{error&&<p role="alert">{error}</p>}</div>
}

function DesignInspector({ board, selected, onBoard, onObject, onDelete, onUploadImage, onAlign, onToggleComments, commentsCount = 0 }: {
  board: Artboard; selected?: CreativeObject; onBoard: (patch: Partial<Artboard>) => void; onObject: (patch: Partial<CreativeObject>) => void; onDelete: () => void; onUploadImage: () => void; onAlign: (alignment: AlignCommand) => void; onToggleComments: () => void; commentsCount?: number;
}) {
  const opacity = Math.round((selected?.opacity ?? 1) * 100);
  return <div className="dcx-inspector-content">
    <div className="dcx-inspector-heading"><strong>{selected ? selected.type === 'text' ? 'Text' : selected.type === 'shape' ? 'Shape' : selected.type === 'image' ? 'Image' : selected.type === 'chart' ? 'Chart' : selected.type === 'table' ? 'Table' : 'Video' : 'Artboard'}</strong><button onClick={onToggleComments} aria-label="Show comments"><MessageSquare size={15}/><span className="dcx-comment-count">{commentsCount}</span></button></div>
    {selected ? <>
      <Field label="Name"><input value={selected.name} onChange={(event) => onObject({ name: event.target.value })}/></Field>
      <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Size & position</div><div className="dcx-field-grid"><Field label="X"><input type="number" value={Math.round(selected.x)} onChange={(event) => onObject({ x: Number(event.target.value) })}/></Field><Field label="Y"><input type="number" value={Math.round(selected.y)} onChange={(event) => onObject({ y: Number(event.target.value) })}/></Field></div><div className="dcx-field-grid"><Field label="Width"><input type="number" min="24" value={Math.round(selected.w)} onChange={(event) => onObject({ w: Math.max(24, Number(event.target.value)) })}/></Field><Field label="Height"><input type="number" min="24" value={Math.round(selected.h)} onChange={(event) => onObject({ h: Math.max(24, Number(event.target.value)) })}/></Field></div><AlignmentControls onAlign={onAlign}/></section>
      {selected.type === 'text' ? <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Typography</div><Field label="Text"><textarea rows={4} value={selected.text || ''} onChange={(event) => onObject({ text: event.target.value })}/></Field><div className="dcx-field-grid"><Field label="Font size"><input type="number" min="8" max="240" value={selected.fontSize || 28} onChange={(event) => onObject({ fontSize: Number(event.target.value) })}/></Field><Field label="Weight"><select value={selected.weight || 500} onChange={(event) => onObject({ weight: Number(event.target.value) })}><option value="400">Regular</option><option value="500">Medium</option><option value="600">Semibold</option><option value="700">Bold</option></select></Field></div><Field label="Typeface"><select value={selected.fontFamily || 'Inter'} onChange={(event) => onObject({ fontFamily: event.target.value })}><option>Inter</option><option>Arial</option><option>Helvetica Neue</option><option>Georgia</option><option>Times New Roman</option></select></Field><div className="dcx-field-grid"><Field label="Text color"><input type="color" value={selected.color || '#17191d'} onChange={(event) => onObject({ color: event.target.value })}/></Field><Field label="Align"><select value={selected.align || 'left'} onChange={(event) => onObject({ align: event.target.value as CreativeObject['align'] })}><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></Field></div><div className="dcx-field-grid"><Field label="Italic"><input type="checkbox" checked={!!selected.italic} onChange={(event) => onObject({ italic: event.target.checked })}/></Field><Field label="Underline"><input type="checkbox" checked={!!selected.underline} onChange={(event) => onObject({ underline: event.target.checked })}/></Field></div><Field label="Vertical alignment"><select value={selected.verticalAlign || 'top'} onChange={(event) => onObject({ verticalAlign: event.target.value as CreativeObject['verticalAlign'] })}><option value="top">Top</option><option value="middle">Middle</option><option value="bottom">Bottom</option></select></Field><Field label="Link URL"><input type="url" value={selected.link || ''} placeholder="https://…" onChange={(event) => onObject({ link: event.target.value || undefined })}/></Field></section> : null}
      {selected.type === 'shape' ? <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Appearance</div><Field label="Shape"><select value={selected.shape || 'rect'} onChange={(event) => onObject({ shape: event.target.value as CreativeObject['shape'] })}><option value="rect">Rectangle</option><option value="circle">Ellipse</option><option value="diamond">Diamond</option><option value="triangle">Triangle</option><option value="star">Star</option><option value="arrow">Arrow</option><option value="plus">Plus</option><option value="chevron">Chevron</option><option value="callout">Callout</option><option value="line">Line</option></select></Field><Field label="Fill type"><select value={selected.fillType || 'solid'} onChange={(event) => onObject({ fillType: event.target.value as CreativeObject['fillType'] })}><option value="solid">Solid</option><option value="gradient">Gradient</option><option value="image">Image fill</option></select></Field>{selected.fillType === 'gradient' ? <><div className="dcx-field-grid"><Field label="Start color"><input type="color" value={selected.gradientFrom || selected.fill || '#397ff2'} onChange={(event) => onObject({ gradientFrom: event.target.value })}/></Field><Field label="End color"><input type="color" value={selected.gradientTo || '#8a6cf0'} onChange={(event) => onObject({ gradientTo: event.target.value })}/></Field></div><Field label="Gradient angle"><input type="number" min="0" max="360" value={selected.gradientAngle ?? 135} onChange={(event) => onObject({ gradientAngle: Number(event.target.value) })}/></Field></> : <Field label="Fill"><input type="color" value={selected.fill || '#397ff2'} onChange={(event) => onObject({ fill: event.target.value, fillType: 'solid' })}/></Field>}<Field label="Image fill URL"><input type="url" value={selected.fillImage || ''} placeholder="https://…" onChange={(event) => onObject({ fillImage: event.target.value || undefined, fillType: 'image' })}/></Field><Field label="Shape text"><textarea rows={2} value={selected.text || ''} onChange={(event) => onObject({ text: event.target.value })} placeholder="Optional label"/></Field><div className="dcx-field-grid"><Field label="Text color"><input type="color" value={selected.color || '#ffffff'} onChange={(event) => onObject({ color: event.target.value })}/></Field><Field label="Text size"><input type="number" min="8" max="96" value={selected.fontSize || 18} onChange={(event) => onObject({ fontSize: Number(event.target.value) })}/></Field></div><Field label="Text typeface"><select value={selected.fontFamily || 'Inter'} onChange={(event) => onObject({ fontFamily: event.target.value })}><option>Inter</option><option>Arial</option><option>Georgia</option><option>Times New Roman</option></select></Field><div className="dcx-field-grid"><Field label="Corner radius"><input type="number" min="0" max="96" value={selected.radius || 0} onChange={(event) => onObject({ radius: Number(event.target.value) })}/></Field><Field label="Border color"><input type="color" value={selected.borderColor || '#ffffff'} onChange={(event) => onObject({ borderColor: event.target.value, borderWidth: selected.borderWidth || 1, borderStyle: selected.borderStyle || 'solid' })}/></Field></div><div className="dcx-field-grid"><Field label="Border width"><input type="number" min="0" max="24" value={selected.borderWidth || 0} onChange={(event) => onObject({ borderWidth: Number(event.target.value) })}/></Field><Field label="Border style"><select value={selected.borderStyle || 'none'} onChange={(event) => onObject({ borderStyle: event.target.value as CreativeObject['borderStyle'] })}><option value="none">None</option><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option></select></Field></div><Field label="Shadow"><select value={selected.shadow || 'none'} onChange={(event) => onObject({ shadow: event.target.value === 'none' ? undefined : event.target.value })}><option value="none">None</option><option value="0 2px 8px rgba(0,0,0,.14)">Soft</option><option value="0 8px 22px rgba(0,0,0,.18)">Medium</option><option value="0 16px 40px rgba(0,0,0,.24)">Strong</option></select></Field></section> : null}
      {selected.type === 'image' ? <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Image</div><button className="dcx-secondary-button" onClick={onUploadImage}><Upload size={14}/> Replace image</button><Field label="Crop / fit"><select value={selected.imageFit || 'cover'} onChange={(event) => onObject({ imageFit: event.target.value as CreativeObject['imageFit'] })}><option value="cover">Fill frame</option><option value="contain">Fit image</option><option value="fill">Stretch</option></select></Field><Field label="Crop position"><select value={selected.imagePosition || 'center'} onChange={(event) => onObject({ imagePosition: event.target.value as CreativeObject['imagePosition'] })}><option value="center">Center</option><option value="top">Top</option><option value="bottom">Bottom</option><option value="left">Left</option><option value="right">Right</option></select></Field><Field label="Link URL"><input type="url" value={selected.link || ''} placeholder="https://…" onChange={(event) => onObject({ link: event.target.value || undefined })}/></Field><div className="dcx-field-grid"><Field label="Border color"><input type="color" value={selected.borderColor || '#ffffff'} onChange={(event) => onObject({ borderColor: event.target.value, borderWidth: selected.borderWidth || 1, borderStyle: 'solid' })}/></Field><Field label="Border width"><input type="number" min="0" max="24" value={selected.borderWidth || 0} onChange={(event) => onObject({ borderWidth: Number(event.target.value), borderStyle: Number(event.target.value) ? 'solid' : 'none' })}/></Field></div></section> : null}
      <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Appearance</div><Field label="Opacity"><input type="range" min="0" max="100" value={opacity} onChange={(event) => onObject({ opacity: Number(event.target.value) / 100 })}/></Field></section>
      <button className="dcx-danger-button" onClick={onDelete}><Trash2 size={14}/> Delete object</button>
    </> : <>
      <Field label="Name"><input value={board.name} onChange={(event) => onBoard({ name: event.target.value })}/></Field>
      <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Artboard size</div><div className="dcx-field-grid"><Field label="Width"><input type="number" min="160" value={board.width} onChange={(event) => onBoard({ width: Math.max(160, Number(event.target.value)) })}/></Field><Field label="Height"><input type="number" min="160" value={board.height} onChange={(event) => onBoard({ height: Math.max(160, Number(event.target.value)) })}/></Field></div><Field label="Background"><input type="color" value={board.background} onChange={(event) => onBoard({ background: event.target.value })}/></Field></section>
      <p className="dcx-muted-copy">Select an object on the artboard to edit its properties.</p>
    </>}
  </div>;
}
function DesignEditor({ artifact, onChange, onOpenReferences, onAsk, leading, documentActions, assistant, assistantOpen, onAssistantOpenChange, assistantDock, onAssistantDockChange }: { artifact: CreativeArtifact; onChange: (data: DesignDocument) => void; onOpenReferences: () => void; onAsk?: (context: AskContext) => void } & EditorChromeProps) {
  const doc = artifact.data as DesignDocument;
  const [boardId, setBoardId] = useState(doc.artboards[0]?.id || '');
  const [selectedId, setSelectedId] = useState('');
  const [tool, setTool] = useState<Tool>('select');
  const [inspectorView,setInspectorView]=useState<'properties'|'code'|'adjustments'>('properties');
  const [splitSource,setSplitSource]=useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentPosition, setCommentPosition] = useState<{ x: number; y: number } | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [snapToGrid, setSnapToGrid] = useState(false);
  const [showGuides, setShowGuides] = useState(false);
  const [showBounds, setShowBounds] = useState(false);
  const [history, setHistory] = useState<DesignDocument[]>([doc]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const imageInput = useRef<HTMLInputElement>(null);
  const board = doc.artboards.find((item) => item.id === boardId) || doc.artboards[0];
  const selected = board?.objects.find((item) => item.id === selectedId);
  const viewport = useCanvasZoom(board?.width || 1200, board?.height || 900, !!board, tool === 'hand');
  const { areaRef: canvasAreaRef, zoom, change: setZoom, fit: fitCanvas } = viewport;
  const selectionAnchor = useSelectionToolbarAnchor(canvasAreaRef, selected?.id || '', [zoom, selected?.x, selected?.y, selected?.w, selected?.h].join(':'));
  const documentColors = Array.from(new Set((board?.objects || []).flatMap((item) => [item.color, item.fill, item.borderColor].filter((value): value is string => !!value))));
  useEffect(() => { if (!doc.artboards.some((item) => item.id === boardId)) setBoardId(doc.artboards[0]?.id || ''); }, [doc.artboards, boardId]);
  useEffect(() => {
    const openComments = () => { setCommentsOpen(true); setInspectorOpen(true); };
    window.addEventListener('agentsam:design-open-comments', openComments);
    return () => window.removeEventListener('agentsam:design-open-comments', openComments);
  }, []);
  const updateDoc = (next: DesignDocument) => {
    const nextHistory = [...history.slice(0, historyIndex + 1), next];
    setHistory(nextHistory); setHistoryIndex(nextHistory.length - 1); onChange(next);
  };
  const undo = () => { if (historyIndex > 0) { const nextIndex = historyIndex - 1; setHistoryIndex(nextIndex); onChange(history[nextIndex]); } };
  const redo = () => { if (historyIndex < history.length - 1) { const nextIndex = historyIndex + 1; setHistoryIndex(nextIndex); onChange(history[nextIndex]); } };
  const updateBoard = (patch: Partial<Artboard>) => updateDoc({ ...doc, artboards: doc.artboards.map((item) => item.id === board.id ? { ...item, ...patch } : item) });
  const addComment = (value: string, x = commentPosition?.x, y = commentPosition?.y) => { updateBoard({ comments: [...(board.comments || []), { id: makeId('comment'), text: value, targetId: selectedId || undefined, createdAt: new Date().toISOString(), x, y }] }); setCommentPosition(null); };
  const openCommentsForSelection = () => { if (selected) setCommentPosition({ x: selected.x + selected.w / 2, y: selected.y + selected.h / 2 }); setCommentsOpen(true); setInspectorOpen(true); };
  const addNoteAt = (x: number, y: number) => { const object = makeObject('shape', x, y, 'rect'); Object.assign(object, { name: 'Sticky note', text: 'Add a note', fill: '#fff2b3', color: '#34302a', w: 240, h: 160, radius: 8, shadow: '0 4px 12px rgba(0,0,0,.12)' }); updateBoard({ objects: [...board.objects, object] }); setSelectedId(object.id); setTool('select'); };
  const addPath = (points: { x: number; y: number }[]) => { const xs = points.map((point) => point.x); const ys = points.map((point) => point.y); const minX = Math.min(...xs); const minY = Math.min(...ys); const maxX = Math.max(...xs); const maxY = Math.max(...ys); const object: CreativeObject = { id: makeId('object'), type: 'path', name: 'Pen stroke', x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY), points: points.map((point) => ({ x: point.x - minX, y: point.y - minY })), strokeColor: '#1f2937', strokeWidth: 3 }; updateBoard({ objects: [...board.objects, object] }); setSelectedId(object.id); setTool('select'); };
  const placeToolAt = (activeTool: Tool, x: number, y: number) => { if (activeTool === 'comment') { setCommentPosition({ x, y }); setCommentsOpen(true); setInspectorOpen(true); setTool('select'); return; } if (activeTool === 'note') { addNoteAt(x, y); return; } if (activeTool === 'rect') { addObjectAt('shape', x, y, 'rect'); return; } if (activeTool === 'ellipse') { addObjectAt('shape', x, y, 'circle'); return; } addObjectAt(activeTool, x, y); };
  const handleToolChange = (nextTool: Tool) => { if (nextTool === 'frame') { addBoard(); setTool('select'); return; } setTool(nextTool); };
  const updateObject = (id: string, patch: Partial<CreativeObject>) => {
    updateBoard({ objects: patch.name === '__delete__' ? board.objects.filter((item) => item.id !== id) : board.objects.map((item) => item.id === id ? { ...item, ...patch } : item) });
    if (patch.name === '__delete__') setSelectedId('');
  };
  const addBoard = (size: 'landscape' | 'square' | 'portrait' = 'landscape') => {
    const dimensions = size === 'square' ? [1080,1080] : size === 'portrait' ? [900,1200] : [1200,900];
    const next: Artboard = { id: makeId('artboard'), name: 'Artboard ' + (doc.artboards.length + 1), width: dimensions[0], height: dimensions[1], background: '#ffffff', objects: [] };
    updateDoc({ artboards: [...doc.artboards, next] }); setBoardId(next.id); setSelectedId('');
  };
  const addObjectAt = (type: Tool, x = 120, y = 130, shapeKind?: ShapeKind) => {
    if (!board || type === 'select' || type === 'hand') return;
    const object = makeObject(type, x, y, shapeKind);
    updateBoard({ objects: [...board.objects, object] }); setSelectedId(object.id); setTool('select');
    if (type === 'image') uploadImage();
  };
  const addObject = (type: Tool) => addObjectAt(type, type === 'text' ? 92 : 120, type === 'text' ? 90 : 130);
  const addShape = (kind: ShapeKind) => addObjectAt('shape', 120, 130, kind);
  const alignSelected = (alignment: AlignCommand) => {
    if (!selected || !board) return;
    const patch = alignment === 'left' ? { x: 0 } : alignment === 'center' ? { x: Math.round((board.width - selected.w) / 2) } : alignment === 'right' ? { x: Math.max(0, board.width - selected.w) } : alignment === 'top' ? { y: 0 } : alignment === 'middle' ? { y: Math.round((board.height - selected.h) / 2) } : { y: Math.max(0, board.height - selected.h) };
    updateObject(selected.id, patch);
  };
  const uploadImage = () => imageInput.current?.click();
  const acceptImage = (file?: File) => {
    if (!file || !board || file.size > 3_000_000) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      if (selected?.type === 'image') updateObject(selected.id, { src: reader.result, name: file.name, label: file.name });
      else {
        const object = { ...makeObject('image', 160, 150), src: reader.result, name: file.name, label: file.name };
        updateBoard({ objects: [...board.objects, object] }); setSelectedId(object.id);
      }
    };
    reader.readAsDataURL(file);
  };
  const duplicateLayer = (id: string) => {
    const original = board?.objects.find((item) => item.id === id);
    if (!original || !board) return;
    const copy = { ...original, id: makeId('object'), name: original.name + ' copy', x: original.x + 24, y: original.y + 24 };
    updateBoard({ objects: [...board.objects, copy] }); setSelectedId(copy.id);
  };
  const moveLayer = (id: string, direction: -1 | 1) => {
    if (!board) return;
    const index = board.objects.findIndex((item) => item.id === id);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= board.objects.length) return;
    const objects = [...board.objects]; const [item] = objects.splice(index, 1); objects.splice(nextIndex, 0, item);
    updateBoard({ objects });
  };
  const explorer = <div className="dcx-explorer-content">
    <div className="dcx-panel-title"><strong>Structure</strong><span>{board?.objects.length || 0} layers</span></div>
    <div className="dcx-artboard-list">{doc.artboards.map((item) => <button key={item.id} className={item.id === board?.id ? 'active' : ''} onClick={() => { setBoardId(item.id); setSelectedId(''); }}><Square size={14}/><span>{item.name}</span><small>{item.width} × {item.height}</small></button>)}</div>
    {board ? <><div className="dcx-panel-subheading">Layers</div>{board.objects.length ? <div className="dcx-layer-list">{[...board.objects].reverse().map((object) => <div className={'dcx-layer-row' + (object.id === selectedId ? ' active' : '')} key={object.id}><button className="dcx-layer-select" onClick={() => setSelectedId(object.id)}><Layers size={13}/><span>{object.name}</span></button><div className="dcx-layer-actions"><button title="Move up" aria-label={'Move ' + object.name + ' up'} onClick={() => moveLayer(object.id, 1)}>↑</button><button title="Move down" aria-label={'Move ' + object.name + ' down'} onClick={() => moveLayer(object.id, -1)}>↓</button><button title="Duplicate" aria-label={'Duplicate ' + object.name} onClick={() => duplicateLayer(object.id)}><Copy size={11}/></button><button title="Delete" aria-label={'Delete ' + object.name} onClick={() => updateObject(object.id, { name: '__delete__' })}><Trash2 size={11}/></button></div></div>)}</div> : <EmptyState title="No layers yet" description="Insert objects to build this artboard."/>}</> : null}
    <ArtboardMenu onAdd={addBoard}/>
  </div>;
  const inspector = board && inspectorOpen ? <div className="dcx-inspector-shell dcx-unified-inspector">
    <div className="dcx-inspector-tabs" role="tablist" aria-label="Inspector views">
      {(['properties','code','adjustments'] as const).map(view=><button key={view} role="tab" aria-selected={!commentsOpen&&inspectorView===view} className={!commentsOpen&&inspectorView===view?'active':''} onClick={()=>{setCommentsOpen(false);setInspectorView(view)}}>{view[0].toUpperCase()+view.slice(1)}</button>)}
      <button title="Comments" aria-label="Comments" className={commentsOpen?'active':''} onClick={()=>setCommentsOpen(true)}><MessageSquare size={14}/></button>
      <button title="Close inspector" aria-label="Close inspector" onClick={()=>setInspectorOpen(false)}><X size={14}/></button>
    </div>
    <div className="dcx-layer-tree" aria-label="Artboard layers">
      <button className={!selected?'active':''} onClick={()=>setSelectedId('')}><Layers size={14}/><span>{board.name}</span></button>
      {board.objects.map(object=><button key={object.id} className={object.id===selectedId?'active':''} onClick={()=>setSelectedId(object.id)}><span className="dcx-layer-indent"/>{object.type==='text'?<Type size={13}/>:<Shapes size={13}/>}<span>{object.name}</span></button>)}
    </div>
    {commentsOpen?<DesignCommentsPanel comments={board.comments || []} selected={selected} targetLabel={board.name} onAskComment={onAsk ? (text) => onAsk({ artifactId: artifact.id, artifactType: artifact.type, title: artifact.name, selection: { id: selected?.id || board.id, kind: selected?.type || 'artboard', label: selected?.name || board.name }, comment: text }) : undefined} onAddComment={(value) => addComment(value)} onResolve={(id) => updateBoard({ comments: (board.comments || []).map((item) => item.id === id ? { ...item, resolved: !item.resolved } : item) })} onClose={() => { setCommentsOpen(false); setInspectorOpen(false); }}/>:inspectorView==='adjustments'?<div className="dcx-inspector-content dcx-adjustments"><h3>Adjustments</h3><p>Fine-tune the selected design without editing its source. Properties are available now; ask AgentSam to expose additional controls for colors, typography, spacing or component behavior.</p>{onAsk&&<button className="dcx-command-button" onClick={()=>onAsk({artifactId:artifact.id,artifactType:artifact.type,title:artifact.name,selection:{id:selected?.id||board.id,kind:selected?.type||'artboard',label:selected?.name||board.name},comment:'Expose editable adjustment controls for this selection.'})}><AgentSamMark size={14}/> Ask AgentSam</button>}</div>:<>
      {(inspectorView==='properties'||splitSource)&&<DesignInspector board={board} selected={selected} onBoard={updateBoard} onObject={(patch) => selected && updateObject(selected.id, patch)} onDelete={() => selected && updateObject(selected.id, { name: '__delete__' })} onUploadImage={uploadImage} onAlign={alignSelected} onToggleComments={() => { setCommentsOpen(true); setInspectorOpen(true); }} commentsCount={(board.comments || []).length}/>}
      {inspectorView==='code'&&<NativeSelectionCode key={selected?.id||board.id} value={selected||board} split={splitSource} onSplit={()=>setSplitSource(v=>!v)} onApply={patch=>selected?updateObject(selected.id,patch as Partial<CreativeObject>):updateBoard(patch as Partial<Artboard>)}/>}
    </>}
  </div> : undefined;
  const commands = <>
    <div className="dcx-desktop-commands">
    <div className="dcx-command-group"><ArtboardMenu onAdd={addBoard}/><InsertMenu onText={() => addObject('text')} onImage={uploadImage} onShape={addShape}/><button className="dcx-command-button" onClick={onOpenReferences}><Library size={15}/> Source library</button><button className={'dcx-command-button' + (commentsOpen ? ' active' : '')} onClick={() => { setCommentsOpen((value) => !value); setInspectorOpen(true); }}><MessageSquare size={14}/> Comments</button><button className="dcx-command-icon" title="Undo" aria-label="Undo" disabled={historyIndex === 0} onClick={undo}><Undo2 size={15}/></button><button className="dcx-command-icon" title="Redo" aria-label="Redo" disabled={historyIndex >= history.length - 1} onClick={redo}><Redo2 size={15}/></button></div>
    <div className="dcx-command-group">{onAsk ? <button className="dcx-command-button" onClick={() => onAsk({ artifactId: artifact.id, artifactType: 'design', title: artifact.name, selection: selected ? { id: selected.id, kind: selected.type, label: selected.name } : board ? { id: board.id, kind: 'artboard', label: board.name } : undefined })}>Ask AgentSam</button> : null}<ZoomControls zoom={zoom} onChange={setZoom} onFit={fitCanvas} grid={showGrid} onToggleGrid={() => setShowGrid(!showGrid)}/><button className={'dcx-command-icon' + (inspectorOpen ? ' active' : '')} title={inspectorOpen ? 'Hide properties' : 'Show properties'} aria-label={inspectorOpen ? 'Hide properties' : 'Show properties'} aria-pressed={inspectorOpen} onClick={() => setInspectorOpen((value) => !value)}><Settings2 size={15}/></button><button className="dcx-command-icon" title="Export design JSON" aria-label="Export design JSON" onClick={() => download(artifact.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json', artifact)}><Download size={15}/></button></div>
    </div>
    <div className="dcx-phone-commands">
      <div className="dcx-phone-tool-group" role="group" aria-label="Artboards and editing tools">
        <MenuPopover label="Artboards" className="dcx-phone-menu" trigger={<><Layers size={17}/><span>{doc.artboards.length}</span><ChevronDown size={12}/></>}>{close => <>
          {doc.artboards.map(item => <MenuAction key={item.id} label={item.name} icon={item.id === board?.id ? <Check size={16}/> : <Square size={16}/>} onClick={() => { setBoardId(item.id); setSelectedId(''); }} close={close}/>)}
          <MenuDivider/>
          <MenuAction label="Add landscape artboard" onClick={() => addBoard('landscape')} close={close}/>
          <MenuAction label="Add square artboard" onClick={() => addBoard('square')} close={close}/>
          <MenuAction label="Add portrait artboard" onClick={() => addBoard('portrait')} close={close}/>
        </>}</MenuPopover>
        <MenuPopover label="Editing tool" className="dcx-phone-menu" trigger={<>{tool === 'hand' ? <Hand size={18}/> : tool === 'pen' ? <PenTool size={18}/> : <MousePointer2 size={18}/>}<ChevronDown size={12}/></>}>{close => <>
          {(['select','hand','text','shape','image','pen','frame','comment','rect','ellipse',...(artifact.type === 'whiteboard' ? ['note'] : [])] as Tool[]).map(value => <MenuAction key={value} label={value === 'rect' ? 'Rectangle' : value === 'note' ? 'Sticky note' : value[0].toUpperCase()+value.slice(1)} icon={tool === value ? <Check size={16}/> : value === 'select' ? <MousePointer2 size={16}/> : value === 'hand' ? <Hand size={16}/> : value === 'text' ? <Type size={16}/> : value === 'image' ? <Image size={16}/> : value === 'pen' ? <PenTool size={16}/> : value === 'comment' ? <MessageSquare size={16}/> : value === 'ellipse' ? <Circle size={16}/> : value === 'note' ? <StickyNote size={16}/> : <Square size={16}/>} onClick={() => handleToolChange(value)} close={close}/>)}
        </>}</MenuPopover>
        <InsertMenu onText={() => addObject('text')} onImage={uploadImage} onShape={addShape}/>
      </div>
      <div className="dcx-phone-tool-group" role="group" aria-label="View and properties">
        <button type="button" className="dcx-command-icon" title="Properties" aria-label="Properties" aria-pressed={inspectorOpen && !commentsOpen} onClick={() => {setCommentsOpen(false); setInspectorOpen(value => commentsOpen || !value);}}><SlidersHorizontal size={18}/></button>
        <MenuPopover label="Zoom" className="dcx-phone-menu" trigger={<>{zoom}%<ChevronDown size={12}/></>}>{close => <>
          <MenuAction label="Zoom in" icon={<ZoomIn size={17}/>} onClick={() => setZoom(Math.min(400,Math.round(zoom*1.2)))} close={close}/>
          <MenuAction label="Zoom out" icon={<ZoomOut size={17}/>} onClick={() => setZoom(Math.max(4,Math.round(zoom/1.2)))} close={close}/>
          <MenuAction label="Fit artboard" icon={<Maximize2 size={17}/>} onClick={fitCanvas} close={close}/>
          <MenuDivider/>
          {[25,50,75,100,150,200].map(value => <MenuAction key={value} label={value+'%'} icon={zoom===value?<Check size={16}/>:undefined} onClick={() => setZoom(value)} close={close}/>)}
          <MenuDivider/><MenuAction label="Layout grid" icon={showGrid?<Check size={16}/>:undefined} onClick={() => setShowGrid(!showGrid)} close={close}/>
          <MenuAction label="Undo" icon={<Undo2 size={17}/>} disabled={historyIndex===0} onClick={undo} close={close}/><MenuAction label="Redo" icon={<Redo2 size={17}/>} disabled={historyIndex>=history.length-1} onClick={redo} close={close}/>
        </>}</MenuPopover>
        <MenuPopover label="More editor tools" className="dcx-phone-menu" trigger={<MoreHorizontal size={18}/>}>{close => <>
          <MenuAction label="Comments" icon={<MessageSquare size={17}/>} onClick={() => {setCommentsOpen(true);setInspectorOpen(true);}} close={close}/>
          <MenuAction label="Source library" icon={<Library size={17}/>} onClick={onOpenReferences} close={close}/>
          {onAsk ? <MenuAction label="Ask AgentSam" icon={<AgentSamMark size={17}/>} onClick={() => onAsk({artifactId:artifact.id,artifactType:artifact.type,title:artifact.name,selection:selected?{id:selected.id,kind:selected.type,label:selected.name}:board?{id:board.id,kind:'artboard',label:board.name}:undefined})} close={close}/> : null}
          <MenuAction label="Export design JSON" icon={<Download size={17}/>} onClick={() => download(artifact.name.toLowerCase().replace(/[^a-z0-9]+/g,'-')+'.json',artifact)} close={close}/>
        </>}</MenuPopover>
      </div>
    </div>
  </>;
  return <>
    <DesignWorkspaceFrame snapshot={snapshotFor(artifact, selected ? { id: selected.id, kind: selected.type } : board ? { id: board.id, kind: 'artboard' } : undefined)} leading={leading} commands={commands} documentActions={documentActions} explorer={explorer} inspector={inspector} assistant={assistant} assistantOpen={assistantOpen} onAssistantOpenChange={onAssistantOpenChange} assistantDock={assistantDock} onAssistantDockChange={onAssistantDockChange} inspectorSheetOpen={inspectorOpen} onInspectorSheetDismiss={() => { setCommentsOpen(false); setInspectorOpen(false); }} stageLabel="Design editor" className="dcx-shared-frame dcx-phone-design-frame">
      {board ? <div className="dcx-editor-stage dcx-design-stage">
        <div ref={canvasAreaRef} tabIndex={0} aria-label="Design canvas; scroll to zoom, middle-drag to pan" className={'dcx-design-canvas-area dcx-zoom-viewport' + (showGrid ? ' is-grid' : '') + (tool === 'hand' ? ' is-hand' : '')}>
          <div className="dcx-zoom-world" style={viewport.worldStyle}><div className="dcx-canvas-zoom-wrap" style={viewport.artboardStyle}>
            <EditableSurface width={board.width} height={board.height} background={board.background} objects={board.objects} selectedId={selectedId} onSelect={setSelectedId} onChange={updateObject} onPlace={tool === 'select' || tool === 'hand' || tool === 'pen' ? undefined : (x, y) => placeToolAt(tool, x, y)} onDraw={tool === 'pen' ? addPath : undefined} snapToGrid={snapToGrid} showBounds={showBounds} showGuides={showGuides} panEnabled={tool === 'hand'}/>
            {(board.comments || []).filter((item) => item.x !== undefined && item.y !== undefined).map((item) => <button key={item.id} className={'dcx-comment-pin' + (item.resolved ? ' is-resolved' : '')} style={{ left: (item.x! / board.width * 100) + '%', top: (item.y! / board.height * 100) + '%' }} title={item.text} aria-label={'Open comment: ' + item.text} onClick={() => { setCommentPosition({ x: item.x!, y: item.y! }); setCommentsOpen(true); setInspectorOpen(true); }}><MessageSquare size={13}/></button>)}
          </div></div>
          {selected && selectionAnchor ? <SelectionFormattingToolbar object={selected} anchor={selectionAnchor} colors={documentColors} onChange={(patch) => updateObject(selected.id, patch)} onMore={() => setInspectorOpen(true)} onComment={openCommentsForSelection} onAlign={alignSelected} onAsk={onAsk ? () => onAsk({ artifactId: artifact.id, artifactType: artifact.type === 'whiteboard' ? 'whiteboard' : 'design', title: artifact.name, selection: { id: selected.id, kind: selected.type, label: selected.name } }) : undefined}/> : null}
        </div>
        <ToolBar active={tool} onChange={handleToolChange} includeDesignTools={artifact.type === 'design'} includeWhiteboardTools={artifact.type === 'whiteboard'}/>
        <nav className="dcx-mobile-filmstrip" aria-label="Artboards">
          {doc.artboards.map((item, index) => <button type="button" key={item.id} className={'dcx-mobile-filmstrip-item' + (item.id === board.id ? ' active' : '')} aria-current={item.id === board.id ? 'page' : undefined} aria-label={'Select artboard ' + (index + 1) + ': ' + item.name} onClick={() => { setBoardId(item.id); setSelectedId(''); }}>
            <span className="dcx-mobile-filmstrip-label">{index + 1} · {item.name}</span>
            <span className="dcx-mobile-filmstrip-preview"><ArtifactPreviewSurface width={item.width} height={item.height} background={item.background} objects={item.objects || []}/></span>
          </button>)}
          <button type="button" className="dcx-mobile-filmstrip-add" aria-label="Add artboard" onClick={() => addBoard('portrait')}><Plus size={18}/></button>
        </nav>
        <div className="dcx-stage-footer"><span>{board.name}</span><span>{board.width} × {board.height} · {zoom}% · {(board.comments || []).length} comments</span></div>
      </div> : <div className="dcx-design-empty-wrap"><EmptyState title="Start with a blank artboard" description="Create an artboard and begin shaping your design." icon={<PenTool size={20}/>} action={<><ArtboardMenu onAdd={addBoard}/><button className="dcx-secondary-button" onClick={onOpenReferences}><Library size={15}/> Browse source artboards</button></>}/></div>}
    </DesignWorkspaceFrame>
    <input ref={imageInput} hidden type="file" accept="image/*" onChange={(event) => { acceptImage(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
  </>;
}
function TokenDialog({ type, onClose, onCreate, initialGroup, groups = [], fonts = [] }: { type: Exclude<TokenModal, null>; onClose: () => void; onCreate: (value: Record<string, unknown>) => void; initialGroup?: string; groups?: string[]; fonts?: string[] }) {
  const [name, setName] = useState('');
  const [value, setValue] = useState(type === 'color' ? '#888888' : type === 'type' ? '16' : type === 'layout' ? '' : '8');
  const [group, setGroup] = useState(type === 'layout' ? initialGroup || 'breakpoints' : type === 'component' ? 'Default' : groups[0] || 'Palette');
  const [note, setNote] = useState('');
  const [family, setFamily] = useState('Inter');
  const [weight, setWeight] = useState('400');
  const [newGroup,setNewGroup]=useState(!groups.length);
  useEffect(()=>{const dismiss=(event:KeyboardEvent)=>{if(event.key==='Escape')onClose()};window.addEventListener('keydown',dismiss);return()=>window.removeEventListener('keydown',dismiss)},[onClose]);
  const [lineHeight, setLineHeight] = useState('1.4');
  const [unit, setUnit] = useState(initialGroup === 'gridColumns' ? 'columns' : 'px');
  const [x, setX] = useState('0');
  const [y, setY] = useState('4');
  const [blur, setBlur] = useState('16');
  const [spread, setSpread] = useState('0');
  const [color, setColor] = useState('#000000');
  return <div className="dcx-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <form className="dcx-modal dcx-system-token-dialog" role="dialog" aria-modal="true" aria-label="Create design token" onSubmit={(event) => { event.preventDefault(); onCreate({ name: name.trim(), value, group: group.trim(), note, family, weight: Number(weight), lineHeight: Number(lineHeight), unit, x: Number(x), y: Number(y), blur: Number(blur), spread: Number(spread), color }); }}>
      <div className="dcx-modal-heading"><strong>{type === 'color' ? 'Add color' : type === 'type' ? 'Add type style' : type === 'scale' ? 'Add token' : type === 'layout' ? 'Add layout token' : type === 'shadow' ? 'Add shadow' : 'Create component'}</strong><button type="button" onClick={onClose} aria-label="Close"><X size={16}/></button></div>
      {type==='color'||type==='type'?<div className="dcx-token-live-preview" aria-label="Live token preview">{type==='color'?<><span className="dcx-preview-color" style={{background:/^#[0-9a-f]{6}$/i.test(value)?value:undefined}}/><code>{value.toUpperCase()}</code></>:<><span className="dcx-preview-type" style={{fontFamily:family,fontSize:Math.max(8,Math.min(64,Number(value)||16)),fontWeight:Number(weight),lineHeight:Number(lineHeight)}}>Aa</span><small>{family} · {value} px</small></>}</div>:null}
      <Field label={type==='type'?'Style name':'Name'}><input autoFocus value={name} placeholder={type==='color'?'e.g. brand-500':type==='type'?'e.g. heading-lg':'Token name'} onChange={(event) => setName(event.target.value)} required/></Field>
      {type === 'color' ? <><Field label="Color"><div className="dcx-color-input"><input type="color" value={value} onChange={(event) => setValue(event.target.value)}/><input value={value} onChange={(event) => setValue(event.target.value)} pattern="#[0-9a-fA-F]{6}" required/></div></Field><Field label="Group"><select value={newGroup?'__new__':group} onChange={event=>{setNewGroup(event.target.value==='__new__');setGroup(event.target.value==='__new__'?'':event.target.value)}}>{groups.map(item=><option key={item}>{item}</option>)}<option value="__new__">New group…</option></select></Field>{newGroup&&<Field label="Group name"><input value={group} required placeholder="e.g. Brand" onChange={event=>setGroup(event.target.value)}/></Field>}<Field label="Usage note"><textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Where this color should be used"/></Field></> : null}
      {type === 'type' ? <><Field label="Typeface"><input list="dcx-system-font-suggestions" value={family} onChange={(event) => setFamily(event.target.value)} required/><datalist id="dcx-system-font-suggestions">{[...new Set([...fonts,'system-ui','serif','monospace'])].map(item=><option key={item} value={item}/>)}</datalist></Field><div className="dcx-field-grid"><Field label="Size"><input type="number" min="8" max="180" value={value} onChange={(event) => setValue(event.target.value)}/></Field><Field label="Weight"><select value={weight} onChange={(event) => setWeight(event.target.value)}><option value="400">Regular</option><option value="500">Medium</option><option value="600">Semibold</option><option value="700">Bold</option></select></Field></div><Field label="Line height"><input type="number" min="0.8" max="3" step="0.1" value={lineHeight} onChange={(event) => setLineHeight(event.target.value)}/></Field></> : null}
      {type === 'scale' ? <div className="dcx-field-grid"><Field label="Value"><input type="number" min="0" step="0.5" value={value} onChange={(event) => setValue(event.target.value)}/></Field><Field label="Unit"><select value={unit} onChange={(event) => setUnit(event.target.value)}><option>px</option><option>rem</option><option>%</option></select></Field></div> : null}
      {type === 'layout' ? <><Field label="Layout group"><select value={group} onChange={(event) => { setGroup(event.target.value); setUnit(event.target.value === 'gridColumns' ? 'columns' : 'px'); }}><option value="breakpoints">Responsive breakpoint</option><option value="gridColumns">Grid columns</option><option value="containerWidths">Container width</option></select></Field><div className="dcx-field-grid"><Field label="Value"><input type="number" min="0" step={group === 'gridColumns' ? '1' : '0.5'} value={value} onChange={(event) => setValue(event.target.value)} required/></Field><Field label="Unit"><select value={unit} onChange={(event) => setUnit(event.target.value)}><option>px</option><option>rem</option><option>%</option><option value="columns">columns</option></select></Field></div></> : null}
      {type === 'shadow' ? <><div className="dcx-field-grid"><Field label="X"><input type="number" value={x} onChange={(event) => setX(event.target.value)}/></Field><Field label="Y"><input type="number" value={y} onChange={(event) => setY(event.target.value)}/></Field></div><div className="dcx-field-grid"><Field label="Blur"><input type="number" min="0" value={blur} onChange={(event) => setBlur(event.target.value)}/></Field><Field label="Spread"><input type="number" value={spread} onChange={(event) => setSpread(event.target.value)}/></Field></div><Field label="Color"><input type="color" value={color} onChange={(event) => setColor(event.target.value)}/></Field></> : null}
      {type === 'component' ? <><Field label="Description"><textarea rows={3} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Describe the component"/></Field><Field label="Variant"><input value={group} onChange={(event) => setGroup(event.target.value)} placeholder="Default"/></Field></> : null}
      <div className="dcx-modal-actions"><button type="button" className="dcx-secondary-button" onClick={onClose}>Cancel</button><button type="submit" className="dcx-primary-button" disabled={!name.trim()}>Add</button></div>
    </form>
  </div>;
}
function SystemOverview({ data, onChange, onImport, onUpload, onAsk }: { data: DesignSystemDocument; onChange: (patch: Partial<DesignSystemDocument>) => void; onSection: (section: Section) => void; onImport: () => void; onUpload: () => void; onAsk?: (kind: 'github' | 'connectors') => void }) {
  const [uploadOpen,setUploadOpen]=useState(false);
  const guidance = data.guidance || {};
  const editGuide=(key:'tokens'|'components'|'accessibility',value:string)=>onChange({guidance:{...guidance,[key]:value}});
  return <div className="dcx-system-readme">
    <section className="dcx-readme-card">
      <textarea className="dcx-readme-purpose" aria-label="System purpose" rows={3} value={data.description} onChange={e=>onChange({description:e.target.value})} placeholder="Make this design system your own. Describe what it is for, the rules it follows, and how AgentSam should use its tokens and components."/>
      <div className="dcx-readme-block"><div className="dcx-readme-label"><strong>Principles</strong><button className="dcx-inline-action" onClick={()=>onChange({principles:[...data.principles,'']})}><Plus size={13}/> Add principle</button></div>
      {data.principles.length?data.principles.map((item,index)=><div className="dcx-principle-row" key={index}><span aria-hidden="true">•</span><input aria-label={'Principle '+(index+1)} value={item} placeholder="A rule the whole system follows" onChange={e=>onChange({principles:data.principles.map((v,i)=>i===index?e.target.value:v)})}/><button aria-label="Remove principle" onClick={()=>onChange({principles:data.principles.filter((_,i)=>i!==index)})}><X size={13}/></button></div>):<p className="dcx-readme-hint">Add the rules that should stay consistent across your work.</p>}</div>
      {([['tokens','Using tokens','Which colors, type and spacing to use, and when.'],['components','Using components','Where components come from and how to use them correctly.'],['accessibility','Accessibility','Define legible color pairs, focus states and accessible interaction rules.']] as const).map(([key,label,hint])=><label className="dcx-readme-block" key={key}><strong>{label}</strong><textarea aria-label={label} rows={2} value={guidance[key]||''} placeholder={hint} onChange={e=>editGuide(key,e.target.value)}/></label>)}
      <small className="dcx-readme-foot">Editable system guidance · saved with this design system</small>
    </section>
    <section className="dcx-readme-card dcx-readme-setup">
      <div className="dcx-readme-label"><strong>{uploadOpen?'Upload your brand files':'Build from existing work'}</strong>{uploadOpen&&<button className="dcx-inline-action" onClick={()=>setUploadOpen(false)}><ArrowLeft size={13}/> Back</button>}</div>
      {uploadOpen?<><button type="button" className="dcx-readme-drop" onClick={onUpload}><Upload size={19}/><strong>Choose brand files</strong><small>Logos, images, PDFs, fonts and JSON tokens</small></button><button className="dcx-secondary-button" onClick={onImport}><FileUp size={14}/> Import token JSON</button></>:<><p className="dcx-readme-hint">What should this design system be built from?</p><div className="dcx-readme-sources">
      {onAsk ? <><button type="button" onClick={()=>onAsk('github')}><FolderOpen size={18}/><span><strong>Sync from GitHub</strong><small>Point AgentSam at a repository to inspect existing tokens and components.</small></span></button>
      <button type="button" onClick={()=>onAsk('connectors')}><Layers size={18}/><span><strong>Build from connectors</strong><small>Use approved brand resources from your connected tools.</small></span></button></> : null}
      <button type="button" onClick={()=>setUploadOpen(true)}><Upload size={18}/><span><strong>Upload brand files</strong><small>Add logos, fonts, guidelines and token files.</small></span></button>
      </div></>}
    </section>
  </div>;
}
function DesignSystemEditor({ artifact, onChange, onAsk, leading, documentActions, assistant, assistantOpen, onAssistantOpenChange, assistantDock, onAssistantDockChange }: { artifact: CreativeArtifact; onChange: (data: DesignSystemDocument) => void; onAsk?: (context: AskContext) => void } & EditorChromeProps) {
  const data = artifact.data as DesignSystemDocument;
  const [section, setSection] = useState<Section>('overview');
  const [sectionSearch,setSectionSearch]=useState('');
  const [modal, setModal] = useState<TokenModal>(null);
  const [scaleTarget,setScaleTarget]=useState<'spacing'|'radii'>('spacing');
  const [layoutTokenGroup, setLayoutTokenGroup] = useState<'breakpoints' | 'gridColumns' | 'containerWidths'>('breakpoints');
  const [importMessage, setImportMessage] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [cwDraft, setCwDraft] = useState<string | null>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pickerOpen) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setPickerOpen(false); };
    const down = (e: MouseEvent) => { if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) setPickerOpen(false); };
    document.addEventListener('keydown', key); document.addEventListener('mousedown', down);
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('mousedown', down); };
  }, [pickerOpen]);
  const fontInput = useRef<HTMLInputElement>(null);
  const assetInput = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const brandInput = useRef<HTMLInputElement>(null);
  const systemStageRef = useRef<HTMLDivElement>(null);
  const update = (patch: Partial<DesignSystemDocument>) => onChange({ ...data, ...patch });
  const uploadData = (file: File, done: (dataUrl: string) => void) => {
    const reader = new FileReader();
    reader.onload = () => { if (typeof reader.result === 'string') done(reader.result); };
    reader.readAsDataURL(file);
  };
  const handleFont = (file?: File) => {
    if (!file) return;
    if (file.size > 2_000_000) { setImportMessage('Choose a font file under 2 MB.'); return; }
    uploadData(file, (dataUrl) => update({ typography: [...data.typography, { id: makeId('type'), role: file.name.replace(/\.[^.]+$/, ''), family: file.name.replace(/\.[^.]+$/, ''), size: 16, weight: 400, lineHeight: 1.4, fontData: dataUrl }] }));
  };
  const handleAsset = (file?: File) => {
    if (!file) return;
    if (file.size > 3_000_000) { setImportMessage('Choose an image under 3 MB.'); return; }
    uploadData(file, (dataUrl) => update({ assets: [...data.assets, { id: makeId('asset'), name: file.name, kind: file.type || 'file', dataUrl, size: file.size }] }));
  };
  const handleBrandFile = (file?: File) => {
    if (!file) return;
    const extension = file.name.split('.').pop()?.toLowerCase();
    if (extension === 'json') importTokens(file);
    else if (['woff','woff2','ttf','otf'].includes(extension || '')) handleFont(file);
    else handleAsset(file);
  };
  const importTokens = (file?: File) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        if (parsed && parsed.color && Array.isArray(parsed.color.tokens)) {
          const seed = systemFromTokens(parsed);
          update({ colorways: seed.colorways, colors: seed.colors || [], radii: seed.radii || data.radii, spacing: seed.spacing || data.spacing, shadows: seed.shadows || data.shadows, typography: seed.typography?.length ? seed.typography : data.typography });
          setImportMessage('Imported ' + (seed.colors?.length || 0) + ' colors across ' + (seed.colorways?.length || 1) + ' colorways.');
          return;
        }
        const colors = Array.isArray(parsed.colors) ? parsed.colors.map((item: any) => ({ id: makeId('color'), name: String(item.name || item.token || 'Color'), value: String(item.value || item.hex || '#000000'), group: String(item.group || 'Palette'), note: String(item.note || '') })) : [];
        const typography = Array.isArray(parsed.typography) ? parsed.typography.map((item: any) => ({ id: makeId('type'), role: String(item.role || item.name || 'Body'), family: String(item.family || item.fontFamily || 'Inter'), size: Number(item.size || item.fontSize || 16), weight: Number(item.weight || 400), lineHeight: Number(item.lineHeight || 1.4) })) : [];
        const layoutSource = parsed.layout && typeof parsed.layout === 'object' ? parsed.layout : {};
        const normalizeLayoutTokens = (items: any[], fallbackUnit: string) => items.map((item: any) => ({ id: makeId('layout'), name: String(item.name || item.token || 'Layout token'), value: Number(item.value || item.size || 0), unit: String(item.unit || fallbackUnit) }));
        const importedLayout = {
          breakpoints: Array.isArray(layoutSource.breakpoints) ? normalizeLayoutTokens(layoutSource.breakpoints, 'px') : [],
          gridColumns: Array.isArray(layoutSource.gridColumns || layoutSource.columns) ? normalizeLayoutTokens(layoutSource.gridColumns || layoutSource.columns, 'columns') : [],
          containerWidths: Array.isArray(layoutSource.containerWidths) ? normalizeLayoutTokens(layoutSource.containerWidths, 'px') : [],
        };
        const layoutCount = importedLayout.breakpoints.length + importedLayout.gridColumns.length + importedLayout.containerWidths.length;
        if (!colors.length && !typography.length && !layoutCount) throw new Error('No supported color, typography or layout tokens were found.');
        const currentLayout = data.layout || { breakpoints: [], gridColumns: [], containerWidths: [] };
        update({
          colors: [...data.colors, ...colors],
          typography: [...data.typography, ...typography],
          layout: {
            breakpoints: [...currentLayout.breakpoints, ...importedLayout.breakpoints],
            gridColumns: [...currentLayout.gridColumns, ...importedLayout.gridColumns],
            containerWidths: [...currentLayout.containerWidths, ...importedLayout.containerWidths],
          },
        });
        setImportMessage('Imported ' + colors.length + ' colors, ' + typography.length + ' type styles and ' + layoutCount + ' layout tokens.');
      } catch (error) { setImportMessage(error instanceof Error ? error.message : 'Could not import this file.'); }
    };
    reader.readAsText(file);
  };
  const createToken = (value: Record<string, unknown>) => {
    if (modal === 'color') update({ colors: [...data.colors, { id: makeId('color'), name: String(value.name), value: String(value.value), group: String(value.group || 'Palette'), note: String(value.note || '') }] });
    if (modal === 'type') update({ typography: [...data.typography, { id: makeId('type'), role: String(value.name), family: String(value.family || 'Inter'), size: Number(value.value || 16), weight: Number(value.weight || 500), lineHeight: Number(value.lineHeight || 1.4) }] });
    if (modal === 'scale') {
      const token = { id: makeId('scale'), name: String(value.name), value: Number(value.value || 0), unit: String(value.unit || 'px') };
      if (scaleTarget === 'spacing') update({ spacing: [...data.spacing, token] });
      else if (scaleTarget === 'radii') update({ radii: [...data.radii, token] });
    }
    if (modal === 'layout') {
      const key = String(value.group || layoutTokenGroup) as 'breakpoints' | 'gridColumns' | 'containerWidths';
      const layout = data.layout || { breakpoints: [], gridColumns: [], containerWidths: [] };
      const token = { id: makeId('layout'), name: String(value.name), value: Number(value.value || 0), unit: String(value.unit || (key === 'gridColumns' ? 'columns' : 'px')) };
      update({ layout: { ...layout, [key]: [...layout[key], token] } });
    }
    if (modal === 'shadow') update({ shadows: [...data.shadows, { id: makeId('shadow'), name: String(value.name), x: Number(value.x || 0), y: Number(value.y || 0), blur: Number(value.blur || 0), spread: Number(value.spread || 0), color: String(value.color || '#000000') }] });
    if (modal === 'component') update({ components: [...data.components, { id: makeId('component'), name: String(value.name), description: String(value.note || ''), variant: String(value.group || 'Default') }] });
    setModal(null);
  };
  const scrollToSection = (target: Section) => { setSection(target); const stage=systemStageRef.current; const node=stage?.querySelector<HTMLElement>('[data-system-section='+target+']'); if(stage&&node)stage.scrollTo({top:node.getBoundingClientRect().top-stage.getBoundingClientRect().top+stage.scrollTop-12,behavior:'instant'}); };
  const sections: [Section,string,ReactNode][] = [
    ['overview','Overview',<LayoutGrid size={15}/>],['colors','Colors',<Palette size={15}/>],['typography','Typography',<Type size={15}/>],['spacing','Spacing',<Ruler size={15}/>],['layout','Layout',<LayoutGrid size={15}/>],['radii','Corner radius',<Circle size={15}/>],['shadows','Shadows',<Layers size={15}/>],['components','Components',<Component size={15}/>],['assets','Assets',<Image size={15}/>],['files','Files',<FolderOpen size={15}/>]
  ];
  const explorer = <div className="dcx-explorer-content dcx-system-nav">
    <label className="dcx-system-search"><Search size={14}/><input aria-label="Search design system sections" placeholder="Search" value={sectionSearch} onChange={e=>setSectionSearch(e.target.value)}/></label>
    {sections.filter(([,label])=>label.toLowerCase().includes(sectionSearch.toLowerCase().trim())).map(([id,label,icon]) => <button key={id} className={'dcx-system-nav-item' + (section === id ? ' active' : '')} aria-current={section===id?'location':undefined} onClick={() => scrollToSection(id)}>{icon}<span>{label}</span></button>)}
  </div>;
  const addButton = section === 'colors' ? <button className="dcx-command-button" onClick={() => setModal('color')}><Plus size={15}/> Add color</button>
    : section === 'typography' ? <><button className="dcx-command-button" onClick={() => setModal('type')}><Plus size={15}/> Add type style</button><button className="dcx-command-button" onClick={() => fontInput.current?.click()}><Upload size={15}/> Upload font</button></>
    : section === 'spacing' || section === 'radii' ? <button className="dcx-command-button" onClick={() => { setScaleTarget(section === 'radii'?'radii':'spacing'); setModal('scale'); }}><Plus size={15}/> Add token</button>
    : section === 'layout' ? <button className="dcx-command-button" onClick={() => { setLayoutTokenGroup('breakpoints'); setModal('layout'); }}><Plus size={15}/> Add layout token</button>
    : section === 'shadows' ? <button className="dcx-command-button" onClick={() => setModal('shadow')}><Plus size={15}/> Add shadow</button>
    : section === 'components' ? <button className="dcx-command-button" onClick={() => setModal('component')}><Plus size={15}/> Create component</button>
    : section === 'assets' ? <button className="dcx-command-button" onClick={() => assetInput.current?.click()}><Upload size={15}/> Upload asset</button>
    : null;
  const commands = <div className="dcx-command-group">{onAsk ? <button className="dcx-command-button" onClick={() => onAsk({ artifactId: artifact.id, artifactType: 'system', title: artifact.name })}><AgentSamMark size={15}/> Ask AgentSam</button> : null}<button className="dcx-command-icon" title="Import token file" aria-label="Import token file" onClick={() => importInput.current?.click()}><FileUp size={15}/></button></div>;
  const sectionHeader = (title: string, description: string, action?: ReactNode) => <div className="dcx-section-heading"><div><h2>{title}</h2><p>{description}</p></div>{action}</div>;
  const colorways = data.colorways && data.colorways.length > 1 ? data.colorways : null;
  const cwValue = (item: ColorToken, id: string) => (item.modes && item.modes[id]) || item.value;
  const setCw = (item: ColorToken, id: string, value: string) => update({ colors: data.colors.map((v) => v.id === item.id ? { ...v, modes: { ...(v.modes || {}), [id]: value }, value: colorways && id === colorways[0].id ? value : v.value } : v) });
  const addColorway = () => {
    const name = (cwDraft || '').trim(); if (!name) { setCwDraft(null); return; }
    const base = data.colorways && data.colorways.length ? data.colorways : [{ id: 'default', name: 'Default' }];
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || makeId('cw');
    if (base.some((c) => c.id === id)) { setCwDraft(null); return; }
    update({ colorways: [...base, { id, name }], colors: data.colors.map((v) => ({ ...v, modes: { ...Object.fromEntries(base.map((c) => [c.id, (v.modes && v.modes[c.id]) || v.value])), [id]: v.value } })) });
    setCwDraft(null);
  };
  const removeColorway = (id: string) => { const next = (data.colorways || []).filter((c) => c.id !== id); update({ colorways: next, colors: data.colors.map((v) => { const m = { ...(v.modes || {}) }; delete m[id]; return { ...v, modes: m, value: next[0] ? (m[next[0].id] || v.value) : v.value }; }) }); };
  const renderColors = (): ReactNode => {
    const cols = colorways ? colorways.length : 0;
    const groups = Array.from(new Set(data.colors.map((item) => item.group || 'Palette')));
    const action = <div className="dcx-cw-actions">
      {cwDraft === null ? <button className="dcx-command-button" onClick={() => setCwDraft('')}><Plus size={15}/> Add colorway</button>
        : <span className="dcx-cw-draft"><input autoFocus aria-label="Colorway name" placeholder="Colorway name" value={cwDraft} onChange={(e) => setCwDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addColorway(); if (e.key === 'Escape') setCwDraft(null); }}/><button className="dcx-command-button" onClick={addColorway}>Add</button></span>}
      <button className="dcx-primary-button" onClick={() => setModal('color')}><Plus size={15}/> Add color</button>
    </div>;
    return <div className="dcx-system-section">
      {sectionHeader('Colors', colorways ? 'One value per colorway. Edit the token values in this design system.' : 'Ask AgentSam for a palette, accessible color pairs or a dark theme, or add colors by hand.', action)}
      {!data.colors.length ? <EmptyState title="No colors yet" description="Add your first color to start building the palette." action={<button className="dcx-primary-button" onClick={() => setModal('color')}><Plus size={15}/> Add color</button>}/>
      : colorways ? <div className="dcx-token-groups">{groups.map((group) => <section className="dcx-token-group" key={group}><h3>{group}</h3>
        <div className="dcx-cw-scroll"><div className="dcx-cw-table" style={{ '--cw-cols': cols } as CSSProperties} role="table" aria-label={group + ' colors by colorway'}>
          <div className="dcx-cw-head" role="row"><span role="columnheader">Token</span>{colorways.map((c) => <span role="columnheader" key={c.id}>{c.name}{colorways.length > 2 ? <button className="dcx-cw-x" aria-label={'Remove ' + c.name} onClick={() => removeColorway(c.id)}><Trash2 size={11}/></button> : null}</span>)}<span role="columnheader">Usage</span><span/></div>
          {data.colors.filter((item) => (item.group || 'Palette') === group).map((item) => <div className="dcx-cw-row" role="row" key={item.id}>
            <input aria-label="Color name" value={item.name} onChange={(e) => update({ colors: data.colors.map((v) => v.id === item.id ? { ...v, name: e.target.value } : v) })}/>
            {colorways.map((c) => <label className="dcx-cw-cell" key={c.id}><i style={{ background: cwValue(item, c.id) }}/><input aria-label={item.name + ' in ' + c.name} value={cwValue(item, c.id)} onChange={(e) => setCw(item, c.id, e.target.value)}/></label>)}
            <input className="dcx-color-usage" aria-label="Color usage note" placeholder="Usage note" value={item.note} onChange={(e) => update({ colors: data.colors.map((v) => v.id === item.id ? { ...v, note: e.target.value } : v) })}/>
            <button aria-label="Delete color" onClick={() => update({ colors: data.colors.filter((v) => v.id !== item.id) })}><Trash2 size={14}/></button>
          </div>)}
        </div></div></section>)}</div>
      : <div className="dcx-token-groups">{groups.map((group) => <section className="dcx-token-group" key={group}><h3>{group}</h3><div className="dcx-color-table">{data.colors.filter((item) => (item.group || 'Palette') === group).map((item) => <div className="dcx-color-row" key={item.id}><input className="dcx-color-swatch" type="color" value={/^#[0-9a-f]{6}$/i.test(item.value) ? item.value : '#000000'} onChange={(event) => update({ colors: data.colors.map((v) => v.id === item.id ? { ...v, value: event.target.value } : v) })}/><input aria-label="Color name" value={item.name} onChange={(event) => update({ colors: data.colors.map((v) => v.id === item.id ? { ...v, name: event.target.value } : v) })}/><input aria-label="Color value" value={item.value} onChange={(event) => update({ colors: data.colors.map((v) => v.id === item.id ? { ...v, value: event.target.value } : v) })}/><input className="dcx-color-usage" aria-label="Color usage note" placeholder="Usage note" value={item.note} onChange={(event) => update({ colors: data.colors.map((v) => v.id === item.id ? { ...v, note: event.target.value } : v) })}/><span className="dcx-contrast">{/^#[0-9a-f]{6}$/i.test(item.value) ? Math.max(contrastRatio(item.value, '#ffffff'), contrastRatio(item.value, '#000000')).toFixed(1) + ':1' : ''}</span><button aria-label="Delete color" onClick={() => update({ colors: data.colors.filter((v) => v.id !== item.id) })}><Trash2 size={14}/></button></div>)}</div></section>)}</div>}
    </div>;
  };
  const renderSection = (section: Section): ReactNode => {
    let content: ReactNode;
    if (section === 'overview') content = <SystemOverview data={data} onChange={update} onSection={scrollToSection} onImport={() => importInput.current?.click()} onUpload={() => brandInput.current?.click()} onAsk={onAsk ? (kind) => onAsk({ artifactId: artifact.id, artifactType: 'system', title: artifact.name, selection: { id: artifact.id, kind: 'source-import', label: kind === 'github' ? 'Sync from GitHub' : 'Build from connected sources' } }) : undefined}/>;
    else if (section === 'colors') content = renderColors();
    else if (section === 'typography') content = <div className="dcx-system-section">{sectionHeader('Typography','Set type roles and upload the fonts used across your work.',<div className="dcx-heading-actions"><button className="dcx-secondary-button" onClick={() => fontInput.current?.click()}><Upload size={15}/> Upload font</button><button className="dcx-primary-button" onClick={() => setModal('type')}><Plus size={15}/> Add type style</button></div>)}{data.typography.length ? <div className="dcx-type-list">{data.typography.map((item) => <div className="dcx-type-row" key={item.id}><div className="dcx-type-preview" style={{ fontFamily: item.family, fontSize: Math.min(48, item.size), fontWeight: item.weight, lineHeight:item.lineHeight }}>Aa</div><div className="dcx-type-meta"><input aria-label="Type role" value={item.role} onChange={(event) => update({ typography: data.typography.map((v) => v.id === item.id ? { ...v, role: event.target.value } : v) })}/><div className="dcx-type-fields"><input aria-label="Typeface" value={item.family} onChange={(event) => update({ typography: data.typography.map((v) => v.id === item.id ? { ...v, family: event.target.value } : v) })}/><input aria-label="Font size" type="number" value={item.size} onChange={(event) => update({ typography: data.typography.map((v) => v.id === item.id ? { ...v, size: Number(event.target.value) } : v) })}/><select aria-label="Font weight" value={item.weight} onChange={(event) => update({ typography: data.typography.map((v) => v.id === item.id ? { ...v, weight: Number(event.target.value) } : v) })}><option value="400">Regular</option><option value="500">Medium</option><option value="600">Semibold</option><option value="700">Bold</option></select></div></div><button aria-label="Delete type style" onClick={() => update({ typography: data.typography.filter((v) => v.id !== item.id) })}><Trash2 size={14}/></button></div>)}</div> : <EmptyState title="No type styles yet" description="Add a type role or upload a brand font." action={<><button className="dcx-primary-button" onClick={() => setModal('type')}><Plus size={15}/> Add type style</button><button className="dcx-secondary-button" onClick={() => fontInput.current?.click()}><Upload size={15}/> Upload font</button></>}/>}</div>;
    else if (section === 'layout') {
      const layout = data.layout || { breakpoints: [], gridColumns: [], containerWidths: [] };
      const groups = [
        { key: 'breakpoints' as const, title: 'Responsive breakpoints', description: 'Define the viewport widths that change your layout.', empty: 'No breakpoints defined yet.' },
        { key: 'gridColumns' as const, title: 'Grid columns', description: 'Record the column counts used by each layout size.', empty: 'No grid definitions yet.' },
        { key: 'containerWidths' as const, title: 'Container widths', description: 'Set readable content widths for each viewport.', empty: 'No container widths defined yet.' },
      ];
      content = <div className="dcx-system-section">{sectionHeader('Layout','Define responsive behavior, grid structure and content widths.',<button className="dcx-primary-button" onClick={() => { setLayoutTokenGroup('breakpoints'); setModal('layout'); }}><Plus size={15}/> Add layout token</button>)}<div className="dcx-layout-token-groups">{groups.map((group) => <section className="dcx-layout-token-group" key={group.key}><div className="dcx-layout-token-heading"><div><h3>{group.title}</h3><p>{group.description}</p></div><button className="dcx-inline-action" onClick={() => { setLayoutTokenGroup(group.key); setModal('layout'); }}><Plus size={13}/> Add</button></div>{layout[group.key].length ? <div className="dcx-scale-list">{layout[group.key].map((item) => <div className="dcx-scale-row" key={item.id}><input aria-label={group.title + ' name'} value={item.name} onChange={(event) => update({ layout: { ...layout, [group.key]: layout[group.key].map((token) => token.id === item.id ? { ...token, name: event.target.value } : token) } })}/><input aria-label={group.title + ' value'} type="number" min="0" value={item.value} onChange={(event) => update({ layout: { ...layout, [group.key]: layout[group.key].map((token) => token.id === item.id ? { ...token, value: Number(event.target.value) } : token) } })}/><span>{item.unit}</span><button aria-label={'Delete ' + item.name} onClick={() => update({ layout: { ...layout, [group.key]: layout[group.key].filter((token) => token.id !== item.id) } })}><Trash2 size={14}/></button></div>)}</div> : <p className="dcx-layout-token-empty">{group.empty}</p>}</section>)}</div></div>;
    }
    else if (section === 'spacing' || section === 'radii') { const list = section === 'spacing' ? data.spacing : data.radii; content = <div className="dcx-system-section">{sectionHeader(section === 'spacing' ? 'Spacing' : 'Corner radius', section === 'spacing' ? 'Define consistent spacing values.' : 'Define the shape language for surfaces and controls.',<button className="dcx-primary-button" onClick={() => { setScaleTarget(section === 'radii'?'radii':'spacing'); setModal('scale'); }}><Plus size={15}/> Add token</button>)}{list.length ? <div className="dcx-scale-list">{list.map((item) => <div className="dcx-scale-row" key={item.id}><input value={item.name} onChange={(event) => update({ [section]: list.map((v) => v.id === item.id ? { ...v, name: event.target.value } : v) } as Partial<DesignSystemDocument>)}/><input type="number" value={item.value} onChange={(event) => update({ [section]: list.map((v) => v.id === item.id ? { ...v, value: Number(event.target.value) } : v) } as Partial<DesignSystemDocument>)}/><span>{item.unit}</span><button aria-label="Delete token" onClick={() => update({ [section]: list.filter((v) => v.id !== item.id) } as Partial<DesignSystemDocument>)}><Trash2 size={14}/></button></div>)}</div> : <EmptyState title={section === 'spacing' ? 'No spacing values yet' : 'No corner radii yet'} description={section === 'spacing' ? 'Add the values that define your layout rhythm.' : 'Add the radius values used by your surfaces and controls.'} action={<button className="dcx-primary-button" onClick={() => { setScaleTarget(section === 'radii'?'radii':'spacing'); setModal('scale'); }}><Plus size={15}/> Add token</button>}/>}</div>; }
    else if (section === 'shadows') content = <div className="dcx-system-section">{sectionHeader('Shadows','Define reusable elevation and depth.',<button className="dcx-primary-button" onClick={() => setModal('shadow')}><Plus size={15}/> Add shadow</button>)}{data.shadows.length ? <div className="dcx-shadow-list">{data.shadows.map((item) => <div className="dcx-shadow-row" key={item.id}><div className="dcx-shadow-preview" style={{ boxShadow: item.x + 'px ' + item.y + 'px ' + item.blur + 'px ' + item.spread + 'px ' + item.color }}/><div className="dcx-shadow-meta"><input aria-label="Shadow name" value={item.name} onChange={(event) => update({ shadows: data.shadows.map((v) => v.id === item.id ? { ...v, name: event.target.value } : v) })}/><div className="dcx-shadow-fields">{(['x','y','blur','spread'] as const).map((key) => <input key={key} aria-label={key} title={key} type="number" value={item[key]} onChange={(event) => update({ shadows: data.shadows.map((v) => v.id === item.id ? { ...v, [key]: Number(event.target.value) } : v) })}/>) }<input aria-label="Shadow color" type="color" value={item.color} onChange={(event) => update({ shadows: data.shadows.map((v) => v.id === item.id ? { ...v, color: event.target.value } : v) })}/></div></div><button aria-label="Delete shadow" onClick={() => update({ shadows: data.shadows.filter((v) => v.id !== item.id) })}><Trash2 size={14}/></button></div>)}</div> : <EmptyState title="No shadows yet" description="Add reusable shadow styles for your interface." action={<button className="dcx-primary-button" onClick={() => setModal('shadow')}><Plus size={15}/> Add shadow</button>}/>}</div>;
    else if (section === 'components') content = <div className="dcx-system-section">{sectionHeader('Components','Build components from code or a description. Keep their previews and usage notes here.',<button className="dcx-primary-button" onClick={() => setModal('component')}><Plus size={15}/> Create component</button>)}{data.components.length ? <div className="dcx-component-list">{data.components.map((item) => <div className="dcx-component-row" key={item.id}><div className="dcx-component-preview"><span>{item.name}</span></div><div><input aria-label="Component name" value={item.name} onChange={(event) => update({ components: data.components.map((v) => v.id === item.id ? { ...v, name: event.target.value } : v) })}/><input aria-label="Component description" value={item.description} onChange={(event) => update({ components: data.components.map((v) => v.id === item.id ? { ...v, description: event.target.value } : v) })}/></div><button aria-label="Delete component" onClick={() => update({ components: data.components.filter((v) => v.id !== item.id) })}><Trash2 size={14}/></button></div>)}</div> : <EmptyState title="No components yet" description="Create reusable components for your creative work." action={<button className="dcx-primary-button" onClick={() => setModal('component')}><Plus size={15}/> Create component</button>}/>}</div>;
    else if (section === 'assets') content = <div className="dcx-system-section">{sectionHeader('Assets','Gather logos, icons and imagery from your source files, or upload them here.',<button className="dcx-primary-button" onClick={() => assetInput.current?.click()}><Upload size={15}/> Upload asset</button>)}{data.assets.length ? <div className="dcx-asset-grid">{data.assets.map((item) => <div className="dcx-asset-card" key={item.id}>{item.kind.startsWith('image/') || item.dataUrl.startsWith('data:image') ? <img src={item.dataUrl} alt={item.name}/> : <FileText size={22}/>}<span>{item.name}</span><button aria-label="Delete asset" onClick={() => update({ assets: data.assets.filter((v) => v.id !== item.id) })}><Trash2 size={13}/></button></div>)}</div> : <EmptyState title="No assets yet" description="Upload logos, photography, and other brand resources." action={<button className="dcx-primary-button" onClick={() => assetInput.current?.click()}><Upload size={15}/> Upload asset</button>}/>}</div>;
    else content = <div className="dcx-system-section">{sectionHeader('Files','Files attached to this design system.')}{data.files.length || data.assets.length || data.typography.some((item) => item.fontData) ? <div className="dcx-files-list">{[...data.files, ...data.assets, ...data.typography.filter((item) => item.fontData).map((item) => ({ id: item.id, name: item.family, kind: 'font', size: 0, dataUrl: '' }))].map((item) => <div className="dcx-file-row" key={item.id}><FileText size={16}/><span>{item.name}</span><small>{item.kind}</small></div>)}</div> : <EmptyState title="No files yet" description="Uploaded fonts and assets will appear here."/>}</div>;
    return content;
  };
  const content = <div className="dcx-system-document dcx-system-stock">
    <div className="dcx-system-mobile-nav" ref={pickerRef}>
      <button type="button" className="dcx-picker-btn" aria-haspopup="menu" aria-expanded={pickerOpen} onClick={() => setPickerOpen(!pickerOpen)}>{sections.find(([id]) => id === section)?.[2]}<span>{sections.find(([id]) => id === section)?.[1]}</span><small>{sections.findIndex(([id]) => id === section) + 1} of {sections.length}</small></button>
      {pickerOpen ? <div className="dcx-picker-pop" role="menu">
        <label className="dcx-system-search"><Search size={14}/><input aria-label="Search design system sections" placeholder="Search" value={sectionSearch} onChange={(e) => setSectionSearch(e.target.value)}/></label>
        {sections.filter(([, label]) => label.toLowerCase().includes(sectionSearch.toLowerCase().trim())).map(([id, label, icon]) => <button key={id} type="button" role="menuitem" className={'dcx-picker-item' + (section === id ? ' active' : '')} onClick={() => { scrollToSection(id); setPickerOpen(false); setSectionSearch(''); }}>{icon}<span>{label}</span></button>)}
      </div> : null}
    </div>
    {sections.map(([id])=><section key={id} id={'dcx-system-section-'+id} data-system-section={id} className="dcx-system-scroll-section">{renderSection(id)}</section>)}
  </div>;
  const fontFaces = data.typography.filter((item) => item.fontData).map((item) => '@font-face{font-family:"' + item.family.replace(/['"\\]/g, '') + '";src:url("' + item.fontData + '");font-display:swap;}').join('');
  return <>
    {fontFaces ? <style>{fontFaces}</style> : null}
    <DesignWorkspaceFrame snapshot={snapshotFor(artifact)} leading={leading} commands={commands} documentActions={documentActions} explorer={explorer} assistant={assistant} assistantOpen={assistantOpen} onAssistantOpenChange={onAssistantOpenChange} assistantDock={assistantDock} onAssistantDockChange={onAssistantDockChange} stageLabel="Design system editor" className="dcx-shared-frame dcx-system-frame">
      <div ref={systemStageRef} className="dcx-system-stage">{content}</div>
    </DesignWorkspaceFrame>
    <input ref={fontInput} hidden type="file" accept=".woff,.woff2,.ttf,.otf,font/*" onChange={(event) => { handleFont(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    <input ref={assetInput} hidden type="file" accept="image/*,.svg,.pdf" onChange={(event) => { handleAsset(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    <input ref={importInput} hidden type="file" accept=".json,application/json" onChange={(event) => { importTokens(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    <input ref={brandInput} hidden type="file" accept="image/*,.svg,.pdf,.woff,.woff2,.ttf,.otf,.json" onChange={(event) => { handleBrandFile(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    {importMessage ? <div className="dcx-toast" role="status">{importMessage}<button onClick={() => setImportMessage('')}><X size={13}/></button></div> : null}
    {modal ? <TokenDialog type={modal} groups={Array.from(new Set(data.colors.map(item=>item.group||'Palette')))} fonts={data.typography.map(item=>item.family)} initialGroup={modal==='layout'?layoutTokenGroup:undefined} onClose={() => setModal(null)} onCreate={createToken}/> : null}
  </>;
}
function AgentSamBuildEditor({ artifact, leading, documentActions, assistant, assistantOpen, onAssistantOpenChange, assistantDock, onAssistantDockChange, onOpenCode }: {
  artifact: CreativeArtifact;
  leading?: ReactNode;
  documentActions?: ReactNode;
  assistant?: ReactNode;
  assistantOpen?: boolean;
  onAssistantOpenChange?: (open: boolean) => void;
  assistantDock?: 'left' | 'right';
  onAssistantDockChange?: (dock: 'left' | 'right') => void;
  onOpenCode?: (context?: AskContext) => void;
  onMoveArtifact?: (artifact: CreativeArtifact) => void;
  onRefreshArtifact?: (artifact: CreativeArtifact) => void;
  onManagePermissions?: (artifact: CreativeArtifact) => void;
  onGiveFeedback?: (artifact: CreativeArtifact) => void;
}) {
  return <DesignWorkspaceFrame
    snapshot={snapshotFor(artifact, { id: artifact.id, kind: 'agent-build-workspace' })}
    leading={leading}
    documentActions={documentActions}
    assistant={assistant}
    assistantOpen={assistantOpen}
    onAssistantOpenChange={onAssistantOpenChange}
    assistantDock={assistantDock}
    onAssistantDockChange={onAssistantDockChange}
    stageLabel="AgentSam Code workspace"
    className="dcx-shared-frame dcx-build-frame"
  >
    <div className="dcx-build-stage">
      <div className="dcx-build-intro">
        <span className="dcx-build-mark"><Code2 size={21}/></span>
        <p className="dcx-section-label">EXISTING WORK IDE</p>
        <h1>Continue in AgentSam Code</h1>
        <p>This saved workspace is preserved. Project files, the IDE, terminal and AgentSam execution now live together in the existing Work surface.</p>
        <div className="dcx-build-capabilities">
          <span>Project files</span><span>IDE and terminal</span><span>Shared conversation</span>
        </div>
        {onOpenCode ? <button type="button" className="dcx-primary-button" onClick={() => onOpenCode({ artifactId: artifact.id, artifactType: artifact.type, title: artifact.name, codeFiles: isCodeDocument(artifact.data)?artifact.data.files:undefined })}>Continue with AgentSam <Code2 size={14}/></button> : <p className="dcx-build-host-note" role="status">Code editing runs in AgentSam Work. Open Design Canvas inside Work to continue this saved code workspace.</p>}
      </div>
    </div>
  </DesignWorkspaceFrame>;
}

function ArtifactPreviewSurface({ width, height, background, objects }: {
  width: number; height: number; background: string; objects: CreativeObject[];
}) {
  return <div className="dcx-artifact-preview-stage" aria-hidden="true" inert>
    <EditableSurface
      width={width}
      height={height}
      background={background}
      objects={objects.slice(0, 48)}
      selectedId=""
      onSelect={() => undefined}
      onChange={() => undefined}
      className="dcx-artifact-preview-surface"
    />
  </div>;
}

function ArtifactPreview({ artifact }: { artifact: CreativeArtifact }) {
  if (artifact.type === 'slides') {
    const slides = (artifact.data as SlidesDocument).slides || [];
    const visible = slides.slice(0, 4);
    return visible.length ? <div className={'dcx-artifact-preview-slides' + (visible.length === 1 ? ' is-single' : '')} aria-hidden="true">
      {visible.map((slide) => <div className="dcx-artifact-preview-slide" key={slide.id}>
        <ArtifactPreviewSurface
          width={1200}
          height={675}
          background={slide.backgroundImage ? 'url("' + (safeWidgetMediaUrl(slide.backgroundImage) || '') + '") center / cover no-repeat' : slide.background}
          objects={slide.objects || []}
        />
      </div>)}
      {slides.length > visible.length ? <span className="dcx-artifact-preview-more">+{slides.length - visible.length}</span> : null}
    </div> : <div className="dcx-artifact-preview-empty"><Presentation size={26}/><span>{artifact.name}</span></div>;
  }

  if (artifact.type === 'design' || artifact.type === 'whiteboard') {
    const board = (artifact.data as DesignDocument).artboards?.[0];
    return board ? <ArtifactPreviewSurface
      width={Math.max(1, board.width || 1200)}
      height={Math.max(1, board.height || 900)}
      background={board.background || '#ffffff'}
      objects={board.objects || []}
    /> : <div className="dcx-artifact-preview-empty"><Shapes size={27}/><span>Empty {artifact.type === 'whiteboard' ? 'board' : 'design'}</span></div>;
  }

  if (artifact.type === 'page' || artifact.type === 'document') {
    const data = artifact.data as PageDocument | TextDocument;
    return <div className="dcx-structured-preview" aria-hidden="true">
      <div className="dcx-structured-preview-paper">
        <span className="dcx-structured-preview-kicker">{artifact.type === 'page' ? 'PAGE' : 'DOCUMENT'}</span>
        <strong>{data.title || artifact.name}</strong>
        {data.subtitle ? <small>{data.subtitle}</small> : null}
        <div className="dcx-structured-preview-blocks">
          {(data.blocks || []).slice(0, 4).map((block) => {
            if (block.type === 'heading') return <b key={block.id}>{block.text}</b>;
            if (block.type === 'paragraph') return <p key={block.id}>{block.text}</p>;
            if (block.type === 'task_list') return <div className="dcx-structured-preview-list" key={block.id}>{block.items.slice(0, 2).map((item) => <span key={item.id}><i/>{item.text}</span>)}</div>;
            if (block.type === 'bullet_list') return <div className="dcx-structured-preview-list" key={block.id}>{block.items.slice(0, 2).map((item, index) => <span key={index}><i/>{item}</span>)}</div>;
            if (block.type === 'callout') return <aside key={block.id}>{block.text}</aside>;
            return <hr key={block.id}/>;
          })}
        </div>
      </div>
    </div>;
  }

  if (artifact.type === 'spreadsheet') {
    const data = artifact.data as SpreadsheetDocument;
    const sheet = data.sheets?.find((item) => item.id === data.activeSheetId) || data.sheets?.[0];
    const columns = sheet?.columns?.slice(0, 4) || [];
    const rows = sheet?.rows?.slice(0, 3) || [];
    return <div className="dcx-spreadsheet-preview" aria-hidden="true">
      <div className="dcx-spreadsheet-preview-title">{sheet?.name || artifact.name}</div>
      <table><thead><tr>{columns.map((column) => <th key={column.id}>{column.label}</th>)}</tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id}>{columns.map((column) => <td key={column.id}>{row.cells?.[column.id] || ''}</td>)}</tr>)}</tbody>
      </table>
    </div>;
  }

  if (artifact.type === 'system') {
    const system = artifact.data as DesignSystemDocument;
    const colors = system.colors || [];
    const typography = system.typography || [];
    const layout = system.layout || { breakpoints: [], gridColumns: [], containerWidths: [] };
    const layoutCount = layout.breakpoints.length + layout.gridColumns.length + layout.containerWidths.length;
    const tokenCount = colors.length + typography.length + (system.spacing || []).length + (system.radii || []).length + (system.shadows || []).length + (system.components || []).length + layoutCount;
    return <div className="dcx-system-preview-cover" aria-hidden="true">
      <div className="dcx-system-preview-top"><span>DESIGN SYSTEM</span><span>{tokenCount} TOKENS</span></div>
      <strong className="dcx-system-preview-title">{artifact.name}</strong>
      <div className="dcx-system-preview-grid">
        <div className="dcx-system-preview-panel dcx-system-preview-color-panel"><span>COLOR</span>{colors.length ? <div>{colors.slice(0, 6).map((item) => <i key={item.id} style={{ '--dcx-system-swatch-color': item.value } as CSSProperties}/>)}</div> : <small>Palette pending</small>}</div>
        <div className="dcx-system-preview-panel dcx-system-preview-type-panel"><span>TYPE</span>{typography[0] ? <><strong style={{ fontFamily: typography[0].family, fontWeight: typography[0].weight }}>Aa</strong><small>{typography[0].role}</small></> : <small>Roles pending</small>}</div>
        <div className="dcx-system-preview-panel dcx-system-preview-layout-panel"><span>LAYOUT</span>{layoutCount ? <div>{layout.breakpoints.slice(0, 2).map((item) => <i key={item.id}>{item.name}</i>)}{layout.gridColumns.slice(0, 2).map((item) => <i key={item.id}>{item.value} col</i>)}</div> : <small>Rules pending</small>}</div>
      </div>
    </div>;
  }

  if (artifact.type === 'code') {
    const code = artifact.data as CodeDocument;
    const file = code.files.find((item) => item.id === code.activeFileId) || code.files[0];
    const lines = (file?.content || '').split('\n').slice(0, 5);
    return <div className="dcx-code-preview-content" aria-hidden="true">
      <div className="dcx-code-preview-tab"><Code2 size={11}/>{file?.name || 'Workspace'}</div>
      <pre>{lines.length ? lines.join('\n') : 'Start with an existing project'}</pre>
    </div>;
  }

  return <div className="dcx-artifact-preview-empty"><FileText size={26}/><span>{artifact.name}</span></div>;
}

function ArtifactCard({ artifact, onOpen, onRename, onDuplicate, onDelete, onTogglePin }: {
  artifact: CreativeArtifact; onOpen: () => void; onRename: () => void; onDuplicate: () => void; onDelete: () => void; onTogglePin: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const typeLabel = getCreativeKind(artifact.type).cardLabel;
  return <article className="dcx-artifact-card">
    <button className="dcx-artifact-open" onClick={onOpen} aria-label={'Open ' + artifact.name}>
      <div className={'dcx-artifact-preview ' + artifact.type}>
        <ArtifactPreview artifact={artifact}/>
      </div>
      <div className="dcx-artifact-meta"><div><strong>{artifact.name}</strong><small>{typeLabel} · Edited {formatDate(artifact.updatedAt)}</small></div>{artifact.pinned ? <Star size={14} className="dcx-pinned-mark" fill="currentColor"/> : null}{artifact.shared ? <Share2 size={13} className="dcx-shared-mark"/> : null}</div>
    </button>
    <button className="dcx-card-menu-trigger" aria-label="Artifact actions" aria-expanded={menu} onClick={() => setMenu(!menu)}><MoreHorizontal size={16}/></button>
    {menu ? <div className="dcx-card-menu"><button onClick={() => { onTogglePin(); setMenu(false); }}><Star size={14}/>{artifact.pinned ? 'Remove from pinned' : 'Pin'}</button><button onClick={() => { onRename(); setMenu(false); }}><FileText size={14}/> Rename</button><button onClick={() => { onDuplicate(); setMenu(false); }}><Copy size={14}/> Duplicate</button><button onClick={() => { onDelete(); setMenu(false); }}><Trash2 size={14}/> Delete</button></div> : null}
  </article>;
}

export function DesignCanvasApp({ onAskAgentSam, onOpenWorkflowChat, canvasTools, assistant, assistantOpen: controlledAssistantOpen, onAssistantOpenChange, assistantDock, onAssistantDockChange, initialArtifacts, initialWorkspace, initialName, initialTemplateId, initialTemplateEditId, initialActiveId, initialReferenceBoardId, initialRoute, workflowPreview = false, workflowPreviewEmpty = false, onArtifactsChange, onActiveArtifactChange, onOpenCode, onMoveArtifact, onRefreshArtifact, onManagePermissions, onGiveFeedback, onToggleOutputs, outputsOpen = false, onSaveStatusChange, onShareArtifact, onSaveToLibrary, embedded = false }: DesignCanvasAppProps) {
  const [initialState] = useState(() => {
    const loaded = normalizeArtifacts(initialArtifacts ?? (embedded && !onArtifactsChange ? [] : readArtifacts()));
    if (initialReferenceBoardId) return { artifacts: loaded, activeId: '', route: 'references' as const };
    if (initialRoute === 'workflows') return { artifacts: loaded, activeId: '', route: 'workflows' as const };
    const selected = initialActiveId ? loaded.find((item) => item.id === initialActiveId) : undefined;
    if (selected) return { artifacts: loaded, activeId: selected.id, route: 'editor' as const };
    if (initialWorkspace) {
      if (initialWorkspace === 'slides' && initialName === 'Brand Guidelines') return { artifacts: loaded, activeId: '', route: 'gallery' as const };
      const artifact = makeArtifact(initialWorkspace, initialName || getCreativeKind(initialWorkspace).defaultName);
      return { artifacts: [artifact, ...loaded], activeId: artifact.id, route: 'editor' as const };
    }
    return { artifacts: loaded, activeId: '', route: initialRoute === 'brands' ? 'brands' as const : 'gallery' as const };
  });
  const [artifacts, setArtifacts] = useState<CreativeArtifact[]>(initialState.artifacts);
  useEffect(() => {
    if (!initialArtifacts?.length) return;
    const hydrated = normalizeArtifacts(initialArtifacts);
    setArtifacts((current) => mergeHydratedArtifacts(current, hydrated));
  }, [initialArtifacts]);
  const remoteStore = embedded && !onArtifactsChange;
  const [remoteReady, setRemoteReady] = useState(!remoteStore);
  const remoteRecordsRef = useRef<Map<string, CreativeStorageRecord>>(new Map());
  const remoteSnapshotsRef = useRef<Map<string, string>>(new Map());
  const remoteSyncQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [activeId, setActiveId] = useState(initialState.activeId);
  const [route, setRoute] = useState<'gallery' | 'editor' | 'references' | 'brands' | 'workflows'>(initialState.route);
  const [tab, setTab] = useState<'all' | 'pinned' | 'yours' | 'shared'>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [query, setQuery] = useState('');
  const [filterType, setFilterType] = useState<'all' | CreativeType>('all');
  const [filterOpen, setFilterOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [deleteId, setDeleteId] = useState('');
  const [renameId, setRenameId] = useState('');
  const [renameValue, setRenameValue] = useState('');
  const [storageError, setStorageError] = useState(false);
  const [brandDraftsOpen,setBrandDraftsOpen]=useState(false);
  const [studioTemplates, setStudioTemplates] = useState<StudioTemplate[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [templatesLoaded, setTemplatesLoaded] = useState(false);
  const [templatesError, setTemplatesError] = useState('');
  const [templateBusyId, setTemplateBusyId] = useState('');
  const [templateActionError, setTemplateActionError] = useState('');
  const [templateInitialCategory, setTemplateInitialCategory] = useState<TemplateCategory>(initialRoute === 'references' ? 'code' : initialRoute === 'automations' ? 'automations' : 'for-you');
  const [galleryTemplates,setGalleryTemplates]=useState(initialRoute === 'automations' || initialRoute === 'templates');
  const [initialWorkflowDraft, setInitialWorkflowDraft] = useState<Awaited<ReturnType<typeof createWorkflowFromTemplate>> | null>(null);
  const [returnToAutomationTemplates, setReturnToAutomationTemplates] = useState(false);
  const openingLocalTemplate = useRef(false);
  const initialTemplateHandled = useRef<string | null>(null);
  const initialTemplateEditHandled = useRef<string | null>(null);
  const [templateEditSession, setTemplateEditSession] = useState<TemplateEditSession | null>(null);
  const [templateSaveState, setTemplateSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [templateSaveError, setTemplateSaveError] = useState('');
  const [saveAsTemplateOpen, setSaveAsTemplateOpen] = useState(false);
  const [managedTemplate, setManagedTemplate] = useState<StudioTemplate | null>(null);
  const [managedTitle, setManagedTitle] = useState('');
  const [managedDescription, setManagedDescription] = useState('');
  const [manageError, setManageError] = useState('');
  const [manageSaving, setManageSaving] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const returnToManagedTemplateBrowser = useRef(false);
  const [saveAsTemplateTitle, setSaveAsTemplateTitle] = useState('');
  const [saveAsTemplatePack, setSaveAsTemplatePack] = useState('Custom templates');
  const [saveAsTemplateDescription, setSaveAsTemplateDescription] = useState('');
  const [saveAsTemplateCategory, setSaveAsTemplateCategory] = useState('custom');
  const [templatePromptEditorOpen, setTemplatePromptEditorOpen] = useState(false);
  const [templatePromptPayload, setTemplatePromptPayload] = useState<StudioTemplatePayload | null>(null);
  const [templatePromptSaving, setTemplatePromptSaving] = useState(false);
  const bundledWorkflowTemplates = typeof location !== 'undefined' && ['localhost','127.0.0.1','[::1]'].includes(location.hostname) && location.port !== '4178'
    ? localWorkflowTemplates : [];
  const openWorkflowLibrary = () => {
    setInitialWorkflowDraft(null);
    setReturnToAutomationTemplates(false);

    setRoute('workflows');
  };
  const [templateBrowserOpen, setTemplateBrowserOpen] = useState(initialState.route === 'gallery' && (initialRoute === 'references' || (initialWorkspace === 'slides' && initialName === 'Brand Guidelines')));
  const [referenceBoardId, setReferenceBoardId] = useState<string | undefined>(initialReferenceBoardId);
  const [pendingSourceTemplate, setPendingSourceTemplate] = useState<SourceTemplateRecord | null>(null);
  const [pendingImageTemplate, setPendingImageTemplate] = useState<StudioTemplate | null>(null);
  const [pendingImagePrompt, setPendingImagePrompt] = useState('');
  const [integrationNotice, setIntegrationNotice] = useState('');
  const presentationImportInput = useRef<HTMLInputElement>(null);
  const presentationUploadInput = useRef<HTMLInputElement>(null);
  const templateReferenceInput = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [railOpen, setRailOpen] = useState(true);
  const [internalAssistantOpen, setInternalAssistantOpen] = useState(true);
  const [storageInfoOpen, setStorageInfoOpen] = useState(false);
  const effectiveAssistantOpen = controlledAssistantOpen ?? internalAssistantOpen;
  const updateAssistantOpen = (open: boolean) => {
    setInternalAssistantOpen(open);
    onAssistantOpenChange?.(open);
  };
  const active = artifacts.find((item) => item.id === activeId);
  useEffect(() => {
    const controller = new AbortController();
    setTemplatesLoading(true);
    setTemplatesLoaded(false);
    setTemplatesError('');
    fetch('/api/work/cad/catalog?app=design-canvas', { credentials: 'same-origin', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Template catalog could not be loaded (' + response.status + ').');
        const body = await response.json() as { items?: StudioTemplate[] };
        const supported = (body.items || []).filter((item) => ['page_template', 'document_template', 'spreadsheet_template', 'sheet_template', 'presentation_template', 'slide_template', 'image_generation_template','image_template','code_template','source_html_template','design_template','design_system_template','whiteboard_template','automation_template'].includes(item.kind));
        setStudioTemplates(supported);
      })
      .catch((error) => { if (error?.name !== 'AbortError') setTemplatesError(error instanceof Error ? error.message : 'Template catalog could not be loaded.'); })
      .finally(() => { if (!controller.signal.aborted) { setTemplatesLoading(false); setTemplatesLoaded(true); } });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!remoteStore) { setRemoteReady(true); return; }
    let cancelled = false;
    setRemoteReady(false);
    loadCreativeArtifacts().then((loaded) => {
      if (cancelled) return;
      remoteRecordsRef.current = loaded.records;
      remoteSnapshotsRef.current = new Map([...loaded.records].map(([id, record]) => [id, record.snapshot]));
      const merged = new Map<string, CreativeArtifact>();
      for (const artifact of initialState.artifacts) merged.set(artifact.id, artifact);
      for (const artifact of loaded.artifacts) merged.set(artifact.id, artifact);
      setArtifacts(normalizeArtifacts([...merged.values()]));
      setStorageError(false);
      setRemoteReady(true);
      onSaveStatusChange?.('saved');
    }).catch((error) => {
      if (cancelled) return;
      setStorageError(true);
      setIntegrationNotice('Your saved creative workspace could not be loaded: ' + (error instanceof Error ? error.message : 'storage unavailable'));
      onSaveStatusChange?.('error');
    });
    return () => { cancelled = true; };
  }, [remoteStore]);
  useEffect(() => {
    const sync = () => setFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  const toggleFullscreen = async () => {
    if (document.fullscreenElement === rootRef.current) {
      await document.exitFullscreen();
      return;
    }
    if (fullscreen) {
      setFullscreen(false);
      return;
    }
    try {
      await rootRef.current?.requestFullscreen();
    } catch {
      setFullscreen(true);
    }
  };
  useEffect(() => {
    if (templateEditSession) return;
    onActiveArtifactChange?.(active?.id || null, active || null);
  }, [active?.id, active?.name, active?.type, onActiveArtifactChange, templateEditSession?.template.id]);
  useEffect(() => {
    if (templateEditSession) {
      onSaveStatusChange?.(templateSaveState === 'error' ? 'error' : 'saved');
      return;
    }
    if (onArtifactsChange) {
      onArtifactsChange(artifacts);
      return;
    }
    if (remoteStore) {
      if (!remoteReady) return;
      const snapshot = [...artifacts];
      const timer = window.setTimeout(() => {
        remoteSyncQueueRef.current = remoteSyncQueueRef.current.then(async () => {
          const activeIds = new Set(snapshot.map((item) => item.id));
          for (const [id, record] of [...remoteRecordsRef.current]) {
            if (activeIds.has(id)) continue;
            await archiveCreativeArtifact(id, record);
            remoteRecordsRef.current.delete(id);
            remoteSnapshotsRef.current.delete(id);
          }
          for (const artifact of snapshot) {
            const serialized = JSON.stringify(artifact);
            if (remoteSnapshotsRef.current.get(artifact.id) === serialized) continue;
            const record = await persistCreativeArtifact(artifact, remoteRecordsRef.current.get(artifact.id));
            remoteRecordsRef.current.set(artifact.id, record);
            remoteSnapshotsRef.current.set(artifact.id, serialized);
          }
          setStorageError(false);
          onSaveStatusChange?.('saved');
        }).catch((error) => {
          setStorageError(true);
          setIntegrationNotice('Creative changes could not be saved: ' + (error instanceof Error ? error.message : 'storage unavailable'));
          onSaveStatusChange?.('error');
        });
      }, 350);
      return () => window.clearTimeout(timer);
    }
    const saved = writeArtifacts(artifacts);
    setStorageError(!saved);
    onSaveStatusChange?.(saved ? 'saved' : 'error');
  }, [artifacts, onArtifactsChange, onSaveStatusChange, remoteStore, remoteReady, templateEditSession?.template.id, templateSaveState]);
  const visible = useMemo(() => artifacts.filter((item) => {
    const matchesTab = tab === 'pinned' ? Boolean(item.pinned) : tab === 'shared' ? Boolean(item.shared) : tab === 'yours' ? !item.shared : true;
    const matchesType = filterType === 'all' || item.type === filterType;
    const haystack = [item.name, item.type, item.workspace || ''].join(' ').toLowerCase();
    return matchesTab && matchesType && (!query || haystack.includes(query.toLowerCase()));
  }).sort((a,b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt.localeCompare(a.updatedAt)), [artifacts, tab, filterType, query]);
  const create = (artifact: CreativeArtifact) => { setArtifacts((items) => [artifact, ...items]); setActiveId(artifact.id); setRoute('editor'); };
  const openTemplateBrowser = () => { setTemplateInitialCategory('for-you'); setTemplateActionError(''); setTemplateBrowserOpen(true); };
  const openSourceTemplates = () => { setTemplateBrowserOpen(false); setRoute('references'); };
  const selectCreation = (type: CreativeType) => {
    if (getCreativeKind(type).launch === 'work-ide') {
      setTemplateBrowserOpen(false);
      if (onOpenCode) onOpenCode();
      else setIntegrationNotice('Code workspaces run in AgentSam Work. Open Design Canvas inside Work to start a code session.');

      return;
    }
    setTemplateBrowserOpen(false);
    setIntegrationNotice('');
    create(makeArtifact(type));

  };
  const importPresentationFile = async (file?: File) => {
    if (!file) return;
    setTemplateActionError('');
    try {
      const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
      const rawData = parsed.type === 'slides' ? parsed.data : parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
      const sourceSlides = rawData && typeof rawData === 'object' ? (rawData as { slides?: unknown }).slides : undefined;
      if (!Array.isArray(sourceSlides) || !sourceSlides.length || sourceSlides.some((item) => !item || typeof item !== 'object' || !Array.isArray((item as { objects?: unknown }).objects))) {
        throw new Error('This file is not a valid AgentSam Slides document. Import a Design Canvas JSON export.');
      }
      const slides = JSON.parse(JSON.stringify(sourceSlides)) as Slide[];
      for (const slide of slides) {
        slide.id = makeId('slide');
        slide.comments = Array.isArray(slide.comments) ? slide.comments : [];
        for (const object of slide.objects) object.id = makeId('object');
      }
      const name = file.name.replace(/\.json$/i, '').trim() || 'Imported presentation';
      setTemplateBrowserOpen(false);
      create(makeArtifact('slides', name, { slides }));
    } catch (error) {
      setTemplateActionError(error instanceof Error ? error.message : 'The presentation file could not be imported.');
      setTemplateBrowserOpen(true);
    }
  };
  const uploadImageToMedia = async (file: File): Promise<string> => {
    const supportedImage = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'].includes(file.type);
    if (!supportedImage || file.size > 10 * 1024 * 1024) throw new Error('Choose a JPEG, PNG, WebP, GIF or AVIF image up to 10 MB.');
    const form = new FormData();
    form.append('files', file);
    form.append('folder', 'images');
    form.append('alt_text', file.name);
    const response = await fetch('/api/admin/media?provider=cloudflare', { method: 'POST', credentials: 'same-origin', body: form });
    const result = await response.json() as { ok?: boolean; error?: string; assets?: Array<{ url?: string; delivery_url?: string }> };
    if (!response.ok || !result.ok) throw new Error(result.error || `Media upload failed (${response.status}).`);
    const src = safeWidgetMediaUrl(result.assets?.[0]?.url || result.assets?.[0]?.delivery_url || '');
    if (!src) throw new Error('The media service did not return a safe image delivery URL.');
    return src;
  };

  const uploadPresentationImage = async (file?: File) => {
    if (!file) return;
    setTemplateActionError('');
    try {
      const src = await uploadImageToMedia(file);
      const slide = makeSlidePreset('Title');
      slide.name = file.name.replace(/\.[^.]+$/, '') || 'Image';
      slide.objects.push({ id: makeId('object'), type: 'image', name: file.name, x: 84, y: 414, w: 1032, h: 180, src, imageFit: 'contain' });
      setTemplateBrowserOpen(false);
      create(makeArtifact('slides', slide.name, { slides: [slide] }));
    } catch (error) {
      setTemplateActionError(error instanceof Error ? error.message : 'The image could not be added to a presentation.');
      setTemplateBrowserOpen(true);
    }
  };
  const uploadTemplateReference = async (file?: File) => {
    if (!file || !pendingImageTemplate) return;
    setTemplateActionError('');
    try {
      const referenceUrl = await uploadImageToMedia(file);
      if (!onAskAgentSam) throw new Error('The shared AgentSam composer is unavailable in this surface.');
      onAskAgentSam({ artifactType: 'design', title: pendingImageTemplate.title, comment: 'Use the saved image-generation template “' + pendingImageTemplate.title + '” (catalog item ' + pendingImageTemplate.id + '). Prompt: ' + pendingImagePrompt + ' Reference image URL: ' + referenceUrl });
      setPendingImageTemplate(null);
      setPendingImagePrompt('');
      setTemplateBrowserOpen(false);
    } catch (error) {
      setTemplateActionError(error instanceof Error ? error.message : 'The reference image could not be uploaded.');
      setTemplateBrowserOpen(true);
    }
  };

  const applyStudioTemplate = async (template: StudioTemplate, intent: 'use' | 'edit' = 'use'): Promise<boolean> => {
    setTemplateActionError('');
    if (template.localWorkflowTemplateId) {
      if (intent === 'edit') {
        setTemplateActionError('This workflow starter is edited in the Workflow Builder after it is created.');
        return false;
      }
      if (openingLocalTemplate.current) return false;
      openingLocalTemplate.current = true;
      setTemplateBusyId(template.id);
      try {
        const draft = await createWorkflowFromTemplate(template.localWorkflowTemplateId);
        setInitialWorkflowDraft(draft);
        setReturnToAutomationTemplates(true);
        setTemplateBrowserOpen(false);
        setRoute('workflows');
        return true;
      } catch (error) {
        setTemplateActionError(error instanceof Error ? error.message : 'The workflow draft could not be created.');
        return false;
      } finally {
        openingLocalTemplate.current = false;
        setTemplateBusyId('');
      }
    }
    if (template.kind === 'source_reference') {
      if (intent === 'edit') {
        setTemplateActionError('This source reference is opened in the Source Library. Save an editable copy to Studio Templates to manage it as a reusable template.');
        return false;
      }
      const boardId = sourceTemplates.find(item => item.id === template.id)?.specs?.sourceBoardId;
      if (typeof boardId !== 'string') { setTemplateActionError('This source reference is unavailable.'); return false; }
      setPendingSourceTemplate(null);
      setReferenceBoardId(boardId);
      setTemplateBrowserOpen(false);
      setRoute('references');
      return true;
    }
    if (!template.payloadUrl) { setTemplateActionError('This template has no registered R2 payload.'); return false; }
    setTemplateBusyId(template.id);
    try {
      const response = await fetch(template.payloadUrl, { credentials: 'same-origin' });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({})) as { error?: string; message?: string };
        const reason = detail.message || detail.error || `HTTP ${response.status}`;
        if (response.status === 403) throw new Error(`The saved template payload is not authorized (${reason}). Check its registered Cloudflare R2 connection.`);
        throw new Error(`The saved template could not be loaded (${reason}).`);
      }
      const payload = await response.json() as StudioTemplatePayload;
      if (intent === 'edit' && !template.canEdit) {
        if (!template.canMakeCopy) throw new Error('This template cannot be copied into an editable account-owned version.');
        const copyResponse = await fetch('/api/work/cad/catalog', {
          method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sourceTemplateId: template.id, app: template.app || 'design-canvas', kind: template.kind,
            title: template.title, packTitle: template.pack || 'My templates', category: template.category || 'custom',
            description: template.description, useCase: template.useCase, payload,
            specs: template.specs || {}, tags: template.tags || [], compatibleApps: template.compatibleApps || ['design-canvas'],
          }),
        });
        const copyBody = await copyResponse.json().catch(() => ({})) as { ok?: boolean; error?: string; item?: StudioTemplate };
        if (!copyResponse.ok || copyBody.ok === false || !copyBody.item?.payloadHash) {
          throw new Error(copyBody.error || 'The editable template copy could not be created (' + copyResponse.status + ').');
        }
        template = copyBody.item;
        setStudioTemplates(items => [template, ...items.filter(item => item.id !== template.id)]);
      }
      if (template.kind === 'source_html_template') {
        const data = payload.data as { html?: unknown; notes?: unknown; annotations?: unknown; sourceBoardId?: unknown } | undefined;
        if (!data || typeof data.html !== 'string' || !data.html.trim()) throw new Error('The saved source template does not contain editable HTML.');
        if (intent === 'edit') {
          const payloadHash = template.payloadHash || response.headers.get('etag')?.replace(/^"|"$/g, '') || '';
          if (!payloadHash) throw new Error('The source template has no catalog revision hash. Reload it before editing.');
          setPendingSourceTemplate({
            id: template.id, title: template.title, version: Number(template.version) || 1, payloadHash,
            html: data.html,
            notes: isRecord(data.notes) ? data.notes as Record<string, string> : {},
            annotations: isRecord(data.annotations) ? data.annotations as SourceTemplateRecord['annotations'] : {},
            sourceBoardId: typeof data.sourceBoardId === 'string' ? data.sourceBoardId : undefined,
          });
          setReferenceBoardId(undefined);
          setTemplateBrowserOpen(false);
          setRoute('references');
          return true;
        }
        const file = { id: makeId('file'), name: 'index.html', language: 'html' as const, content: data.html };
        if (onOpenCode) {
          onOpenCode({ artifactId: template.id, artifactType: 'code', title: template.title, codeFiles: [file] });
          setTemplateBrowserOpen(false);
          setGalleryTemplates(false);
          return true;
        }
        throw new Error('AgentSam Code is not available in this workspace.');
      }
      const makeTemplateArtifact = (type: CreativeType, data: unknown, reidentify: boolean) => {
        const value = reidentify ? reidentifyCreativeData(data) : JSON.parse(JSON.stringify(data));
        const artifact = makeArtifact(type, template.title, value);
        artifact.templateRef = {
          id: template.id,
          version: Number(template.version) || 1,
          resourceKind: template.kind,
          packSlug: template.packSlug || null,
          packTitle: template.pack || null,
        };
        if (intent === 'edit') {
          const payloadHash = template.payloadHash || response.headers.get('etag')?.replace(/^"|"$/g, '') || '';
          if (!payloadHash) throw new Error('The template catalog did not return a revision hash. Reload the template before editing it.');
          setTemplateEditSession({ template, payload, payloadHash, artifactId: artifact.id, preserveArtifactOnExit: false });
          setTemplateSaveState('saved');
          setTemplateSaveError('');
        }
        create(artifact);
        setTemplateBrowserOpen(false);
        return true;
      };

      if (template.kind === 'automation_template') {
        const workflowId = String(template.specs?.workflow_id || '');
        const workflow = (payload.workflows || []).find(item => item && String(item.id || '') === workflowId);
        if (!workflowId || !workflow) throw new Error('The automation workflow is missing from its registered workflow collection.');
        if (intent === 'edit') throw new Error('Automation templates are edited in the Workflow Builder. Open a working copy there to change its steps and connections.');
        if (!onAskAgentSam) throw new Error('The shared AgentSam composer is unavailable in this surface.');
        const workflowJson = JSON.stringify(workflow, null, 2);
        const comment = [
          'Use this saved PrimeTech automation product from the shared Studio Templates catalog.',
          `Collection: Responsive Interface QA Suite (${String(template.specs?.collection_slug || 'responsive-interface-qa-suite')}).`,
          `Product: ${template.title} · ${String(template.specs?.product_slug || workflowId)} · product id ${String(template.specs?.product_id || 'unavailable')}.`,
          `Workflow ID: ${workflowId}.`,
          `Runner: ${String(template.specs?.runner_package || '@inneranimalmedia/primetech-procedures')}@${String(template.specs?.runner_version || '2.6.21')} · ${String(template.specs?.runner_procedure || 'primetech.visual-qa.responsive')}.`,
          'This is deterministic Playwright browser automation; do not invoke an image model. Use targetPreset "agentsam" unless the user chooses another target. Ask for a base URL or approved storage-state file only if the selected preset does not supply the required context.',
          'Never execute OAuth, publish, payment, destructive or external sync actions without explicit operator approval. Steps marked requiresOperator are intentionally not auto-clicked.',
          'Workflow definition:', workflowJson,
        ].join('\n\n');
        onAskAgentSam({ artifactType: 'automation', title: template.title, comment });
        setTemplateBrowserOpen(false);
        return true;
      }
      if (template.kind === 'image_generation_template' || template.kind === 'image_template') {
        const prompt = typeof payload.prompt === 'string' ? payload.prompt : '';
        if (!prompt.trim()) throw new Error('The saved prompt is empty.');
        if (intent === 'edit') {
          setPendingImageTemplate(template);
          setPendingImagePrompt(prompt);
          setTemplatePromptPayload(payload);
          setTemplateBrowserOpen(false);
          setTemplatePromptEditorOpen(true);
          return true;
        }
        if (!onAskAgentSam) throw new Error('The shared AgentSam composer is unavailable in this surface.');
        if (String(template.specs?.reference_input || '') === 'required-upload') {
          setPendingImageTemplate(template);
          setPendingImagePrompt(prompt);
          templateReferenceInput.current?.click();
          return false;
        }
        onAskAgentSam({ artifactType: 'design', title: template.title, comment: 'Use the saved image-generation template “' + template.title + '” (catalog item ' + template.id + '). Prompt: ' + prompt });
        setTemplateBrowserOpen(false);
        return true;
      }
      if (template.kind === 'page_template' || template.kind === 'page') {
        if (payload.type !== 'page' || !isPageDocument(payload.data)) throw new Error('The saved Page template does not contain valid editable Page blocks.');
        return makeTemplateArtifact('page', payload.data, intent === 'use');
      }
      if (template.kind === 'document_template') {
        if (payload.type !== 'document' || !isTextDocument(payload.data)) throw new Error('The saved Document template does not contain valid editable document blocks.');
        const artifactData = intent === 'use' ? reidentifyCreativeData(payload.data) : JSON.parse(JSON.stringify(payload.data));
        const artifact = makeArtifact('document', template.title, artifactData);
        const documentProfile = template.specs?.document_profile;
        artifact.templateRef = {
          id: template.id, version: Number(template.version) || 1, resourceKind: template.kind,
          packSlug: template.packSlug || null, packTitle: template.pack || null,
          ...(isCreativeDocumentProfile(documentProfile) ? { documentProfile } : {}),
        };
        if (intent === 'edit') {
          const payloadHash = template.payloadHash || response.headers.get('etag')?.replace(/^"|"$/g, '') || '';
          if (!payloadHash) throw new Error('The template catalog did not return a revision hash. Reload the template before editing it.');
          setTemplateEditSession({ template, payload, payloadHash, artifactId: artifact.id, preserveArtifactOnExit: false });
          setTemplateSaveState('saved');
          setTemplateSaveError('');
        }
        create(artifact);
        setTemplateBrowserOpen(false);
        return true;
      }
      if (template.kind === 'design_template' || template.kind === 'whiteboard_template') {
        const data = payload.data as DesignDocument | undefined;
        if (!data || !Array.isArray(data.artboards)) throw new Error('The saved Design template does not contain editable artboards.');
        return makeTemplateArtifact(template.kind === 'whiteboard_template' ? 'whiteboard' : 'design', data, intent === 'use');
      }
      if (template.kind === 'design_system_template') {
        const data = payload.data as DesignSystemDocument | undefined;
        if (!data || !Array.isArray(data.colors) || !Array.isArray(data.typography) || !Array.isArray(data.components)) {
          throw new Error('The saved Design System template does not contain editable tokens and components.');
        }
        return makeTemplateArtifact('system', data, intent === 'use');
      }
      if (template.kind === 'code_template') {
        if (payload.type !== 'code' || !isCodeDocument(payload.data)) throw new Error('The saved Code & UI template does not contain a valid editable CodeDocument.');
        const codeDocument = reidentifyCreativeData(payload.data) as CodeDocument;
        const artifact = makeArtifact('code', template.title, codeDocument);
        if (onOpenCode) {
          onOpenCode({ artifactId: intent === 'edit' ? template.id : artifact.id, artifactType: 'code', title: artifact.name, codeFiles: codeDocument.files });
          setTemplateBrowserOpen(false);
          setGalleryTemplates(false);
          return true;
        }
        setTemplateBrowserOpen(false);
        setGalleryTemplates(false);
        setIntegrationNotice('Code templates open in AgentSam Work. Open Design Canvas inside Work to start a code session.');
        return true;
      }
      if (template.kind === 'spreadsheet_template' || template.kind === 'sheet_template') {
        if (payload.type !== 'spreadsheet' || !isSpreadsheetDocument(payload.data)) throw new Error('The saved Spreadsheet template does not contain valid editable sheets.');
        return makeTemplateArtifact('spreadsheet', payload.data, intent === 'use');
      }
      if (template.kind === 'presentation_template' || template.kind === 'slide_template') {
        const data = payload.data as { slides?: Slide[] } | undefined;
        const sourceSlides = Array.isArray(data?.slides) ? data.slides : [];
        if (!sourceSlides.length || sourceSlides.some(slide => !slide || typeof slide.name !== 'string' || !Array.isArray(slide.objects))) {
          throw new Error('The saved template does not contain editable slide data.');
        }
        const slidesData = { slides: JSON.parse(JSON.stringify(sourceSlides)) as Slide[] };
        if (intent === 'use') {
          for (const slide of slidesData.slides) {
            slide.id = makeId('slide');
            slide.comments = Array.isArray(slide.comments) ? slide.comments : [];
            for (const object of slide.objects) object.id = makeId('object');
          }
        }
        if (intent === 'use' && template.kind === 'slide_template' && active?.type === 'slides') {
          const activeIdAtInsert = active.id;
          setArtifacts(items => items.map(item => item.id === activeIdAtInsert && item.type === 'slides'
            ? { ...item, updatedAt: new Date().toISOString(), data: { slides: [...(item.data as SlidesDocument).slides, ...slidesData.slides] } }
            : item));
          setRoute('editor');
          setTemplateBrowserOpen(false);
          return true;
        }
        return makeTemplateArtifact('slides', slidesData, false);
      }
      throw new Error('This template type does not have a compatible editor in Design Canvas.');
    } catch (error) {
      setTemplateActionError(error instanceof Error ? error.message : 'The saved template could not be opened.');
      return false;
    } finally { setTemplateBusyId(''); }
  };
  const openManageTemplate = (template: StudioTemplate) => {
    returnToManagedTemplateBrowser.current = templateBrowserOpen;
    setTemplateBrowserOpen(false);
    setManagedTemplate(template);
    setManagedTitle(template.title);
    setManagedDescription(template.description || '');
    setManageError('');
    setConfirmArchive(false);
  };

  const closeManageTemplate = () => {
    setManagedTemplate(null);
    if (returnToManagedTemplateBrowser.current) setTemplateBrowserOpen(true);
    returnToManagedTemplateBrowser.current = false;
  };

  const manageTemplate = async (archive = false) => {
    if (!managedTemplate?.canManage || !managedTemplate.payloadHash || manageSaving) return;
    setManageSaving(true);
    setManageError('');
    try {
      const response = await fetch('/api/work/cad/catalog/' + encodeURIComponent(managedTemplate.id), {
        method: archive ? 'DELETE' : 'PATCH', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'if-match': '"' + managedTemplate.payloadHash + '"' },
        ...(archive ? {} : { body: JSON.stringify({ title: managedTitle.trim(), description: managedDescription.trim() }) }),
      });
      const body = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; item?: StudioTemplate; archived?: boolean };
      if (!response.ok || body.ok !== true || (archive ? !body.archived : !body.item)) {
        throw new Error(body.error || 'The template could not be updated (' + response.status + ').');
      }
      setStudioTemplates(items => archive ? items.filter(item => item.id !== managedTemplate.id)
        : items.map(item => item.id === managedTemplate.id ? body.item! : item));
      closeManageTemplate();
    } catch (error) {
      setManageError(error instanceof Error ? error.message : 'The template could not be updated.');
    } finally { setManageSaving(false); }
  };

  const saveTemplateRevision = async () => {
    if (!templateEditSession || !active || active.id !== templateEditSession.artifactId) return;
    setTemplateSaveState('saving');
    setTemplateSaveError('');
    const payload: StudioTemplatePayload = {
      ...templateEditSession.payload,
      type: templateEditSession.payload.type || active.type,
      data: JSON.parse(JSON.stringify(active.data)),
    };
    try {
      const response = await fetch('/api/work/cad/catalog/' + encodeURIComponent(templateEditSession.template.id) + '/payload', {
        method: 'PUT', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'if-match': '"' + templateEditSession.payloadHash + '"' },
        body: JSON.stringify({ payload, title: active.name }),
      });
      const body = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; item?: StudioTemplate };
      if (!response.ok || body.ok === false || !body.item?.payloadHash) {
        throw new Error(body.error || 'The template revision could not be saved (' + response.status + ').');
      }
      setStudioTemplates(items => items.map(item => item.id === body.item!.id ? body.item! : item));
      setTemplateEditSession({ template: body.item, payload, payloadHash: body.item.payloadHash || '', artifactId: active.id, preserveArtifactOnExit: templateEditSession.preserveArtifactOnExit });
      setTemplateSaveState('saved');
    } catch (error) {
      setTemplateSaveState('error');
      setTemplateSaveError(error instanceof Error ? error.message : 'The template revision could not be saved.');
    }
  };

  const saveActiveAsTemplate = async () => {
    if (!active) return;
    const kinds: Partial<Record<CreativeType, string>> = {
      page: 'page_template', document: 'document_template', spreadsheet: 'spreadsheet_template',
      slides: 'presentation_template', design: 'design_template', system: 'design_system_template',
      whiteboard: 'whiteboard_template',
    };
    const kind = kinds[active.type];
    if (!kind) {
      setTemplateSaveError('This work type is saved through its own editor and cannot be registered from Design Canvas.');
      setTemplateSaveState('error');
      return;
    }
    setTemplateSaveState('saving');
    setTemplateSaveError('');
    const payload: StudioTemplatePayload = { type: active.type, data: JSON.parse(JSON.stringify(active.data)) };
    try {
      const response = await fetch('/api/work/cad/catalog', {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind, title: saveAsTemplateTitle.trim() || active.name,
          packTitle: saveAsTemplatePack.trim() || 'Custom templates',
          category: saveAsTemplateCategory.trim() || active.type,
          description: saveAsTemplateDescription.trim(),
          useCase: 'Reusable ' + active.type + ' template',
          payload, specs: { source: 'design-canvas', creativeType: active.type },
          tags: [active.type, 'custom'], compatibleApps: ['design-canvas'],
        }),
      });
      const body = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; item?: StudioTemplate };
      if (!response.ok || body.ok === false || !body.item?.payloadHash) {
        throw new Error(body.error || 'The template could not be created (' + response.status + ').');
      }
      setStudioTemplates(items => [body.item!, ...items.filter(item => item.id !== body.item!.id)]);
      setTemplateEditSession({ template: body.item, payload, payloadHash: body.item.payloadHash || '', artifactId: active.id, preserveArtifactOnExit: true });
      setTemplateSaveState('saved');
      setSaveAsTemplateOpen(false);
    } catch (error) {
      setTemplateSaveState('error');
      setTemplateSaveError(error instanceof Error ? error.message : 'The template could not be created.');
    }
  };

  const saveImagePromptTemplate = async () => {
    if (!pendingImageTemplate || !templatePromptPayload || !pendingImageTemplate.payloadHash) return;
    setTemplatePromptSaving(true);
    setTemplateSaveError('');
    const payload = { ...templatePromptPayload, prompt: pendingImagePrompt };
    try {
      const response = await fetch('/api/work/cad/catalog/' + encodeURIComponent(pendingImageTemplate.id) + '/payload', {
        method: 'PUT', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'if-match': '"' + pendingImageTemplate.payloadHash + '"' },
        body: JSON.stringify({ payload }),
      });
      const body = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; item?: StudioTemplate };
      if (!response.ok || body.ok === false || !body.item?.payloadHash) throw new Error(body.error || 'The prompt template could not be saved.');
      setStudioTemplates(items => items.map(item => item.id === body.item!.id ? body.item! : item));
      setPendingImageTemplate(body.item);
      setTemplatePromptPayload(payload);
      setTemplatePromptEditorOpen(false);
    } catch (error) {
      setTemplateSaveError(error instanceof Error ? error.message : 'The prompt template could not be saved.');
    } finally { setTemplatePromptSaving(false); }
  };

  const saveSourceTemplateRevision = async (draft: SourceTemplateDraft & { id: string }): Promise<SourceTemplateRecord> => {
    const current = pendingSourceTemplate;
    if (!current || current.id !== draft.id) throw new Error('The source template is no longer the active catalog item. Reload it before saving.');
    const payload: StudioTemplatePayload = { type: 'source-html', data: { html: draft.html, notes: draft.notes, annotations: draft.annotations, sourceBoardId: draft.sourceBoardId } };
    const response = await fetch('/api/work/cad/catalog/' + encodeURIComponent(current.id) + '/payload', {
      method: 'PUT', credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'if-match': '"' + current.payloadHash + '"' },
      body: JSON.stringify({ payload, title: draft.title }),
    });
    const body = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; item?: StudioTemplate };
    if (!response.ok || body.ok === false || !body.item?.payloadHash) throw new Error(body.error || 'The source template revision could not be saved (' + response.status + ').');
    const saved: SourceTemplateRecord = { ...draft, id: body.item.id, version: Number(body.item.version) || current.version + 1, payloadHash: body.item.payloadHash };
    setPendingSourceTemplate(saved);
    setStudioTemplates(items => items.map(item => item.id === body.item!.id ? body.item! : item));
    return saved;
  };

  const createSourceTemplate = async (draft: SourceTemplateDraft): Promise<SourceTemplateRecord> => {
    const payload: StudioTemplatePayload = { type: 'source-html', data: { html: draft.html, notes: draft.notes, annotations: draft.annotations, sourceBoardId: draft.sourceBoardId } };
    const response = await fetch('/api/work/cad/catalog', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'source_html_template', title: draft.title, packTitle: 'Source Templates', category: 'source',
        description: 'Editable HTML source and design reference', useCase: 'Reusable HTML and visual source template',
        payload, specs: { source: 'design-canvas', renderer: 'source-library', sourceBoardId: draft.sourceBoardId || null },
        tags: ['source', 'html', 'design-canvas'], compatibleApps: ['design-canvas', 'agentsam-code'],
      }),
    });
    const body = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; item?: StudioTemplate };
    if (!response.ok || body.ok === false || !body.item?.payloadHash) throw new Error(body.error || 'The source template could not be created (' + response.status + ').');
    const saved: SourceTemplateRecord = { ...draft, id: body.item.id, version: Number(body.item.version) || 1, payloadHash: body.item.payloadHash };
    setPendingSourceTemplate(saved);
    setStudioTemplates(items => [body.item!, ...items.filter(item => item.id !== body.item!.id)]);
    return saved;
  };

  useEffect(() => {
    if (!initialTemplateEditId || !templatesLoaded || !remoteReady || initialTemplateEditHandled.current === initialTemplateEditId) return;
    initialTemplateEditHandled.current = initialTemplateEditId;
    const template = studioTemplates.find(item => item.id === initialTemplateEditId);
    if (!template) {
      setTemplateActionError('The selected template is not available in the current catalog. Choose another template or refresh the library.');
      setTemplateBrowserOpen(true);
      return;
    }
    void applyStudioTemplate(template, 'edit');
  }, [initialTemplateEditId, templatesLoaded, remoteReady, studioTemplates]);

  useEffect(() => {
    if (!initialTemplateId || !templatesLoaded || !remoteReady || initialTemplateHandled.current === initialTemplateId) return;
    initialTemplateHandled.current = initialTemplateId;
    const template = studioTemplates.find(item => item.id === initialTemplateId);
    if (!template) {
      setTemplateActionError('The selected template is not available in the current catalog. Choose another template or refresh the library.');
      setTemplateBrowserOpen(true);
      return;
    }
    void applyStudioTemplate(template);
  }, [initialTemplateId, templatesLoaded, remoteReady, studioTemplates]);

  const renameArtifact = (id: string) => {
    const item = artifacts.find((value) => value.id === id);
    if (!item) return;
    setRenameId(id); setRenameValue(item.name);
  };
  const duplicate = (item: CreativeArtifact) => {
    const copy = duplicateArtifact(item);
    setArtifacts((items) => [copy, ...items]); setActiveId(copy.id); setRoute('editor');
  };
  const turnInto = (target: CreativeType) => {
    if (!active || target === active.type) return;
    let data: CreativeArtifact['data'];
    if (target === 'slides') {
      if (active.type !== 'design' && active.type !== 'whiteboard') return;
      const source = active.data as DesignDocument;
      const slides: Slide[] = source.artboards.map((board) => ({ id: makeId('slide'), name: board.name, background: board.background, objects: board.objects, notes: '', comments: board.comments || [] }));
      data = { slides: slides.length ? slides : (makeArtifact('slides').data as SlidesDocument).slides };
    } else if (target === 'design' || target === 'whiteboard') {
      if (active.type === 'slides') {
        const source = active.data as SlidesDocument;
        const artboards: Artboard[] = source.slides.map((slide) => ({ id: makeId('artboard'), name: slide.name, width: 1200, height: 675, background: slide.background, objects: slide.objects, comments: slide.comments || [] }));
        data = { artboards: artboards.length ? artboards : (makeArtifact(target).data as DesignDocument).artboards };
      } else if (active.type === 'design' || active.type === 'whiteboard') data = active.data as DesignDocument;
      else return;
    } else return;
    const label = target === 'slides' ? 'Slides' : target === 'whiteboard' ? 'Whiteboard' : 'Design';
    const converted = makeArtifact(target, active.name + ' — ' + label, data);
    converted.workspace = active.workspace;
    create(converted);
  };
  const refreshActive = async () => {
    if (!active) return;
    if (onRefreshArtifact) { onRefreshArtifact(active); return; }
    if (remoteStore) {
      try {
        const loaded = await loadCreativeArtifacts();
        remoteRecordsRef.current = loaded.records;
        remoteSnapshotsRef.current = new Map([...loaded.records].map(([id, record]) => [id, record.snapshot]));
        const saved = loaded.artifacts.find((item) => item.id === active.id);
        if (saved) setArtifacts((items) => items.map((item) => item.id === active.id ? saved : item));
        setStorageError(false);
      } catch (error) {
        setStorageError(true);
        setIntegrationNotice('The saved document could not be refreshed: ' + (error instanceof Error ? error.message : 'storage unavailable'));
      }
      return;
    }
    const saved = readArtifacts().find((item) => item.id === active.id);
    if (saved) setArtifacts((items) => items.map((item) => item.id === active.id ? saved : item));
  };
  const handoffToAgentSam = () => {
    if (!active || !onOpenCode) return;
    onOpenCode({ artifactId: active.id, artifactType: active.type, title: active.name });
  };
  const togglePin = (id: string) => setArtifacts((items) => items.map((item) => item.id === id ? { ...item, pinned: !item.pinned, updatedAt: new Date().toISOString() } : item));
  const deleteArtifact = (id: string) => {
    setArtifacts((items) => items.filter((item) => item.id !== id));
    if (activeId === id) { setActiveId(''); setRoute('gallery'); }
  };
  const updateActive = (data: CreativeArtifact['data']) => {
    if (!active) return;
    setArtifacts((items) => items.map((item) => item.id === active.id ? { ...item, data, updatedAt: new Date().toISOString() } : item));
  };
  const ask = onAskAgentSam && active ? (context: AskContext) => {
    updateAssistantOpen(true);
    onAskAgentSam(context);
  } : undefined;
  const requestDelete = (id: string) => setDeleteId(id);
  const workspaceLabel = active ? getCreativeKind(active.type).label : '';
  const activeCommentCount = active?.type === 'slides'
    ? (active.data as SlidesDocument).slides.reduce((total, item) => total + (item.comments?.length || 0), 0)
    : active?.type === 'design' || active?.type === 'whiteboard'
      ? (active.data as DesignDocument).artboards.reduce((total, item) => total + (item.comments?.length || 0), 0)
      : 0;
  const supportsCanvasComments = active ? getCreativeKind(active.type).supportsCanvasComments : false;
  const canSaveActiveAsTemplate = Boolean(active && ['page','document','spreadsheet','slides','design','system','whiteboard'].includes(active.type) && !templateEditSession);
  const closeActiveEditor = () => {
    if (templateEditSession && !templateEditSession.preserveArtifactOnExit) {
      setArtifacts(items => items.filter(item => item.id !== templateEditSession.artifactId));
    }
    setTemplateEditSession(null);
    setRoute('gallery');
    setActiveId('');
  };
  const leading = active ? (
    <div className="dcx-leading-actions">
      <button className="dcx-back-button dcx-editor-back" type="button" aria-label="Back to all work" onClick={closeActiveEditor}>
        <ArrowLeft size={15}/><span>All work</span><span className="dcx-breadcrumb-separator">/</span><span>{templateEditSession ? 'Template' : workspaceLabel}</span>
      </button>
      <DocumentActionsMenu name={active.name} pinned={active.pinned} currentType={active.type} onRename={() => renameArtifact(active.id)} onDuplicate={() => duplicate(active)} onTogglePin={() => togglePin(active.id)} onExport={() => download(active.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json', active)} onDelete={() => requestDelete(active.id)} onSaveToLibrary={onSaveToLibrary ? () => onSaveToLibrary(active) : undefined} onSaveAsTemplate={canSaveActiveAsTemplate ? () => { setSaveAsTemplateTitle(active.name); setSaveAsTemplatePack(active.templateRef?.packTitle || 'Custom templates'); setSaveAsTemplateCategory(active.type === 'document' ? 'documents' : active.type === 'page' ? 'pages' : active.type === 'slides' ? 'slides' : active.type === 'spreadsheet' ? 'spreadsheets' : 'design'); setSaveAsTemplateDescription(''); setTemplateSaveError(''); setSaveAsTemplateOpen(true); } : undefined} onShare={onShareArtifact ? () => onShareArtifact(active) : undefined} onHandoff={onOpenCode ? handoffToAgentSam : undefined} onTurnInto={active.type === 'slides' || active.type === 'design' || active.type === 'whiteboard' ? turnInto : undefined} onMoveTo={onMoveArtifact ? () => onMoveArtifact(active) : undefined} onRefresh={onArtifactsChange ? (onRefreshArtifact ? refreshActive : undefined) : refreshActive} onStorage={() => setStorageInfoOpen(true)} onPermissions={onManagePermissions ? () => onManagePermissions(active) : undefined} onFeedback={onGiveFeedback ? () => onGiveFeedback(active) : undefined} onClose={closeActiveEditor}/>
    </div>
  ) : undefined;
  const [shareDocumentOpen,setShareDocumentOpen]=useState(false);
  const documentActions = active ? (
    <div className="dcx-topbar-actions">
      {supportsCanvasComments ? <button className="dcx-topbar-icon dcx-topbar-comments" type="button" title={'Comments (' + activeCommentCount + ')'} aria-label={'Comments (' + activeCommentCount + ')'} onClick={() => window.dispatchEvent(new Event('agentsam:design-open-comments'))}><MessageSquare size={16}/><span className="dcx-topbar-comment-count">{activeCommentCount}</span></button> : null}
      {!embedded ? <button className="dcx-topbar-icon" type="button" title={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} onClick={() => void toggleFullscreen()}>
        {fullscreen ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}
      </button> : null}
      {templateEditSession && templateSaveError ? <span className="dcx-template-save-error" role="alert">{templateSaveError}</span> : null}
      {templateEditSession ? <button className="dcx-topbar-icon dcx-template-save" type="button" title={templateSaveError || 'Save a new template revision'} aria-label="Save template" disabled={templateSaveState === 'saving'} onClick={() => void saveTemplateRevision()}>
        <Check size={16}/><span>{templateSaveState === 'saving' ? 'Saving…' : templateSaveState === 'saved' ? 'Save template' : 'Save template'}</span>
      </button> : null}
      {onShareArtifact ? <button className="dcx-topbar-icon" type="button" title="Share document" aria-label="Share document" onClick={() => setShareDocumentOpen(true)}>
        <Share2 size={16}/><span>Share</span>
      </button> : null}
      {shareDocumentOpen && onShareArtifact?<div className="dcx-share-overlay" onClick={()=>setShareDocumentOpen(false)}><section role="dialog" aria-modal="true" aria-label="Share document" className="dcx-share-card" onClick={e=>e.stopPropagation()}><header><strong>Share {active.name}</strong><button aria-label="Close share" onClick={()=>setShareDocumentOpen(false)}><X size={16}/></button></header><p>Share a workspace link with people who already have access. Sharing this link does not change permissions.</p><div className="dcx-share-access"><span aria-hidden="true">⌑</span> Existing workspace access</div><footer><button onClick={()=>{onShareArtifact(active);setShareDocumentOpen(false)}}><Copy size={14}/> Share link</button><button onClick={()=>setShareDocumentOpen(false)}>Done</button></footer></section></div>:null}
      <CreationMenu onOpenTemplates={openTemplateBrowser}/>
      {onToggleOutputs ? <button className="dcx-topbar-icon" type="button" title={outputsOpen ? 'Return to canvas' : 'Show outputs and files'} aria-label={outputsOpen ? 'Return to canvas' : 'Show outputs and files'} aria-pressed={outputsOpen} onClick={onToggleOutputs}>
        {outputsOpen ? <PanelRightClose size={16}/> : <PanelRight size={16}/>}
      </button> : null}

    </div>
  ) : undefined;
  const editorChrome = {
    leading, documentActions, assistant, assistantOpen: effectiveAssistantOpen,
    onAssistantOpenChange: updateAssistantOpen, assistantDock, onAssistantDockChange
  };
  const activeEditor = active ? getCreativeKind(active.type).editor : null;
  const editor = active ? activeEditor === 'page-editor'
    ? <PageEditor key={active.id} artifact={active} onChange={updateActive} onAsk={ask} {...editorChrome}/>
    : activeEditor === 'document-editor'
      ? <DocumentEditor key={active.id} artifact={active} onChange={updateActive} onAsk={ask} {...editorChrome}/>
      : activeEditor === 'spreadsheet-editor'
        ? <SpreadsheetEditor key={active.id} artifact={active} onChange={updateActive} onAsk={ask} {...editorChrome}/>
        : activeEditor === 'slides-editor'
          ? <SlideEditor key={active.id} artifact={active} onChange={updateActive} onAsk={ask} {...editorChrome}/>
          : activeEditor === 'design-system-editor'
            ? <DesignSystemEditor artifact={active} onChange={updateActive} onAsk={ask} {...editorChrome}/>
            : activeEditor === 'work-ide'
              ? <AgentSamBuildEditor artifact={active} leading={leading} documentActions={documentActions} onOpenCode={onOpenCode}/>
              : <DesignEditor artifact={active} onChange={updateActive} onOpenReferences={openSourceTemplates} onAsk={ask} {...editorChrome}/> : null;
  if (route === 'brands') return brandDraftsOpen ? <BrandCanvasApp canvasTools={canvasTools} onExit={() => setBrandDraftsOpen(false)}/> : <PortfolioCatalog onExit={() => setRoute(active ? 'editor' : 'gallery')} onDrafts={()=>setBrandDraftsOpen(true)} references={sourceTemplates} templates={studioTemplates} templatesLoading={templatesLoading} templatesError={templatesError} onTemplate={applyStudioTemplate} templateBusyId={templateBusyId} templateError={templateActionError}/>;
  if (route === 'workflows') return <WorkflowWorkspace canvasTools={canvasTools} initialDraft={initialWorkflowDraft} previewMode={workflowPreview} previewEmpty={workflowPreviewEmpty} onClose={() => {
    if (returnToAutomationTemplates) {
      setTemplateInitialCategory('automations');
      setGalleryTemplates(true);
    }
    setRoute('gallery');
  }} onAsk={onOpenWorkflowChat ?? (onAskAgentSam ? (title,comment) => onAskAgentSam({title,comment,artifactType:'automation'}) : undefined)}/>;
  if (route === 'references') return <SourceLibraryApp onAsk={onAskAgentSam} key={pendingSourceTemplate?.id || referenceBoardId || 'source-library'} initialBoardId={referenceBoardId} initialTemplate={pendingSourceTemplate || undefined} onSaveTemplate={pendingSourceTemplate ? saveSourceTemplateRevision : undefined} onCreateTemplate={createSourceTemplate} assetsBase={embedded ? '/design-canvas/sources' : './sources'} onExit={() => { setPendingSourceTemplate(null); setRoute(active ? 'editor' : 'gallery'); if (!active) { setTemplateInitialCategory('code'); setGalleryTemplates(true); } }}/>;
  return <div ref={rootRef} data-focused-creative={route === 'editor' ? 'true' : undefined} className={'dcx-root' + (embedded ? ' is-embedded' : '') + (route === 'gallery' ? ' is-gallery' : '') + (fullscreen ? ' is-fullscreen' : '')}>
    {route === 'editor' && active && !embedded ? <aside className={'dcx-work-rail' + (railOpen ? '' : ' is-collapsed')} aria-label="Your work">
      <div className="dcx-work-rail-head">
        {railOpen ? <strong>Your work</strong> : null}
        {railOpen ? <button type="button" className="dcx-work-rail-new" title="New or browse all work" aria-label="Browse all work" onClick={closeActiveEditor}><Plus size={15}/></button> : null}
        <button type="button" className="dcx-work-rail-toggle" title={railOpen ? 'Collapse list' : 'Show your work'} aria-label={railOpen ? 'Collapse list' : 'Show your work'} aria-expanded={railOpen} onClick={() => setRailOpen(!railOpen)}>{railOpen ? <PanelRightClose size={15} style={{ transform: 'scaleX(-1)' }}/> : <PanelRight size={15} style={{ transform: 'scaleX(-1)' }}/>}</button>
      </div>
      {railOpen ? <nav className="dcx-work-rail-list">{[...artifacts].sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt))).map((item) => <button key={item.id} type="button" className={'dcx-work-rail-item' + (item.id === activeId ? ' active' : '')} aria-current={item.id === activeId ? 'page' : undefined} onClick={() => { setActiveId(item.id); setRoute('editor'); }}><span>{item.name}</span><small>{getCreativeKind(item.type).cardLabel} · {formatDate(item.updatedAt)}</small></button>)}</nav> : null}
    </aside> : null}
    <main className="dcx-main">
      {route === 'gallery' ? (
        <header className="dcx-appbar">
          <h1 className="dcx-gallery-title">PrimeTech</h1>
          <button className="dcx-gallery-tool" type="button" aria-label="Search" title="Search" onClick={() => setSearchOpen(value => !value)}><Search size={20}/></button>
          <MenuPopover label="Create" align="end" className="dcx-gallery-create-menu" triggerClassName="dcx-gallery-create" trigger={<Plus size={22}/>}>
            {close => <>
              {CREATIVE_KIND_REGISTRY.map((kind) => { const Icon = CREATIVE_KIND_ICONS[kind.icon]; return <MenuAction close={close} key={kind.type} label={kind.createLabel} icon={<Icon size={19}/>} onClick={() => selectCreation(kind.type)}/>; })}
              <MenuAction close={close} label="Brand" icon={<SwatchBook size={19}/>} onClick={()=>setRoute('brands')}/>
              <MenuAction close={close} label="Image" icon={<Image size={19}/>} onClick={()=>{openTemplateBrowser();setTemplateInitialCategory('images');}}/>
              <MenuDivider/>
              <MenuAction close={close} label="Browse templates" icon={<Layers size={19}/>} onClick={()=>{openTemplateBrowser();}}/>
              <MenuDivider/>
              <MenuAction close={close} label="Import presentation" icon={<Upload size={19}/>} onClick={()=>{presentationImportInput.current?.click();}}/>
              <MenuAction close={close} label="Upload image" icon={<Image size={19}/>} onClick={()=>{presentationUploadInput.current?.click();}}/>
            </>}
          </MenuPopover>
        </header>
      ) : null}
      {route === 'gallery' ? <section className="dcx-gallery">
        {searchOpen || query ? <div className="dcx-search is-open dcx-gallery-search-row"><Search size={16}/><input autoFocus value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search your work" aria-label="Search your work"/><button type="button" aria-label="Clear search" onClick={()=>{setQuery('');setSearchOpen(false);}}><X size={16}/></button></div>:null}
        <div className="dcx-library-toolbar">
          <nav className="dcx-library-tabs" role="tablist" aria-label="Work filters">
            {(['all','pinned','yours','shared'] as const).map(value => <button key={value} role="tab" aria-selected={!galleryTemplates && tab === value} className={!galleryTemplates && tab === value ? 'active' : ''} onClick={() => {setGalleryTemplates(false);setTab(value);}}>{value === 'all' ? 'All' : value === 'pinned' ? 'Pinned' : value === 'yours' ? 'Yours' : 'Shared'}</button>)}
          {embedded&&<button type="button" onClick={()=>{setRoute('brands')}}>Brands</button>}
          <button role="tab" aria-selected={galleryTemplates} className={galleryTemplates?"active":""} onClick={()=>setGalleryTemplates(v=>!v)}>Templates</button>
          </nav>
          <div className="dcx-gallery-tools">
          <button className="dcx-gallery-tool" type="button" aria-label="Reference library" title="Reference library" onClick={openSourceTemplates}><Library size={16}/></button>
          <div className="dcx-filter-anchor">
            <button className={'dcx-gallery-tool' + (filterType !== 'all' ? ' active' : '')} title="Filter by type" aria-label="Filter by type" aria-expanded={filterOpen} onClick={() => setFilterOpen(value => !value)}><SlidersHorizontal size={16}/></button>
            {filterOpen ? <div className="dcx-filter-popover" role="group" aria-label="Filter by type">
              {[{value:'all' as const,label:'All types'}, ...CREATIVE_KIND_REGISTRY.map((kind) => ({value:kind.type,label:kind.filterLabel}))].map(option => <button key={option.value} className={filterType === option.value ? 'active' : ''} onClick={() => { setFilterType(option.value); setFilterOpen(false); }}>{option.label}</button>)}
            </div> : null}
          </div>
          <button className="dcx-gallery-tool" type="button" title={viewMode === 'grid' ? 'List view' : 'Grid view'} aria-label={viewMode === 'grid' ? 'List view' : 'Grid view'} aria-pressed={viewMode === 'list'} onClick={() => setViewMode(viewMode === 'grid' ? 'list' : 'grid')}>{viewMode === 'grid' ? <List size={16}/> : <LayoutGrid size={16}/>}</button>
          </div>
        </div>
        {galleryTemplates && !templateBrowserOpen ?       <TemplateBrowserDialog
        open={galleryTemplates} inline
        initialCategory={templateInitialCategory === 'automations' ? 'automations' : 'code'}
        templates={[...studioTemplates.map((template): TemplateBrowserItem => ({
          ...template,
          cover: template.title.trim().toLowerCase() === 'brand guidelines' ? CREATIVE_WIDGET_COVERS['brand-guidelines'] : undefined,
        })), ...bundledWorkflowTemplates, ...sourceTemplates]}
        loading={templatesLoading}
        error={templatesError}
        actionError={templateActionError}
        busyId={templateBusyId}
        onClose={() => { setTemplateBrowserOpen(false); setPendingImageTemplate(null); setPendingImagePrompt(''); }}
        onSelectTemplate={applyStudioTemplate}
        onEditTemplate={template => applyStudioTemplate(template, 'edit')}
        onManageTemplate={openManageTemplate}
      /> : null}
        <section className="dcx-create-section" hidden={galleryTemplates}>
          <div className="dcx-section-label">Make something new</div>
          <div className="dcx-create-grid">
            <button className="dcx-create-tile design" onClick={() => selectCreation('design')}><img src={designCover} alt=""/><span>Design</span></button>
            <button className="dcx-create-tile slides" onClick={() => selectCreation('slides')}><img src={slidesCover} alt=""/><span>Slides</span></button>
            <button className="dcx-create-tile code" onClick={() => selectCreation('code')}><img src={codeCover} alt=""/><span>Create in Code</span></button>
            <button className="dcx-create-tile system" onClick={() => selectCreation('system')}><img src={systemCover} alt=""/><span>Design System</span></button>
            <button className="dcx-create-tile brand" onClick={() => setRoute('brands')}><img src={CREATIVE_WIDGET_COVERS.brand} alt=""/><span>Brand</span></button>
            <button className="dcx-create-tile workflows" onClick={openWorkflowLibrary}><img src={CREATIVE_WIDGET_COVERS.workflows} alt=""/><span>Workflows</span></button>
            <button className="dcx-create-tile whiteboard" onClick={() => selectCreation('whiteboard')}><img src={whiteboardCover} alt=""/><span>Whiteboard <i>Beta</i></span></button>
          </div>
        </section>
        <section className="dcx-artifacts-section" aria-label="Saved work" hidden={galleryTemplates}><h2 className="dcx-gallery-section-title">{tab==='all'?'Recent':tab==='pinned'?'Pinned':tab==='shared'?'Shared with you':'Your work'}</h2>
          {visible.length ? <div className={'dcx-artifact-grid' + (viewMode === 'list' ? ' is-list' : '')}>{visible.map((item) => <ArtifactCard key={item.id} artifact={item} onOpen={() => { if (item.type === 'code') { if (onOpenCode && isCodeDocument(item.data)) onOpenCode({ artifactId: item.id, artifactType: 'code', title: item.name, codeFiles: item.data.files }); else setIntegrationNotice('Code workspaces run in AgentSam Work. Open Design Canvas inside Work to start a code session.'); return; } setActiveId(item.id); setRoute('editor'); }} onRename={() => renameArtifact(item.id)} onDuplicate={() => duplicate(item)} onTogglePin={() => togglePin(item.id)} onDelete={() => requestDelete(item.id)}/>)}</div> : <EmptyState title={query ? 'No matching work' : tab === 'pinned' ? 'Nothing pinned yet' : tab === 'shared' ? 'Nothing shared with you yet' : 'Your work will appear here'} description={query ? 'Try another search or clear the type filter.' : tab === 'pinned' ? 'Pin a document from its actions menu to find it here.' : tab === 'shared' ? 'Documents shared with you will appear here.' : 'Create a Page, Document, Spreadsheet, presentation, design system or whiteboard, or open Code to work in an existing project.'}/>}
        </section>
        {storageError ? <div className="dcx-storage-warning" role="status">{remoteStore ? 'Changes could not be saved to your AgentSam workspace.' : 'Changes could not be saved in this browser.'}</div> : null}
        {integrationNotice ? <div className="dcx-toast" role="status">{integrationNotice}<button type="button" aria-label="Dismiss message" onClick={() => setIntegrationNotice('')}><X size={13}/></button></div> : null}
        {filterOpen ? <button className="dcx-filter-dismiss" aria-label="Close filters" onClick={() => setFilterOpen(false)}/> : null}
      </section> : active && editor ? <section className="dcx-editor-view">{editor}</section> : null}
      {storageInfoOpen && active ? <div className="dcx-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setStorageInfoOpen(false); }}><div className="dcx-modal" role="dialog" aria-modal="true" aria-labelledby="dcx-storage-title"><div className="dcx-modal-heading"><strong id="dcx-storage-title">Document storage</strong><button type="button" aria-label="Close storage details" onClick={() => setStorageInfoOpen(false)}><X size={16}/></button></div><p>{onArtifactsChange ? 'This document is stored in your AgentSam Creative Workspace and synchronized through the host artifact service.' : 'This document is stored in this browser’s local Design Canvas workspace.'}</p>{onArtifactsChange ? <Field label="Persistence"><input readOnly value="AgentSam Creative Workspace"/></Field> : <Field label="Storage key"><input readOnly value={STORAGE_KEY}/></Field>}<Field label="Document"><input readOnly value={active.name}/></Field><Field label="Artifact ID"><input readOnly value={active.id}/></Field><Field label="Approximate record size"><input readOnly value={(JSON.stringify(active).length).toLocaleString() + ' characters'}/></Field><div className="dcx-modal-actions"><button type="button" className="dcx-secondary-button" onClick={() => setStorageInfoOpen(false)}>Close</button><button type="button" className="dcx-primary-button" onClick={() => { download(active.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json', active); setStorageInfoOpen(false); }}>Export backup</button></div></div></div> : null}
      {renameId ? <div className="dcx-modal-backdrop"><form className="dcx-modal" onSubmit={(event) => { event.preventDefault(); setArtifacts((items) => items.map((item) => item.id === renameId ? { ...item, name: renameValue, updatedAt: new Date().toISOString() } : item)); setRenameId(''); }}><div className="dcx-modal-heading"><strong>Rename</strong><button type="button" onClick={() => setRenameId('')}><X size={16}/></button></div><Field label="Name"><input value={renameValue} onChange={(event) => setRenameValue(event.target.value)} autoFocus/></Field><div className="dcx-modal-actions"><button type="button" className="dcx-secondary-button" onClick={() => setRenameId('')}>Cancel</button><button className="dcx-primary-button">Save</button></div></form></div> : null}
      <input ref={presentationImportInput} hidden type="file" accept=".json,application/json" onChange={(event) => { void importPresentationFile(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }}/>
      <input ref={presentationUploadInput} hidden type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" onChange={(event) => { void uploadPresentationImage(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }}/>
      <input ref={templateReferenceInput} hidden type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" onChange={(event) => { void uploadTemplateReference(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }}/>
      <TemplateBrowserDialog
        open={templateBrowserOpen}
        initialCategory={templateInitialCategory}
        templates={[...studioTemplates.map((template): TemplateBrowserItem => ({
          ...template,
          cover: template.title.trim().toLowerCase() === 'brand guidelines' ? CREATIVE_WIDGET_COVERS['brand-guidelines'] : undefined,
        })), ...bundledWorkflowTemplates, ...sourceTemplates]}
        loading={templatesLoading}
        error={templatesError}
        actionError={templateActionError}
        busyId={templateBusyId}
        onClose={() => { setTemplateBrowserOpen(false); setPendingImageTemplate(null); setPendingImagePrompt(''); }}
        onSelectTemplate={applyStudioTemplate}
        onEditTemplate={template => applyStudioTemplate(template, 'edit')}
        onManageTemplate={openManageTemplate}
      />
      {managedTemplate ? <div className="dcx-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !manageSaving) closeManageTemplate(); }}>
        <form className="dcx-modal" role="dialog" aria-modal="true" aria-labelledby="dcx-manage-template-title" onSubmit={event => { event.preventDefault(); void manageTemplate(); }}>
          <div className="dcx-modal-heading"><strong id="dcx-manage-template-title">Manage template</strong><button type="button" aria-label="Close" disabled={manageSaving} onClick={closeManageTemplate}><X size={16}/></button></div>
          <Field label="Template name"><input required maxLength={160} value={managedTitle} onChange={event => setManagedTitle(event.target.value)}/></Field>
          <Field label="Description"><textarea rows={3} maxLength={1000} value={managedDescription} onChange={event => setManagedDescription(event.target.value)}/></Field>
          {manageError ? <p role="alert">{manageError}</p> : null}
          {confirmArchive ? <p role="status">Archive this template from the catalog? Existing work created from it is retained.</p> : null}
          <div className="dcx-modal-actions">
            <button type="button" className="dcx-secondary-button" disabled={manageSaving} onClick={() => confirmArchive ? void manageTemplate(true) : setConfirmArchive(true)}>{confirmArchive ? 'Confirm archive' : 'Archive template'}</button>
            <button type="submit" className="dcx-primary-button" disabled={manageSaving || !managedTitle.trim()}>{manageSaving ? 'Saving…' : 'Save changes'}</button>
          </div>
        </form>
      </div> : null}
      {saveAsTemplateOpen && active ? <div className="dcx-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setSaveAsTemplateOpen(false); }}>
        <form className="dcx-modal" role="dialog" aria-modal="true" aria-labelledby="dcx-save-template-title" onSubmit={event => { event.preventDefault(); void saveActiveAsTemplate(); }}>
          <div className="dcx-modal-heading"><strong id="dcx-save-template-title">Save as reusable template</strong><button type="button" aria-label="Close" onClick={() => setSaveAsTemplateOpen(false)}><X size={16}/></button></div>
          <p>Save this editable {getCreativeKind(active.type).label.toLowerCase()} to the shared Studio Templates catalog. It will be available to use and revise from the template gallery.</p>
          <Field label="Template name"><input required maxLength={160} value={saveAsTemplateTitle} onChange={event => setSaveAsTemplateTitle(event.target.value)}/></Field>
          <Field label="Collection"><input maxLength={120} value={saveAsTemplatePack} onChange={event => setSaveAsTemplatePack(event.target.value)}/></Field>
          <Field label="Category"><input maxLength={80} value={saveAsTemplateCategory} onChange={event => setSaveAsTemplateCategory(event.target.value)}/></Field>
          <Field label="Description"><textarea rows={3} maxLength={1000} value={saveAsTemplateDescription} onChange={event => setSaveAsTemplateDescription(event.target.value)} placeholder="What is this template for?"/></Field>
          {templateSaveError ? <p role="alert">{templateSaveError}</p> : null}
          <div className="dcx-modal-actions"><button type="button" className="dcx-secondary-button" onClick={() => setSaveAsTemplateOpen(false)}>Cancel</button><button type="submit" className="dcx-primary-button" disabled={templateSaveState === 'saving' || !saveAsTemplateTitle.trim()}>{templateSaveState === 'saving' ? 'Saving…' : 'Save template'}</button></div>
        </form>
      </div> : null}
      {templatePromptEditorOpen && pendingImageTemplate ? <div className="dcx-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setTemplatePromptEditorOpen(false); }}>
        <form className="dcx-modal" role="dialog" aria-modal="true" aria-labelledby="dcx-prompt-template-title" onSubmit={event => { event.preventDefault(); void saveImagePromptTemplate(); }}>
          <div className="dcx-modal-heading"><strong id="dcx-prompt-template-title">Edit prompt template</strong><button type="button" aria-label="Close" onClick={() => setTemplatePromptEditorOpen(false)}><X size={16}/></button></div>
          <Field label="Prompt"><textarea rows={12} value={pendingImagePrompt} onChange={event => setPendingImagePrompt(event.target.value)}/></Field>
          {templateSaveError ? <p role="alert">{templateSaveError}</p> : null}
          <div className="dcx-modal-actions"><button type="button" className="dcx-secondary-button" onClick={() => setTemplatePromptEditorOpen(false)}>Cancel</button><button type="submit" className="dcx-primary-button" disabled={templatePromptSaving || !pendingImagePrompt.trim()}>{templatePromptSaving ? 'Saving…' : 'Save prompt'}</button></div>
        </form>
      </div> : null}
      {deleteId ? (
        <div className="dcx-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setDeleteId(''); }}>
          <div className="dcx-modal" role="alertdialog" aria-modal="true" aria-labelledby="dcx-delete-title" aria-describedby="dcx-delete-description">
            <div className="dcx-modal-heading">
              <strong id="dcx-delete-title">Delete document?</strong>
              <button type="button" aria-label="Close confirmation" onClick={() => setDeleteId('')}><X size={16}/></button>
            </div>
            <p id="dcx-delete-description">“{artifacts.find(item => item.id === deleteId)?.name || 'This document'}” will be removed from this workspace. This cannot be undone.</p>
            <div className="dcx-modal-actions">
              <button type="button" className="dcx-secondary-button" onClick={() => setDeleteId('')}>Cancel</button>
              <button type="button" className="dcx-danger-button" onClick={() => { deleteArtifact(deleteId); setDeleteId(''); }}>Delete document</button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  </div>;
}
