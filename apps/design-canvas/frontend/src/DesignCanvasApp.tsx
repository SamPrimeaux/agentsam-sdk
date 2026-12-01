import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  ArrowLeft, ArrowRight, BarChart3, Bold, Check, ChevronDown, Circle, Code2, Copy, Download, FileText,
  FolderOpen, Grid3X3, Hand, Image, Layers, LayoutGrid, Library, Menu, MessageSquare,
  Maximize2, Minimize2, PanelRight, PanelRightClose, MoreHorizontal, MousePointer2, Palette, PenTool, Play, Plus, Presentation, List, Star,
  Redo2, Search, Share2, Shapes, SlidersHorizontal, Square, StickyNote, SwatchBook, Table2, Trash2, Type,
  Undo2, Upload, X, ZoomIn, ZoomOut, Ruler, Component, FileUp, Settings2, Sparkles
} from 'lucide-react';
import { DesignSplitShell as DesignWorkspaceFrame, ShellExtrasContext } from './DesignSplitShell';
import { AgentCursor } from './agent/AgentCursor';
import { SlideFormatPanel, SlideCommentsPanel } from './slides/SlidePanels';
import { DesignSystemPage, SYSTEM_NAV, type SystemSectionId } from './system/DesignSystemPage';
import { DataEditor } from './data/DataEditor';
import type { DataDocument } from './data/data-model';
import { agentActivity } from './agent/agent-activity';
import { StudioChatPane, FloatingComposer, useStudioChat } from './StudioChatPane';
import bundledSystems from './design-systems.generated.json';
import sourceDocs from './source-documents.generated.json';
import { safeWidgetMediaUrl } from '@inneranimalmedia/agentsam-workbench/widgets';
import type { DesignWorkspaceSnapshot } from '@inneranimalmedia/agentsam-contracts';
import type { DesignCanvasAgentContext } from './creative-model';
import { sanitizeInlineSvg } from './svg';
export type { DesignCanvasAgentContext } from './creative-model';
import { SourceLibraryApp } from './SourceLibraryApp';
import { useUserTemplates, saveArtifactAsTemplate, templateFromFile, type UserTemplate } from './user-templates-store';
import { DesignRightPanel, type PanelTab } from './components/DesignRightPanel';
import { useDesignHistory, entryFromHash } from './design-history';
import sourceManifest from '../public/sources/manifest.json';
import { BrandCanvasApp } from './BrandCanvasApp';
import {
  Artboard, AssetToken, CodeDocument, ColorToken, CreativeArtifact, CreativeObject, CreativeType, CreativeComment, ChartType,
  DesignDocument, DesignSystemDocument, PageDocument, TextDocument, SpreadsheetDocument, ScaleToken, ShadowToken, Slide, SlidesDocument,
  TypeToken, artifactHasImages, contrastRatio, duplicateArtifact, makeArtifact, makeId, makeSlidePreset, reorderSlides,
  normalizeArtifacts, readArtifacts, writeArtifacts, STORAGE_KEY, isPageDocument, isTextDocument, isSpreadsheetDocument, isCodeDocument, reidentifyCreativeData
} from './creative-model';
import { ArtboardMenu, CreationMenu, DocumentActionsMenu, InsertMenu, PresentMenu, SlideInsertToolbar, SlideLayoutMenu, ViewMenu, ZoomControls, MenuPopover, MenuAction, MenuDivider, type ShapeKind } from './components/EditorMenus';
import { SelectionFormattingToolbar } from './components/SelectionFormattingToolbar';
import { useCanvasZoom } from './components/canvas-zoom';
import '@inneranimalmedia/agentsam-workbench/design/design-workspace.css';
import './design-canvas.css';
import './design-canvas-clean.css';
import { CREATIVE_WIDGET_COVERS } from '@inneranimalmedia/agentsam-workbench/creative-covers';
import { TemplateBrowserDialog, type TemplateBrowserItem, type TemplateCategory } from './components/TemplateBrowserDialog';
import { TemplateGallery } from './components/TemplateGallery';
import { snapshotTemplates } from './studio-templates-snapshot';
import { PageEditor,  SpreadsheetEditor } from './components/StructuredEditors';
import { DocumentEditor } from './components/DocsEditor';
import { PrimeMark } from './brand/PrimeMark';
import { StarterIcon } from './brand/StarterIcon';
import { primeIconUrl } from './brand/primetech-brand';
import { loadCreativeArtifacts, persistCreativeArtifact, archiveCreativeArtifact, type CreativeStorageRecord } from './creative-artifact-store';

const slidesCover=CREATIVE_WIDGET_COVERS.slides,designCover=CREATIVE_WIDGET_COVERS.design,codeCover=CREATIVE_WIDGET_COVERS['design-in-code'],systemCover=CREATIVE_WIDGET_COVERS['design-system'],whiteboardCover=CREATIVE_WIDGET_COVERS.whiteboard;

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
  /** Existing agentsam-workbench conversation surface. The host owns its thread and composer. */
  assistant?: ReactNode;
  assistantOpen?: boolean;
  onAssistantOpenChange?: (open: boolean) => void;
  assistantDock?: 'left' | 'right';
  onAssistantDockChange?: (dock: 'left' | 'right') => void;
  initialArtifacts?: CreativeArtifact[];
  initialWorkspace?: CreativeType;
  initialName?: string;
  initialActiveId?: string;
  initialRoute?: 'gallery' | 'references' | 'brands';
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
  /** `hosted` persists through the PrimeTech backend (or any host implementing /api/work/canvases); `local` keeps documents in this browser. */
  storage?: 'local' | 'hosted';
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
type StudioTemplatePayload = { type?: string; prompt?: string; data?: unknown; workflows?: Array<Record<string, unknown>>; collection?: Record<string, unknown> };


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
function ToolBar({ onAsk, active, onChange, includeChart = false, includeTable = false, includeMedia = false, includeDesignTools = false, includeWhiteboardTools = false }: { onAsk?: () => void; active: Tool; onChange: (tool: Tool) => void; includeChart?: boolean; includeTable?: boolean; includeMedia?: boolean; includeDesignTools?: boolean; includeWhiteboardTools?: boolean }) {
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
  return <div className="dcx-floating-toolbar" role="toolbar" aria-label="Editing tools">{tools.map((tool) => <button key={tool.id} className={active === tool.id ? 'active' : ''} title={tool.label} aria-label={tool.label} aria-pressed={active === tool.id} onClick={() => onChange(tool.id)}>{tool.icon}</button>)}{onAsk ? <><span className="dcx-toolbar-sep"/><button type="button" className="dcx-toolbar-ask" onClick={onAsk}>Ask AgentSam</button></> : null}</div>;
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

function SlideInspector({ slide, selected, commentsOpen, onSlide, onObject, onAddComment, onToggleComments, onUploadImage, onUploadSvg, onUploadBackground, onGenerateBackground, onAsk, onAlign }: {
  slide: Slide; selected?: CreativeObject; commentsOpen: boolean;
  onSlide: (patch: Partial<Slide>) => void; onObject: (patch: Partial<CreativeObject>) => void;
  onAddComment: (text: string) => void; onToggleComments: () => void; onUploadImage: () => void; onUploadSvg: () => void; onUploadBackground: () => void;
  onGenerateBackground?: () => void; onAsk?: () => void; onAlign: (alignment: AlignCommand) => void;
}) {
  const [comment, setComment] = useState('');
  const [commentQuery, setCommentQuery] = useState('');
  const commentInputRef = useRef<HTMLTextAreaElement>(null);
  const [svgDraft, setSvgDraft] = useState(selected?.type === 'svg' ? selected.svgMarkup || '' : '');
  const [svgError, setSvgError] = useState('');
  useEffect(() => {
    setSvgDraft(selected?.type === 'svg' ? selected.svgMarkup || '' : '');
    setSvgError('');
  }, [selected?.id, selected?.svgMarkup]);
  if (commentsOpen) {
    const visibleComments = slide.comments.filter((item) => !commentQuery || item.text.toLowerCase().includes(commentQuery.toLowerCase()));
    return <div className="dcx-inspector-content">
      <div className="dcx-inspector-heading dcx-comments-heading"><Tooltip label="Close comments"><button onClick={onToggleComments} aria-label="Close comments"><X size={17}/></button></Tooltip><strong>Comments ({slide.comments.length})</strong><Tooltip label="Add comment"><button className="dcx-comment-add" onClick={() => commentInputRef.current?.focus()} aria-label="Add comment"><Plus size={18}/></button></Tooltip></div>
      <div className="dcx-comment-search"><Search size={14}/><input value={commentQuery} onChange={(event) => setCommentQuery(event.target.value)} placeholder="Search comments"/></div>
      {visibleComments.length ? <div className="dcx-comment-list">{visibleComments.map((item) => <div className="dcx-comment" key={item.id}><p>{item.text}</p><small>{item.targetId ? 'Attached to selected object' : 'Slide comment'} · {formatDate(item.createdAt)}</small></div>)}</div> : <EmptyState title={slide.comments.length ? 'No matching comments' : 'No comments yet'} description={slide.comments.length ? 'Try another search.' : 'Add a comment to start a conversation on this slide.'} icon={<MessageSquare size={18}/>} />}
      <form className="dcx-comment-entry" onSubmit={(event) => { event.preventDefault(); if (comment.trim()) { onAddComment(comment.trim()); setComment(''); } }}><div className="dcx-comment-target">{slide.name}{selected ? ' › ' + (selected.name || selected.type) : ''}</div><div className="dcx-comment-composer"><textarea ref={commentInputRef} aria-label="Add a comment" value={comment} onChange={(event) => setComment(event.target.value)} placeholder="Add a comment" rows={2}/><div className="dcx-comment-actions"><Tooltip label="Send comment"><button className="dcx-comment-submit" type="submit" aria-label="Add comment" disabled={!comment.trim()}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5m-6 6 6-6 6 6"/></svg></button></Tooltip></div></div></form>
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
        {onAsk ? <button className="dcx-inline-action" onClick={onAsk}><Sparkles size={13}/> Ask AgentSam to refine this SVG</button> : null}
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
  const [notesOpen, setNotesOpen] = useState(true);
  const [printing, setPrinting] = useState(false);
  const [designSystemMenu, setDesignSystemMenu] = useState(false);
  const [overview, setOverview] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches);
  const [present, setPresent] = useState(false);
  const [presentIndex, setPresentIndex] = useState(0);
  const [presentNotes, setPresentNotes] = useState(false);
  const [explorerTab, setExplorerTab] = useState<'slides' | 'layers'>('slides');
  const [draggedSlideId, setDraggedSlideId] = useState('');
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [panel, setPanel] = useState<'comments' | 'format'>('comments');
  const [panelOpen, setPanelOpen] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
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
  useEffect(() => { if (selectedId) { setPanel('format'); setPanelOpen(true); } }, [selectedId]);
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
  const duplicateSlide = (id: string) => {
    const index = doc.slides.findIndex((item) => item.id === id);
    if (index < 0) return;
    const source = doc.slides[index];
    const copy: Slide = { ...source, id: makeId('slide'), name: source.name + ' copy', objects: source.objects.map((object) => ({ ...object, id: makeId('object') })), comments: [] };
    const slides = [...doc.slides]; slides.splice(index + 1, 0, copy);
    updateDoc({ ...doc, slides }); setSlideId(copy.id); setSelectedId('');
  };
  const deleteSlide = (id: string) => {
    if (doc.slides.length <= 1) return;
    const index = doc.slides.findIndex((item) => item.id === id);
    const slides = doc.slides.filter((item) => item.id !== id);
    updateDoc({ ...doc, slides });
    if (slideId === id) setSlideId(slides[Math.max(0, index - 1)].id);
    setSelectedId('');
  };
  const systems = useMemo(() => readArtifacts().filter((item) => item.type === 'system'), [designSystemMenu]);
  const applySystem = (system: CreativeArtifact) => {
    const data = system.data as DesignSystemDocument;
    const firstGroup = data.colors[0]?.group;
    const pool = data.colors.filter((item) => item.group === firstGroup);
    const pick = (...names: string[]) => { for (const name of names) { const hit = pool.find((item) => item.name.toLowerCase() === name); if (hit) return hit.value; } return ''; };
    const background = pick('bg', 'background', 'surface-page', 'canvas', 'surface');
    const textColor = pick('text', 'text-primary', 'fg', 'foreground', 'ink');
    const family = (data.typography.find((item) => /body|ui|text|reading/i.test(item.role)) || data.typography[0])?.family;
    const slides = doc.slides.map((item) => ({
      ...item,
      background: background || item.background,
      backgroundImage: background ? undefined : item.backgroundImage,
      objects: item.objects.map((object) => object.type === 'text' ? { ...object, color: textColor || object.color, fontFamily: family || object.fontFamily } : object),
    }));
    updateDoc({ ...doc, slides }); setDesignSystemMenu(false);
  };
  const printDeck = () => { setPrinting(true); };
  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(false);
    window.addEventListener('afterprint', done);
    const timer = window.setTimeout(() => window.print(), 250);
    return () => { window.clearTimeout(timer); window.removeEventListener('afterprint', done); };
  }, [printing]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      if (!slide) return;
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedId) { event.preventDefault(); updateSlide({ objects: slide.objects.filter((item) => item.id !== selectedId) }); setSelectedId(''); }
      else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'd') { event.preventDefault(); if (selectedId) duplicateLayer(selectedId); else duplicateSlide(slide.id); }
      else if (!selectedId && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        const index = doc.slides.findIndex((item) => item.id === slide.id);
        const next = doc.slides[Math.max(0, Math.min(doc.slides.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))];
        if (next) { event.preventDefault(); setSlideId(next.id); }
      } else if (event.key === 'Escape') setSelectedId('');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const startPresent = (withNotes: boolean) => {
    setPresentIndex(Math.max(0, doc.slides.findIndex((item) => item.id === slide.id)));
    setPresentNotes(withNotes); setPresent(true);
  };
  const explorer = <div className="pt-film" data-agent-target="filmstrip">
    <div className="pt-film-head"><span>{doc.slides.length + (doc.slides.length === 1 ? ' slide' : ' slides')}</span></div>
    <div className="dcx-slide-list" aria-label="Slides">{doc.slides.map((item, index) => <div
        key={item.id}
        role="button"
        tabIndex={0}
        onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSlideId(item.id); setSelectedId(''); } }}
        draggable
        className={'dcx-slide-thumb' + (item.id === slide.id ? ' active' : '') + (draggedSlideId === item.id ? ' is-dragging' : '')}
        aria-label={'Slide ' + (index + 1) + ': ' + item.name + '. Drag to reorder'}
        onClick={() => { setSlideId(item.id); setSelectedId(''); setCommentsOpen(false); }}
        onDragStart={(event) => { setDraggedSlideId(item.id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', item.id); }}
        onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; }}
        onDrop={(event) => { event.preventDefault(); event.stopPropagation(); const sourceId = draggedSlideId || event.dataTransfer.getData('text/plain'); const slides = reorderSlides(doc.slides, sourceId, item.id); if (slides !== doc.slides) updateDoc({ ...doc, slides }); setDraggedSlideId(''); }}
        onDragEnd={() => setDraggedSlideId('')}
      ><span className="dcx-thumb-number">{index + 1}</span><span className="dcx-thumb-preview" aria-hidden="true"><EditableSurface width={1200} height={675} background={item.backgroundImage ? 'url("' + (safeWidgetMediaUrl(item.backgroundImage) || '') + '") center / cover no-repeat' : item.background} objects={item.objects} selectedId="" onSelect={() => undefined} onChange={() => undefined} className="dcx-slide-thumb-surface"/></span><span className="dcx-thumb-label">{item.name}</span><span className="dcx-thumb-actions"><button type="button" aria-label="Duplicate slide" onClick={(event) => { event.stopPropagation(); duplicateSlide(item.id); }}><Copy size={12}/></button><button type="button" aria-label="Delete slide" disabled={doc.slides.length <= 1} onClick={(event) => { event.stopPropagation(); deleteSlide(item.id); }}><Trash2 size={12}/></button></span></div>)}</div>
    <button type="button" className="pt-film-add" aria-label="Add slide" title="Add slide" onClick={() => addSlide('Blank')}><Plus size={16}/></button>
  </div>;
  const inspector = panelOpen ? (panel === 'format'
    ? <SlideFormatPanel slide={slide} selected={selected} onSlide={updateSlide} onObject={(patch) => selected && updateObject(selected.id, patch)} onClose={() => setPanelOpen(false)}/>
    : <SlideCommentsPanel comments={slide.comments} onAdd={addComment} onResolve={(id) => updateSlide({ comments: slide.comments.map((item) => item.id === id ? { ...item, resolved: true } : item) })} onClose={() => setPanelOpen(false)}/>) : undefined;
  const openPanel = (next: 'comments' | 'format') => { if (panelOpen && panel === next) setPanelOpen(false); else { setPanel(next); setPanelOpen(true); } };
  const copyLink = () => { try { void navigator.clipboard.writeText(window.location.href); setLinkCopied(true); window.setTimeout(() => setLinkCopied(false), 1800); } catch { /* non-fatal */ } };
  const pageBar = <div className="pt-slides-bar" data-agent-target="slides-tools">
    <SlideLayoutMenu onAdd={addSlide} label="New slide"/>
    <button type="button" className="pt-tool" title="Undo" aria-label="Undo" disabled={historyIndex === 0} onClick={undo}><Undo2 size={15}/></button>
    <button type="button" className="pt-tool" title="Redo" aria-label="Redo" disabled={historyIndex >= history.length - 1} onClick={redo}><Redo2 size={15}/></button>
  </div>;
  const pageActions = <div className="pt-slides-actions">
    <button type="button" className={'pt-tool' + (panelOpen && panel === 'format' ? ' on' : '')} title="Format" aria-label="Format" aria-pressed={panelOpen && panel === 'format'} data-agent-target="format" onClick={() => openPanel('format')}><SlidersHorizontal size={15}/></button>
    <button type="button" className={'pt-tool' + (panelOpen && panel === 'comments' ? ' on' : '')} title="Comments" aria-label="Comments" aria-pressed={panelOpen && panel === 'comments'} onClick={() => openPanel('comments')}><MessageSquare size={15}/></button>
    <ZoomControls zoom={zoom} onChange={setZoom} onFit={fitCanvas} grid={showGrid} onToggleGrid={() => setShowGrid(!showGrid)} showGridToggle={false}/>
    <PresentMenu onPresent={() => startPresent(false)} onPresentWithNotes={() => startPresent(true)}/>
    <MenuPopover label="More" align="end" triggerClassName="pt-tool" trigger={<MoreHorizontal size={16}/>}>
      {(close) => <>
        <MenuAction close={close} label="Overview" icon={<LayoutGrid size={16}/>} onClick={() => setOverview(true)}/>
        <MenuAction close={close} label={notesOpen ? 'Hide speaker notes' : 'Show speaker notes'} icon={<StickyNote size={16}/>} onClick={() => setNotesOpen(!notesOpen)}/>
        <MenuAction close={close} label={showGrid ? 'Hide grid' : 'Show grid'} icon={<Grid3X3 size={16}/>} onClick={() => setShowGrid(!showGrid)}/>
        <MenuDivider/>
        {systems.map((item) => <MenuAction key={item.id} close={close} label={'Apply ' + item.name} icon={<Palette size={16}/>} onClick={() => applySystem(item)}/>)}
        {systems.length ? <MenuDivider/> : null}
        <MenuAction close={close} label="Export PDF" icon={<Download size={16}/>} onClick={printDeck}/>
        <MenuAction close={close} label="Export JSON" icon={<Download size={16}/>} onClick={() => download(artifact.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json', artifact)}/>
      </>}
    </MenuPopover>
    <button type="button" className="pt-share" data-agent-target="share" title="Copy a link to this presentation" onClick={copyLink}>{linkCopied ? 'Link copied' : 'Share'}</button>
  </div>;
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
    </section> : <DesignWorkspaceFrame snapshot={snapshotFor(artifact, selected ? { id: selected.id, kind: selected.type } : { id: slide?.id || '', kind: 'slide' })} leading={leading} pageBar={pageBar} pageActions={pageActions} documentActions={documentActions} explorer={explorer} inspector={inspector} assistant={assistant} assistantOpen={assistantOpen} onAssistantOpenChange={onAssistantOpenChange} assistantDock={assistantDock} onAssistantDockChange={onAssistantDockChange} inspectorSheetOpen={panelOpen} onInspectorSheetDismiss={() => setPanelOpen(false)} stageLabel="Slides editor" className="dcx-shared-frame pt-slides-shell">
      {slide ? <div className="dcx-editor-stage dcx-slides-stage">
        <div ref={canvasAreaRef} tabIndex={0} aria-label="Slide canvas; scroll to zoom, middle-drag to pan" className={'dcx-slide-canvas-area dcx-zoom-viewport' + (showGrid ? ' is-grid' : '') + (tool === 'hand' ? ' is-hand' : '')}>
          <div className="dcx-zoom-world" style={viewport.worldStyle}><div className="dcx-canvas-zoom-wrap" style={viewport.artboardStyle}>
            <EditableSurface width={1200} height={675} background={slide.backgroundImage ? 'url("' + slide.backgroundImage + '") center / cover no-repeat' : slide.background} objects={slide.objects} selectedId={selectedId} onSelect={setSelectedId} onChange={updateObject} onPlace={tool === 'select' || tool === 'hand' ? undefined : (x, y) => addObjectAt(tool, x, y)} snapToGrid={snapToGrid} showBounds={showBounds} showGuides={showGuides} panEnabled={tool === 'hand'}/>
          </div></div>
          {selected && selectionAnchor ? <SelectionFormattingToolbar object={selected} anchor={selectionAnchor} colors={documentColors} onChange={(patch) => updateObject(selected.id, patch)} onMore={() => setInspectorOpen(true)} onComment={() => { setCommentsOpen(true); setInspectorOpen(true); }} onAlign={alignSelected} onAsk={onAsk ? () => onAsk({ artifactId: artifact.id, artifactType: 'slides', title: artifact.name, selection: { id: selected.id, kind: selected.type, label: selected.name, source: selected.type === 'svg' ? selected.svgMarkup?.slice(0, 12000) : undefined } }) : undefined}/> : null}
        </div>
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
        {notesOpen ? <div className="dcx-speaker-notes"><textarea aria-label="Speaker notes" value={slide.notes} onChange={(event) => updateSlide({ notes: event.target.value })} placeholder="Add speaker notes for this slide"/></div> : null}
        <div className="dcx-stage-footer"><span>Slide {doc.slides.findIndex((item) => item.id === slide.id) + 1} of {doc.slides.length}</span><button onClick={() => setNotesOpen(!notesOpen)}>{notesOpen ? 'Hide speaker notes' : 'Speaker notes'}</button><span>16:9 · {zoom}%</span></div>
      </div> : <EmptyState title="No slides yet" action={<button className="dcx-primary-button" onClick={() => addSlide('Blank')}><Plus size={15}/> Add a slide</button>}/>}
    </DesignWorkspaceFrame>}
    <input ref={imageInput} hidden type="file" accept="image/*" onChange={(event) => { acceptImage(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    <input ref={svgInput} hidden type="file" accept=".svg,image/svg+xml" onChange={(event) => { void acceptSvg(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    {svgImportError ? <div className="dcx-svg-error" role="alert">{svgImportError}</div> : null}
    <input ref={backgroundInput} hidden type="file" accept="image/*" onChange={(event) => { acceptBackground(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    <input ref={videoInput} hidden type="file" accept="video/*" onChange={(event) => { acceptVideo(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    {printing ? <div className="dcx-print-deck" aria-hidden="true">{doc.slides.map((item) => <div className="dcx-print-page" key={item.id}><EditableSurface width={1200} height={675} background={item.backgroundImage ? 'url("' + item.backgroundImage + '") center / cover no-repeat' : item.background} objects={item.objects} selectedId="" onSelect={() => {}} onChange={() => {}}/></div>)}</div> : null}
    {present && presentSlide ? <div className="dcx-present-mode"><div className="dcx-present-topbar"><span>{artifact.name}</span><span>{presentIndex + 1} / {doc.slides.length}</span><button className="dcx-present-close" onClick={() => setPresent(false)}><X size={17}/> Exit</button></div><div className="dcx-present-slide"><EditableSurface width={1200} height={675} background={presentSlide.backgroundImage ? 'url("' + presentSlide.backgroundImage + '") center / cover no-repeat' : presentSlide.background} objects={presentSlide.objects} selectedId="" onSelect={() => {}} onChange={() => {}}/></div>{presentNotes && presentSlide.notes ? <div className="dcx-present-notes"><strong>Speaker notes</strong><p>{presentSlide.notes}</p></div> : null}<div className="dcx-present-controls"><button disabled={presentIndex === 0} onClick={() => setPresentIndex((index) => Math.max(0, index - 1))}>Previous</button><button disabled={presentIndex >= doc.slides.length - 1} onClick={() => setPresentIndex((index) => Math.min(doc.slides.length - 1, index + 1))}>Next</button></div></div> : null}
  </>;
}

function DesignCommentsPanel({ comments, selected, targetLabel, onAddComment, onResolve, onClose, onAskComment }: {
  comments: CreativeComment[]; selected?: CreativeObject; targetLabel: string; onAddComment: (text: string) => void; onResolve: (id: string) => void; onClose: () => void; onAskComment?: (text: string) => void;
}) {
  const [comment, setComment] = useState('');
  const [query, setQuery] = useState('');
  const [askAgent, setAskAgent] = useState(false);
  const visible = comments.filter((item) => !query || item.text.toLowerCase().includes(query.toLowerCase()));
  return <div className="dcx-inspector-content">
    <div className="dcx-inspector-heading"><strong>All comments</strong><button onClick={onClose} aria-label="Close comments"><X size={15}/></button></div>
    <div className="dcx-comment-search"><Search size={14}/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search comments"/></div>
    {visible.length ? <div className="dcx-comment-list">{visible.map((item) => <div className={'dcx-comment' + (item.resolved ? ' is-resolved' : '')} key={item.id}><p>{item.text}</p><small>{item.targetId ? 'Attached to selected object' : 'Canvas comment'} · {formatDate(item.createdAt)}</small><button className="dcx-inline-action" onClick={() => onResolve(item.id)}>{item.resolved ? 'Reopen' : 'Resolve'}</button></div>)}</div> : <EmptyState title={comments.length ? 'No matching comments' : 'No comments yet'} description={comments.length ? 'Try another search.' : 'Add a comment to start a conversation on this canvas.'} icon={<MessageSquare size={18}/>}/>}
    <form className="dcx-comment-entry" onSubmit={(event) => { event.preventDefault(); const text = comment.trim(); if (text) { onAddComment(text); if (askAgent) onAskComment?.(text); setComment(''); setAskAgent(false); } }}>
      <div className="dcx-comment-target">{targetLabel}{selected ? ' › ' + (selected.name || selected.type) : ''}</div>
      <div className="dcx-comment-composer">
        <textarea aria-label="Add a comment" value={comment} onChange={(event) => setComment(event.target.value)} placeholder="Add a comment" rows={2}/>
        <div className="dcx-comment-actions">
          {onAskComment ? <label className="dcx-comment-agent-toggle"><input type="checkbox" role="switch" checked={askAgent} onChange={(event) => setAskAgent(event.target.checked)}/> Add to AgentSam chat</label> : null}
          <button type="submit" className="dcx-comment-submit" aria-label="Add comment" disabled={!comment.trim()}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5m-6 6 6-6 6 6"/></svg></button>
        </div>
      </div>
    </form>
  </div>;
}

function DesignInspector({ onExport, board, selected, onBoard, onObject, onDelete, onUploadImage, onAlign, onToggleComments, commentsCount = 0 }: {
  onExport?: () => void; board: Artboard; selected?: CreativeObject; onBoard: (patch: Partial<Artboard>) => void; onObject: (patch: Partial<CreativeObject>) => void; onDelete: () => void; onUploadImage: () => void; onAlign: (alignment: AlignCommand) => void; onToggleComments: () => void; commentsCount?: number;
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
    {onExport ? <section className="dcx-inspector-section"><div className="dcx-inspector-section-heading">Export</div><button type="button" className="dcx-secondary-button" onClick={onExport}><Download size={14}/> Download artboard</button></section> : null}
  </div>;
}
function CommentPopover({ x, y, target, canAsk, onSubmit, onCancel }: { x: number; y: number; target: string; canAsk: boolean; onSubmit: (text: string, sendToAgent: boolean) => void; onCancel: () => void }) {
  const [text, setText] = useState('');
  const [send, setSend] = useState(true);
  const ready = text.trim().length > 0;
  const submit = () => { if (ready) onSubmit(text.trim(), send && canAsk); };
  return <div className="dcx-comment-popover" style={{ left: x + '%', top: y + '%' }} onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => { if (event.key === 'Escape') onCancel(); }}>
    <div className="dcx-comment-popover-target">{target}</div>
    <div className="dcx-comment-popover-box">
      <textarea autoFocus rows={2} value={text} placeholder="Add a comment" onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(); } }}/>
      <div className="dcx-comment-popover-foot">
        {canAsk ? <label><input type="checkbox" checked={send} onChange={(event) => setSend(event.target.checked)}/> Send to AgentSam</label> : <span/>}
        <button type="button" aria-label="Add comment" disabled={!ready} onClick={submit}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5m-6 6 6-6 6 6"/></svg></button>
      </div>
    </div>
  </div>;
}
const BOARD_GAP = 200;
function layoutBoards(boards: Artboard[]): { positions: Record<string, { x: number; y: number }>; width: number; height: number } {
  const count = boards.length;
  const cols = count <= 1 ? 1 : Math.min(4, Math.ceil(Math.sqrt(count)));
  const positions: Record<string, { x: number; y: number }> = {};
  let y = 0; let maxWidth = 0;
  for (let start = 0; start < count; start += cols) {
    const row = boards.slice(start, start + cols);
    let x = 0; let rowHeight = 0;
    for (const item of row) { positions[item.id] = { x, y }; x += item.width + BOARD_GAP; rowHeight = Math.max(rowHeight, item.height); }
    maxWidth = Math.max(maxWidth, x - BOARD_GAP);
    y += rowHeight + BOARD_GAP;
  }
  return { positions, width: Math.max(maxWidth, 1), height: Math.max(y - BOARD_GAP, 1) };
}
function DesignEditor({ artifact, onChange, onAsk, leading, documentActions, assistant, assistantOpen, onAssistantOpenChange, assistantDock, onAssistantDockChange }: { artifact: CreativeArtifact; onChange: (data: DesignDocument) => void; onAsk?: (context: AskContext) => void } & EditorChromeProps) {
  const doc = artifact.data as DesignDocument;
  const [boardId, setBoardId] = useState(doc.artboards[0]?.id || '');
  const pendingFocus = useRef('');
  const [commentDraft, setCommentDraft] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [tool, setTool] = useState<Tool>('select');
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentPosition, setCommentPosition] = useState<{ x: number; y: number } | null>(null);
  const [panelTab, setPanelTab] = useState<PanelTab>('properties');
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
  const layout = layoutBoards(doc.artboards);
  const viewport = useCanvasZoom(layout.width, layout.height, !!board, tool === 'hand');
  const { areaRef: canvasAreaRef, zoom, change: setZoom, fit: fitCanvas } = viewport;
  const selectionAnchor = useSelectionToolbarAnchor(canvasAreaRef, selected?.id || '', [zoom, selected?.x, selected?.y, selected?.w, selected?.h].join(':'));
  const documentColors = Array.from(new Set((board?.objects || []).flatMap((item) => [item.color, item.fill, item.borderColor].filter((value): value is string => !!value))));
  useEffect(() => { if (!doc.artboards.some((item) => item.id === boardId)) setBoardId(doc.artboards[0]?.id || ''); }, [doc.artboards, boardId]);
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
  const placeToolAt = (activeTool: Tool, x: number, y: number) => { if (activeTool === 'comment') { setCommentPosition({ x, y }); setCommentDraft(true); setTool('select'); return; } if (activeTool === 'note') { addNoteAt(x, y); return; } if (activeTool === 'rect') { addObjectAt('shape', x, y, 'rect'); return; } if (activeTool === 'ellipse') { addObjectAt('shape', x, y, 'circle'); return; } addObjectAt(activeTool, x, y); };
  const downloadBoard = (target: Artboard | undefined = board) => { if (!target) return; const blob = new Blob([JSON.stringify(target, null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = (target.name || 'artboard').replace(/[^\w.-]+/g, '-') + '.json'; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); };
  const playBoard = (id: string) => { void document.getElementById('dcx-board-' + id)?.requestFullscreen?.(); };
  const handleToolChange = (nextTool: Tool) => { if (nextTool === 'frame') { addBoard(); setTool('select'); return; } setTool(nextTool); };
  const updateObject = (id: string, patch: Partial<CreativeObject>) => {
    updateBoard({ objects: patch.name === '__delete__' ? board.objects.filter((item) => item.id !== id) : board.objects.map((item) => item.id === id ? { ...item, ...patch } : item) });
    if (patch.name === '__delete__') setSelectedId('');
  };
  const addBoard = (size: 'landscape' | 'square' | 'portrait' = 'landscape') => {
    const dimensions = size === 'square' ? [1080,1080] : size === 'portrait' ? [900,1200] : [1200,900];
    const next: Artboard = { id: makeId('artboard'), name: 'Artboard ' + (doc.artboards.length + 1), width: dimensions[0], height: dimensions[1], background: '#ffffff', objects: [] };
    updateDoc({ artboards: [...doc.artboards, next] }); setBoardId(next.id); setSelectedId(''); pendingFocus.current = next.id;
  };
  const focusBoard = (id: string) => {
    const area = canvasAreaRef.current; const pos = layout.positions[id]; const target = doc.artboards.find((item) => item.id === id);
    if (!area || !pos || !target) return;
    const k = zoom / 100;
    area.scrollTo({ left: Math.max(0, (pos.x + target.width / 2) * k), top: Math.max(0, (pos.y + target.height / 2) * k), behavior: 'smooth' });
  };
  const zoomToSelection = () => {
    const area = canvasAreaRef.current; const pos = layout.positions[board?.id || '']; if (!area || !selected || !pos) return;
    const next = Math.max(4, Math.min(400, Math.floor(100 * Math.min((area.clientWidth - 160) / Math.max(selected.w, 1), (area.clientHeight - 240) / Math.max(selected.h, 1), 4))));
    setZoom(next);
    window.setTimeout(() => area.scrollTo({ left: Math.max(0, (pos.x + selected.x + selected.w / 2) * next / 100), top: Math.max(0, (pos.y + selected.y + selected.h / 2) * next / 100) }), 80);
  };
  const goToBoard = (id: string) => { setBoardId(id); setSelectedId(''); window.requestAnimationFrame(() => focusBoard(id)); };
  useEffect(() => { const id = pendingFocus.current; if (!id) return; pendingFocus.current = ''; const timer = window.setTimeout(() => focusBoard(id), 80); return () => window.clearTimeout(timer); }, [doc.artboards.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // A design always opens on a ready artboard: no empty-state fixture.
  useEffect(() => { if (!doc.artboards.length) addBoard('landscape'); }, []); // eslint-disable-line react-hooks/exhaustive-deps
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
    <div className="dcx-artboard-list">{doc.artboards.map((item) => <button key={item.id} className={item.id === board?.id ? 'active' : ''} onClick={() => { goToBoard(item.id); }}><Square size={14}/><span>{item.name}</span><small>{item.width} × {item.height}</small></button>)}</div>
    {board ? <><div className="dcx-panel-subheading">Layers</div>{board.objects.length ? <div className="dcx-layer-list">{[...board.objects].reverse().map((object) => <div className={'dcx-layer-row' + (object.id === selectedId ? ' active' : '')} key={object.id}><button className="dcx-layer-select" onClick={() => setSelectedId(object.id)}><Layers size={13}/><span>{object.name}</span></button><div className="dcx-layer-actions"><button title="Move up" aria-label={'Move ' + object.name + ' up'} onClick={() => moveLayer(object.id, 1)}>↑</button><button title="Move down" aria-label={'Move ' + object.name + ' down'} onClick={() => moveLayer(object.id, -1)}>↓</button><button title="Duplicate" aria-label={'Duplicate ' + object.name} onClick={() => duplicateLayer(object.id)}><Copy size={11}/></button><button title="Delete" aria-label={'Delete ' + object.name} onClick={() => updateObject(object.id, { name: '__delete__' })}><Trash2 size={11}/></button></div></div>)}</div> : <EmptyState title="No layers yet" description="Insert objects to build this artboard."/>}</> : null}
    <ArtboardMenu onAdd={addBoard}/>
  </div>;
  const inspector = board && inspectorOpen ? <div className="dcx-inspector-shell">{commentsOpen ? <DesignCommentsPanel comments={board.comments || []} selected={selected} targetLabel={board.name} onAskComment={onAsk ? (text) => onAsk({ artifactId: artifact.id, artifactType: artifact.type, title: artifact.name, selection: { id: selected?.id || board.id, kind: selected?.type || 'artboard', label: selected?.name || board.name }, comment: text }) : undefined} onAddComment={(value) => addComment(value)} onResolve={(id) => updateBoard({ comments: (board.comments || []).map((item) => item.id === id ? { ...item, resolved: !item.resolved } : item) })} onClose={() => setCommentsOpen(false)}/> : <DesignRightPanel title={artifact.name} boards={doc.artboards} board={board} selectedId={selectedId} tab={panelTab} onTab={setPanelTab} onClose={() => setInspectorOpen(false)} onSelectBoard={goToBoard} onSelectObject={setSelectedId} properties={<DesignInspector onExport={() => downloadBoard(board)} board={board} selected={selected} onBoard={updateBoard} onObject={(patch) => selected && updateObject(selected.id, patch)} onDelete={() => selected && updateObject(selected.id, { name: '__delete__' })} onUploadImage={uploadImage} onAlign={alignSelected} onToggleComments={() => { setCommentsOpen(true); setInspectorOpen(true); }} commentsCount={(board.comments || []).length}/>}/>}</div> : undefined;
  useEffect(() => { const frame = window.requestAnimationFrame(() => fitCanvas()); return () => window.cancelAnimationFrame(frame); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pageBar = <MenuPopover label="Artboards" triggerClassName="dcx-page-trigger" trigger={<><span>{board?.name || 'Page 1'}</span><ChevronDown size={12}/></>}>{close => <>
    {doc.artboards.map(item => <MenuAction key={item.id} label={item.name} detail={item.width + ' × ' + item.height} icon={item.id === board?.id ? <Check size={15}/> : <Square size={15}/>} onClick={() => { goToBoard(item.id); }} close={close}/>)}
    <MenuDivider/>
    <MenuAction label="Add landscape artboard" icon={<Plus size={15}/>} onClick={() => addBoard('landscape')} close={close}/>
    <MenuAction label="Add square artboard" icon={<Plus size={15}/>} onClick={() => addBoard('square')} close={close}/>
    <MenuAction label="Add portrait artboard" icon={<Plus size={15}/>} onClick={() => addBoard('portrait')} close={close}/>
  </>}</MenuPopover>;
  const pageActions = <>
    <button className="dcx-command-icon" title="Undo" aria-label="Undo" disabled={historyIndex === 0} onClick={undo}><Undo2 size={16}/></button>
    <button className="dcx-command-icon" title="Redo" aria-label="Redo" disabled={historyIndex >= history.length - 1} onClick={redo}><Redo2 size={16}/></button>
    <button className={'dcx-command-icon' + (commentsOpen ? ' active' : '')} title="Comments" aria-label="Comments" aria-pressed={commentsOpen} onClick={() => { setCommentsOpen((value) => !value); setInspectorOpen(true); }}><MessageSquare size={16}/></button>
    <button className={'dcx-command-icon' + (inspectorOpen ? ' active' : '')} title={inspectorOpen ? 'Hide properties' : 'Show properties'} aria-label={inspectorOpen ? 'Hide properties' : 'Show properties'} aria-pressed={inspectorOpen} onClick={() => setInspectorOpen((value) => !value)}><Settings2 size={16}/></button>
    <button className="dcx-command-icon" title="Export design JSON" aria-label="Export design JSON" onClick={() => download(artifact.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json', artifact)}><Download size={16}/></button>
  </>;
  const zoomOverlay = <ZoomControls zoom={zoom} onChange={setZoom} onFit={fitCanvas} grid={showGrid} onToggleGrid={() => setShowGrid(!showGrid)} onZoomSelection={selected ? zoomToSelection : undefined} onUndo={undo} onRedo={redo} canUndo={historyIndex > 0} canRedo={historyIndex < history.length - 1}/>;
  const commands = <>
    <div className="dcx-desktop-commands">
    <div className="dcx-command-group"><ArtboardMenu onAdd={addBoard}/><InsertMenu onText={() => addObject('text')} onImage={uploadImage} onShape={addShape}/><button className={'dcx-command-button' + (commentsOpen ? ' active' : '')} onClick={() => { setCommentsOpen((value) => !value); setInspectorOpen(true); }}><MessageSquare size={14}/> Comments</button><button className="dcx-command-icon" title="Undo" aria-label="Undo" disabled={historyIndex === 0} onClick={undo}><Undo2 size={15}/></button><button className="dcx-command-icon" title="Redo" aria-label="Redo" disabled={historyIndex >= history.length - 1} onClick={redo}><Redo2 size={15}/></button></div>
    <div className="dcx-command-group">{onAsk ? <button className="dcx-command-button" onClick={() => onAsk({ artifactId: artifact.id, artifactType: 'design', title: artifact.name, selection: selected ? { id: selected.id, kind: selected.type, label: selected.name } : board ? { id: board.id, kind: 'artboard', label: board.name } : undefined })}>Ask AgentSam</button> : null}<ZoomControls zoom={zoom} onChange={setZoom} onFit={fitCanvas} grid={showGrid} onToggleGrid={() => setShowGrid(!showGrid)}/><button className={'dcx-command-icon' + (inspectorOpen ? ' active' : '')} title={inspectorOpen ? 'Hide properties' : 'Show properties'} aria-label={inspectorOpen ? 'Hide properties' : 'Show properties'} aria-pressed={inspectorOpen} onClick={() => setInspectorOpen((value) => !value)}><Settings2 size={15}/></button><button className="dcx-command-icon" title="Export design JSON" aria-label="Export design JSON" onClick={() => download(artifact.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json', artifact)}><Download size={15}/></button></div>
    </div>
    <div className="dcx-phone-commands">
      <div className="dcx-phone-tool-group" role="group" aria-label="Artboards and editing tools">
        <MenuPopover label="Artboards" className="dcx-phone-menu" trigger={<><Layers size={17}/><span>{doc.artboards.length}</span><ChevronDown size={12}/></>}>{close => <>
          {doc.artboards.map(item => <MenuAction key={item.id} label={item.name} icon={item.id === board?.id ? <Check size={16}/> : <Square size={16}/>} onClick={() => { goToBoard(item.id); }} close={close}/>)}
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
          {onAsk ? <MenuAction label="Ask AgentSam" icon={<Sparkles size={17}/>} onClick={() => onAsk({artifactId:artifact.id,artifactType:artifact.type,title:artifact.name,selection:selected?{id:selected.id,kind:selected.type,label:selected.name}:board?{id:board.id,kind:'artboard',label:board.name}:undefined})} close={close}/> : null}
          <MenuAction label="Export design JSON" icon={<Download size={17}/>} onClick={() => download(artifact.name.toLowerCase().replace(/[^a-z0-9]+/g,'-')+'.json',artifact)} close={close}/>
        </>}</MenuPopover>
      </div>
    </div>
  </>;
  return <>
    <DesignWorkspaceFrame snapshot={snapshotFor(artifact, selected ? { id: selected.id, kind: selected.type } : board ? { id: board.id, kind: 'artboard' } : undefined)} leading={leading} pageBar={pageBar} pageActions={pageActions} overlay={zoomOverlay} documentActions={documentActions} explorer={explorer} inspector={inspector} assistant={assistant} assistantOpen={assistantOpen} onAssistantOpenChange={onAssistantOpenChange} assistantDock={assistantDock} onAssistantDockChange={onAssistantDockChange} inspectorSheetOpen={inspectorOpen} onInspectorSheetDismiss={() => { setCommentsOpen(false); setInspectorOpen(false); }} stageLabel="Design editor" className="dcx-shared-frame dcx-phone-design-frame">
      {board ? <div className="dcx-editor-stage dcx-design-stage">
        <div ref={canvasAreaRef} tabIndex={0} aria-label="Design canvas; scroll to zoom, middle-drag to pan" className={'dcx-design-canvas-area dcx-zoom-viewport' + (showGrid ? ' is-grid' : '') + (tool === 'hand' ? ' is-hand' : '')}>
          <div className="dcx-zoom-world" style={viewport.worldStyle}><div className="dcx-canvas-zoom-wrap" style={viewport.artboardStyle}>
            {doc.artboards.map((item) => {
              const pos = layout.positions[item.id] || { x: 0, y: 0 };
              const active = item.id === board.id;
              const k = zoom / 100;
              return <div key={item.id} id={'dcx-board-' + item.id} className={'dcx-board' + (active && doc.artboards.length > 1 ? ' is-active' : '')} style={{ position: 'absolute', left: pos.x * k, top: pos.y * k, width: item.width * k, height: item.height * k }}>
                <div className="dcx-board-head"><button type="button" className="dcx-board-head-name" onClick={() => { setBoardId(item.id); setSelectedId(''); }}>{item.name} ({item.width} × {item.height})</button><span className="dcx-board-head-actions"><button type="button" title="Download artboard" aria-label={'Download ' + item.name} onClick={() => downloadBoard(item)}><Download size={13}/></button><button type="button" className="dcx-board-play" onClick={() => playBoard(item.id)}><Play size={11}/> PLAY</button></span></div>
                <EditableSurface width={item.width} height={item.height} background={item.background} objects={item.objects} selectedId={active ? selectedId : ''} onSelect={(id) => { if (!active) setBoardId(item.id); setSelectedId(id); }} onChange={active ? updateObject : () => undefined} onPlace={active && !(tool === 'select' || tool === 'hand' || tool === 'pen') ? (x, y) => placeToolAt(tool, x, y) : undefined} onDraw={active && tool === 'pen' ? addPath : undefined} snapToGrid={snapToGrid} showBounds={showBounds} showGuides={showGuides} panEnabled={tool === 'hand'}/>
                {active ? (item.comments || []).filter((c) => c.x !== undefined && c.y !== undefined).map((c) => <button key={c.id} className={'dcx-comment-pin' + (c.resolved ? ' is-resolved' : '')} style={{ left: (c.x! / item.width * 100) + '%', top: (c.y! / item.height * 100) + '%' }} title={c.text} aria-label={'Open comment: ' + c.text} onClick={() => { setCommentPosition({ x: c.x!, y: c.y! }); setCommentsOpen(true); setInspectorOpen(true); }}><MessageSquare size={13}/></button>) : null}
                {active && commentDraft && commentPosition ? <CommentPopover x={commentPosition.x / item.width * 100} y={commentPosition.y / item.height * 100} target={item.name + (selected ? ' › ' + (selected.name || selected.type) : '')} canAsk={!!onAsk} onCancel={() => setCommentDraft(false)} onSubmit={(text, send) => { addComment(text, commentPosition.x, commentPosition.y); if (send && onAsk) onAsk({ artifactId: artifact.id, artifactType: artifact.type, title: artifact.name, selection: { id: selected?.id || item.id, kind: selected?.type || 'artboard', label: selected?.name || item.name }, comment: text }); setCommentDraft(false); }}/> : null}
              </div>;
            })}
          </div></div>
          {selected && selectionAnchor ? <SelectionFormattingToolbar object={selected} anchor={selectionAnchor} colors={documentColors} onChange={(patch) => updateObject(selected.id, patch)} onMore={() => setInspectorOpen(true)} onComment={openCommentsForSelection} onAlign={alignSelected} onAsk={onAsk ? () => onAsk({ artifactId: artifact.id, artifactType: artifact.type === 'whiteboard' ? 'whiteboard' : 'design', title: artifact.name, selection: { id: selected.id, kind: selected.type, label: selected.name } }) : undefined}/> : null}
        </div>
        <ToolBar onAsk={onAsk ? () => onAsk({ artifactId: artifact.id, artifactType: artifact.type, title: artifact.name, selection: selected ? { id: selected.id, kind: selected.type, label: selected.name } : board ? { id: board.id, kind: 'artboard', label: board.name } : undefined }) : undefined} active={tool} onChange={handleToolChange} includeDesignTools={artifact.type === 'design'} includeWhiteboardTools={artifact.type === 'whiteboard'}/>
      </div> : null}
    </DesignWorkspaceFrame>
    <input ref={imageInput} hidden type="file" accept="image/*" onChange={(event) => { acceptImage(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
  </>;
}
function DocText({ value, onChange, placeholder, className = '' }: { value: string; onChange: (value: string) => void; placeholder: string; className?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = () => { const node = ref.current; if (node) { node.style.height = 'auto'; node.style.height = node.scrollHeight + 'px'; } };
  useEffect(fit, [value]);
  return <textarea ref={ref} rows={1} className={'dcx-doc-text ' + className} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} onInput={fit}/>;
}
function DesignSystemEditor({ artifact, onChange, onAsk, leading, documentActions, assistant, assistantOpen, onAssistantOpenChange, assistantDock, onAssistantDockChange }: { artifact: CreativeArtifact; onChange: (data: DesignSystemDocument) => void; onAsk?: (context: AskContext) => void } & EditorChromeProps) {
  const data = artifact.data as DesignSystemDocument;
  const [section, setSection] = useState<SystemSectionId>('overview');
    const [importMessage, setImportMessage] = useState('');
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
  const handleBrandOther = (file: File) => {
    if (file.size > 3_000_000) { setImportMessage('Choose a file under 3 MB.'); return; }
    uploadData(file, (dataUrl) => { const item = { id: makeId('asset'), name: file.name, kind: file.type || 'file', dataUrl, size: file.size }; if (file.type.startsWith('image/') || /\.svg$/i.test(file.name)) update({ assets: [...data.assets, { ...item, set: 'Brand files' }] }); else update({ files: [...data.files, item] }); setImportMessage('Added ' + file.name + (file.type.startsWith('image/') ? ' to Assets.' : ' to Files.')); });
  };
  const handleBrandFile = (file?: File) => {
    if (!file) return;
    const extension = file.name.split('.').pop()?.toLowerCase();
    if (extension === 'json') importTokens(file);
    else if (['woff','woff2','ttf','otf'].includes(extension || '')) handleFont(file);
    else handleBrandOther(file);
  };
  const importTokens = (file?: File) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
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
  useEffect(() => { const open = () => brandInput.current?.click(); window.addEventListener('primetech:system-upload', open); return () => window.removeEventListener('primetech:system-upload', open); }, []);
  const scrollToSection = (target: SystemSectionId) => {
    setSection(target);
    window.requestAnimationFrame(() => {
      systemStageRef.current?.querySelector<HTMLElement>(`[data-system-section="${target}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };
  useEffect(() => {
    const root = systemStageRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const ids = SYSTEM_NAV.map((item) => item.id as string);
    const observer = new IntersectionObserver((entries) => {
      const hit = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      const next = hit?.target.getAttribute('data-system-section');
      if (next && ids.includes(next)) setSection(next as SystemSectionId);
    }, { root, rootMargin: '0px 0px -75% 0px', threshold: 0 });
    root.querySelectorAll<HTMLElement>('[data-system-section]').forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, []);
  const explorer = <nav className="pt-sys-nav" aria-label="Design system sections" data-agent-target="system-nav">
    {SYSTEM_NAV.map(({ id, label }) => <button key={id} type="button" className={section === id ? 'on' : ''} onClick={() => scrollToSection(id)}>{label}</button>)}
  </nav>;
  const content = <div className="pt-sys-scroll" ref={systemStageRef}>
    <DesignSystemPage title={artifact.name} data={data} update={update} notify={setImportMessage}
      onAsk={onAsk ? (kind) => onAsk({ artifactId: artifact.id, artifactType: 'system', title: artifact.name, selection: { id: artifact.id, kind: 'source-import', label: kind === 'github' ? 'Sync from GitHub' : 'Build from connected sources' } }) : undefined}
      onUploadFont={() => fontInput.current?.click()} onUploadBrand={() => brandInput.current?.click()} onImportTokens={() => importInput.current?.click()}/>
    {onAsk ? <div className="pt-sys-ask"><button type="button" data-agent-target="ask" onClick={() => onAsk({ artifactId: artifact.id, artifactType: 'system', title: artifact.name })}><Sparkles size={14}/> Ask AgentSam</button></div> : null}
  </div>;
  const fontFaces = data.typography.filter((item) => item.fontData).map((item) => '@font-face{font-family:"' + item.family.replace(/['"\\]/g, '') + '";src:url("' + item.fontData + '");font-display:swap;}').join('');
  return <>
    {fontFaces ? <style>{fontFaces}</style> : null}
    <DesignWorkspaceFrame snapshot={snapshotFor(artifact)} leading={leading} documentActions={documentActions} explorer={explorer} assistant={assistant} assistantOpen={assistantOpen} onAssistantOpenChange={onAssistantOpenChange} assistantDock={assistantDock} onAssistantDockChange={onAssistantDockChange} stageLabel="Design system editor" className="dcx-shared-frame dcx-system-frame">
      <div ref={systemStageRef} className="dcx-system-stage">{content}</div>
    </DesignWorkspaceFrame>
    <input ref={fontInput} hidden type="file" accept=".woff,.woff2,.ttf,.otf,font/*" onChange={(event) => { handleFont(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    <input ref={assetInput} hidden type="file" accept="image/*,.svg,.pdf" onChange={(event) => { handleAsset(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    <input ref={importInput} hidden type="file" accept=".json,application/json" onChange={(event) => { importTokens(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    <input ref={brandInput} hidden type="file" accept="image/*,.svg,.pdf,.woff,.woff2,.ttf,.otf,.json" onChange={(event) => { handleBrandFile(event.target.files?.[0]); event.currentTarget.value = ''; }}/>
    {importMessage ? <div className="dcx-toast" role="status">{importMessage}<button onClick={() => setImportMessage('')}><X size={13}/></button></div> : null}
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
        {onOpenCode ? <button type="button" className="dcx-primary-button" onClick={() => onOpenCode({ artifactId: artifact.id, artifactType: artifact.type, title: artifact.name })}>Continue with AgentSam <Code2 size={14}/></button> : <p className="dcx-build-host-note" role="status">Code editing runs in AgentSam Work. Open PrimeTech inside Work to continue this saved code workspace.</p>}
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
            if (block.type === 'numbered_list') return <div className="dcx-structured-preview-list" key={block.id}>{block.items.slice(0, 2).map((item, index) => <span key={index}><i/>{item}</span>)}</div>;
            if (block.type === 'quote') return <p key={block.id}>{block.text}</p>;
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

  if (artifact.type === 'data') {
    const doc = artifact.data as DataDocument;
    const rows = doc.source?.rows.length || 0;
    return <div className="dcx-data-preview" aria-hidden="true">
      <BarChart3 size={22}/>
      <strong>{doc.headline || artifact.name}</strong>
      <small>{doc.source ? rows + ' rows · ' + doc.source.name : 'Choose a format and add data'}</small>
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
  const typeLabel = artifact.type === 'page' ? 'Page' : artifact.type === 'data' ? 'Data' : artifact.type === 'document' ? 'Document' : artifact.type === 'spreadsheet' ? 'Spreadsheet' : artifact.type === 'slides' ? 'Slides' : artifact.type === 'system' ? 'Design System' : artifact.type === 'code' ? 'Create in Code' : artifact.type === 'whiteboard' ? 'Whiteboard' : 'Design';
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

export function DesignCanvasApp({ onAskAgentSam, assistant, assistantOpen: controlledAssistantOpen, onAssistantOpenChange, assistantDock, onAssistantDockChange, initialArtifacts, initialWorkspace, initialName, initialActiveId, initialRoute, onArtifactsChange, onActiveArtifactChange, onOpenCode, onMoveArtifact, onRefreshArtifact, onManagePermissions, onGiveFeedback, onToggleOutputs, outputsOpen = false, onSaveStatusChange, onShareArtifact, onSaveToLibrary, embedded = false, storage = 'local' }: DesignCanvasAppProps) {
  const [initialState] = useState(() => {
    const loaded = normalizeArtifacts(initialArtifacts ?? (embedded && !onArtifactsChange ? [] : readArtifacts()));
    const selected = initialActiveId ? loaded.find((item) => item.id === initialActiveId) : undefined;
    if (selected) return { artifacts: loaded, activeId: selected.id, route: 'editor' as const };
    if (initialWorkspace) {
      if (initialWorkspace === 'slides' && initialName === 'Brand Guidelines') return { artifacts: loaded, activeId: '', route: 'gallery' as const };
      const artifact = makeArtifact(initialWorkspace, initialName || (
        initialWorkspace === 'page' ? 'Untitled page' :
        initialWorkspace === 'document' ? 'Untitled document' :
        initialWorkspace === 'spreadsheet' ? 'Untitled spreadsheet' : initialWorkspace === 'data' ? 'Untitled data' :
        initialWorkspace === 'slides' ? 'Untitled presentation' :
        initialWorkspace === 'system' ? 'Untitled design system' :
        initialWorkspace === 'code' ? 'Create in Code' :
        initialWorkspace === 'whiteboard' ? 'Untitled whiteboard' : 'Untitled design'
      ));
      return { artifacts: [artifact, ...loaded], activeId: artifact.id, route: 'editor' as const };
    }
    return { artifacts: loaded, activeId: '', route: initialRoute === 'brands' ? 'brands' as const : 'gallery' as const };
  });
  const [artifacts, setArtifacts] = useState<CreativeArtifact[]>(initialState.artifacts);
  useEffect(() => {
    // Bundled design systems are imported once per workspace; later edits and deletes are never overwritten.
    try {
      if (localStorage.getItem('dcx.systems.seeded.v1')) return;
      localStorage.setItem('dcx.systems.seeded.v1', '1');
    } catch { /* storage unavailable: seed in memory only */ }
    setArtifacts((items) => {
      const have = new Set(items.filter((item) => item.type === 'system').map((item) => item.name));
      const fresh = (bundledSystems as Array<{ name: string; doc: DesignSystemDocument }>)
        .filter((entry) => !have.has(entry.name))
        .map((entry) => makeArtifact('system', entry.name, JSON.parse(JSON.stringify(entry.doc))));
      return fresh.length ? [...items, ...fresh] : items;
    });
  }, []);
  const remoteStore = (embedded || storage === 'hosted') && !onArtifactsChange;
  const [remoteReady, setRemoteReady] = useState(!remoteStore);
  const remoteRecordsRef = useRef<Map<string, CreativeStorageRecord>>(new Map());
  const remoteSnapshotsRef = useRef<Map<string, string>>(new Map());
  const remoteSyncQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [activeId, setActiveId] = useState(initialState.activeId);
  const hashEntry = !embedded && typeof window !== 'undefined' ? entryFromHash(window.location.hash) : null;
  const [route, setRoute] = useState<'gallery' | 'editor' | 'references' | 'brands'>((hashEntry?.route as 'brands' | undefined) || initialState.route);
  const [tab, setTab] = useState<'all' | 'pinned' | 'yours' | 'shared' | 'templates'>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [query, setQuery] = useState('');
  const [filterType, setFilterType] = useState<'all' | CreativeType>('all');
  const [filterOpen, setFilterOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [deleteId, setDeleteId] = useState('');
  const [renameId, setRenameId] = useState('');
  const [renameValue, setRenameValue] = useState('');
  const [storageError, setStorageError] = useState(false);
  const [studioTemplates, setStudioTemplates] = useState<StudioTemplate[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [templatesError, setTemplatesError] = useState('');
  const [templateBusyId, setTemplateBusyId] = useState('');
  const [templateActionError, setTemplateActionError] = useState('');
  const [templateInitialCategory, setTemplateInitialCategory] = useState<TemplateCategory>(initialRoute === 'references' ? 'code' : 'for-you');
  const [templateBrowserOpen, setTemplateBrowserOpen] = useState(initialState.route === 'gallery' && (initialRoute === 'references' || (initialWorkspace === 'slides' && initialName === 'Brand Guidelines')));
  const [referenceBoardId, setReferenceBoardId] = useState<string | undefined>(hashEntry?.boardId);
  const nav = useDesignHistory(embedded, { route, activeId, boardId: referenceBoardId }, (entry) => { setRoute(entry.route as typeof route); setActiveId(entry.activeId); setReferenceBoardId(entry.boardId); });
  const [pendingImageTemplate, setPendingImageTemplate] = useState<StudioTemplate | null>(null);
  const [pendingImagePrompt, setPendingImagePrompt] = useState('');
  const [integrationNotice, setIntegrationNotice] = useState('');
  const userTemplates = useUserTemplates();
  const [mineNotice, setMineNotice] = useState('');
  const useMineTemplate = (template: UserTemplate) => { setMineNotice(''); create(makeArtifact(template.artifactType, template.title, JSON.parse(JSON.stringify(template.data)))); };
  const uploadTemplate = async (file: File) => { const result = await templateFromFile(file); setMineNotice(result.error || ''); if (result.template) setIntegrationNotice('Added “' + result.template.title + '” to Templates › Yours.'); };
  const presentationImportInput = useRef<HTMLInputElement>(null);
  const presentationUploadInput = useRef<HTMLInputElement>(null);
  const templateReferenceInput = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [internalAssistantOpen, setInternalAssistantOpen] = useState(true);
  useEffect(() => { if (activeId) setInternalAssistantOpen(true); }, [activeId]); // every artifact opens with chat beside the canvas, like Claude
  const [storageInfoOpen, setStorageInfoOpen] = useState(false);
  const effectiveAssistantOpen = controlledAssistantOpen ?? internalAssistantOpen;
  const updateAssistantOpen = (open: boolean) => {
    setInternalAssistantOpen(open);
    onAssistantOpenChange?.(open);
  };
  const active = artifacts.find((item) => item.id === activeId);
  const studioChat = useStudioChat(active?.id || '', active?.name || '', active ? (active.type === 'slides' ? 'presentation' : active.type) : 'design', artifacts.filter(item => item.type === 'system').sort((a, b) => ((b.data as DesignSystemDocument).colors?.length || 0) - ((a.data as DesignSystemDocument).colors?.length || 0)).map(item => ({ id: item.id, name: item.name })), onAskAgentSam && active ? (prompt: string) => onAskAgentSam({ artifactId: active.id, artifactType: active.type, title: active.name, comment: prompt }) : undefined);
  useEffect(() => {
    const controller = new AbortController();
    setTemplatesLoading(true);
    setTemplatesError('');
    const supportedKinds = ['page_template', 'document_template', 'spreadsheet_template', 'sheet_template', 'presentation_template', 'slide_template', 'image_generation_template', 'automation_template'];
    fetch('/api/work/cad/catalog?app=design-canvas', { credentials: 'same-origin', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('catalog-unavailable');
        const body = await response.json() as { items?: StudioTemplate[] };
        setStudioTemplates((body.items || []).filter((item) => supportedKinds.includes(item.kind)));
      })
      // Without a hosted catalog (standalone install) the app's own registry snapshot is used.
      .catch((error) => { if (error?.name !== 'AbortError') setStudioTemplates(snapshotTemplates().filter((item) => supportedKinds.includes(item.kind))); })
      .finally(() => { if (!controller.signal.aborted) setTemplatesLoading(false); });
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
  useEffect(() => { onActiveArtifactChange?.(active?.id || null, active || null); }, [active?.id, active?.name, active?.type, onActiveArtifactChange]);
  // Standalone only: each entry point carries its own P colorway in the tab (embedded hosts own their tab).
  useEffect(() => {
    if (embedded || typeof document === 'undefined') return;
    const entry = route === 'editor' && active ? active.type : route === 'brands' ? 'brands' : route === 'references' ? 'references' : 'gallery';
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"][type="image/svg+xml"]');
    if (!link) { link = document.createElement('link'); link.rel = 'icon'; link.type = 'image/svg+xml'; document.head.appendChild(link); }
    link.href = primeIconUrl(entry, 'tile', './');
    document.title = (route === 'editor' && active ? (active.name || 'Untitled') + ' \u00b7 ' : '') + 'PrimeTech';
  }, [embedded, route, active?.type, active?.name]);
  useEffect(() => {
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
  }, [artifacts, onArtifactsChange, onSaveStatusChange, remoteStore, remoteReady]);
  const visible = useMemo(() => artifacts.filter((item) => {
    const matchesTab = tab === 'pinned' ? Boolean(item.pinned) : tab === 'shared' ? Boolean(item.shared) : tab === 'yours' ? !item.shared : true;
    const matchesType = filterType === 'all' || item.type === filterType;
    const haystack = [item.name, item.type, item.workspace || ''].join(' ').toLowerCase();
    return matchesTab && matchesType && (!query || haystack.includes(query.toLowerCase()));
  }).sort((a,b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt.localeCompare(a.updatedAt)), [artifacts, tab, filterType, query]);
  const create = (artifact: CreativeArtifact) => { setArtifacts((items) => [artifact, ...items]); setActiveId(artifact.id); setRoute('editor'); };
  const openTemplateBrowser = () => { setTemplateInitialCategory('for-you'); setTemplateActionError(''); setTemplateBrowserOpen(true); setNavOpen(false); };
  const openSourceTemplates = () => { setTemplateBrowserOpen(false); setReferenceBoardId(undefined); setRoute('references'); setNavOpen(false); };
  const selectCreation = (type: CreativeType) => {
    if (type === 'code') {
      setTemplateBrowserOpen(false);
      if (onOpenCode) onOpenCode();
      else setIntegrationNotice('Code workspaces run in AgentSam Work. Open PrimeTech inside Work to start a code session.');
      setNavOpen(false);
      return;
    }
    setTemplateBrowserOpen(false);
    setIntegrationNotice('');
    create(makeArtifact(type));
    setNavOpen(false);
  };
  const createFromScratch = (type: CreativeType = 'slides') => {
    setTemplateBrowserOpen(false);
    setTemplateActionError('');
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
        throw new Error('This file is not a valid AgentSam Slides document. Import a PrimeTech JSON export.');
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

  const applyStudioTemplate = async (template: StudioTemplate): Promise<boolean> => {
    setTemplateActionError('');
    if (template.kind === 'source_reference') {
      const specs = sourceTemplates.find(item => item.id === template.id)?.specs as { family?: string; filename?: string } | undefined;
      const html = specs?.family && specs.filename ? (sourceDocs as Record<string, string>)[specs.family + '/' + specs.filename] : undefined;
      if (!html || !specs?.family || !specs.filename) { setTemplateActionError('This template is unavailable.'); return false; }
      // Open as an editable code artifact in the full editor (chat + live preview), not a read-only reference viewer.
      const folder = specs.filename.includes('/') ? specs.filename.slice(0, specs.filename.lastIndexOf('/') + 1) : '';
      const base = new URL((embedded ? '/design-canvas/sources' : './sources') + '/' + specs.family + '/' + folder, location.href).href;
      const content = html.includes('<head>') ? html.replace('<head>', '<head>\n<base href="' + base + '">') : '<base href="' + base + '">\n' + html;
      const file = { id: makeId('file'), name: specs.filename.split('/').pop() || 'index.html', language: 'html' as const, content };
      create(makeArtifact('code', template.title, { files: [file], activeFileId: file.id, previewOpen: true }));
      setTemplateBrowserOpen(false);
      setNavOpen(false);
      return true;
    }
    if (!template.payloadUrl) { setTemplateActionError('This template has no registered R2 payload.'); return false; }
    setTemplateBusyId(template.id);
    try {
      const response = await fetch(template.payloadUrl, { credentials: 'same-origin' });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({})) as { error?: string; message?: string };
        const reason = detail.message || detail.error || `HTTP ${response.status}`;
        if (response.status === 403) throw new Error(`The catalog entry is visible, but its saved R2 payload is not authorized (${reason}). The template storage reference must be corrected before this can be opened.`);
        throw new Error(`The saved template could not be loaded (${reason}).`);
      }
      const payload = await response.json() as StudioTemplatePayload;
      if (template.kind === 'automation_template') {
        const workflowId = String(template.specs?.workflow_id || '');
        const workflow = (payload.workflows || []).find(item => item && String(item.id || '') === workflowId);
        if (!workflowId || !workflow) throw new Error('The automation workflow is missing from its registered workflow collection.');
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
          'Workflow definition:',
          workflowJson,
        ].join('\n\n');
        onAskAgentSam({ artifactType: 'automation', title: template.title, comment });
        setTemplateBrowserOpen(false);
        setNavOpen(false);
        return true;
      }
      if (template.kind === 'image_generation_template') {
        const prompt = typeof payload.prompt === 'string' ? payload.prompt : '';
        if (!prompt.trim()) throw new Error('The saved prompt is empty.');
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
      if (template.kind === 'page_template') {
        if (payload.type !== 'page' || !isPageDocument(payload.data)) throw new Error('The saved Page template does not contain valid editable Page blocks.');
        create(makeArtifact('page', template.title, reidentifyCreativeData(payload.data)));
        setTemplateBrowserOpen(false);
        setNavOpen(false);
        return true;
      }
      if (template.kind === 'document_template') {
        if (payload.type !== 'document' || !isTextDocument(payload.data)) throw new Error('The saved Document template does not contain valid editable document blocks.');
        create(makeArtifact('document', template.title, reidentifyCreativeData(payload.data)));
        setTemplateBrowserOpen(false);
        setNavOpen(false);
        return true;
      }
      if (template.kind === 'code_template') {
        if (payload.type !== 'code' || !isCodeDocument(payload.data)) throw new Error('The saved Code & UI template does not contain a valid editable CodeDocument.');
        const codeDocument = reidentifyCreativeData(payload.data) as CodeDocument;
        create(makeArtifact('code', template.title, codeDocument));
        setTemplateBrowserOpen(false);
        setNavOpen(false);
        setRoute('editor');
        return true;
      }
      if (template.kind === 'spreadsheet_template' || template.kind === 'sheet_template') {
        if (payload.type !== 'spreadsheet' || !isSpreadsheetDocument(payload.data)) throw new Error('The saved Spreadsheet template does not contain valid editable sheets.');
        create(makeArtifact('spreadsheet', template.title, reidentifyCreativeData(payload.data)));
        setTemplateBrowserOpen(false);
        setNavOpen(false);
        return true;
      }
      const data = payload.data as { slides?: Slide[] } | undefined;
      const sourceSlides = Array.isArray(data?.slides) ? data.slides : [];
      if (!sourceSlides.length || sourceSlides.some((slide) => !slide || typeof slide.name !== 'string' || !Array.isArray(slide.objects))) {
        throw new Error('The saved template does not contain editable slide data.');
      }
      const cleanSlides = JSON.parse(JSON.stringify(sourceSlides)) as Slide[];
      for (const slide of cleanSlides) {
        slide.id = makeId('slide');
        slide.comments = Array.isArray(slide.comments) ? slide.comments : [];
        for (const object of slide.objects) object.id = makeId('object');
      }
      if (template.kind === 'slide_template' && active?.type === 'slides') {
        const activeIdAtInsert = active.id;
        setArtifacts((items) => items.map((item) => item.id === activeIdAtInsert && item.type === 'slides'
          ? { ...item, updatedAt: new Date().toISOString(), data: { slides: [...(item.data as SlidesDocument).slides, ...cleanSlides] } }
          : item));
        setRoute('editor');
      } else {
        create(makeArtifact('slides', template.title, { slides: cleanSlides }));
      }
      setTemplateBrowserOpen(false);
      setNavOpen(false);
      return true;
    } catch (error) {
      setTemplateActionError(error instanceof Error ? error.message : 'The saved template could not be opened.');
      return false;
    } finally { setTemplateBusyId(''); }
  };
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
    agentActivity.start();
    onAskAgentSam(context);
  } : undefined;
  const requestDelete = (id: string) => setDeleteId(id);
  const workspaceLabel = active ? active.type === 'page' ? 'Page' : active.type === 'data' ? 'Data' : active.type === 'document' ? 'Document' : active.type === 'spreadsheet' ? 'Spreadsheet' : active.type === 'slides' ? 'Slides' : active.type === 'system' ? 'Design System' : active.type === 'code' ? 'Create in Code' : active.type === 'whiteboard' ? 'Whiteboard' : 'Design' : '';
  const leading = active ? (
    <div className="dcx-leading-actions">
      <button className="dcx-library-menu-button dcx-editor-desktop-menu" type="button" aria-label="Toggle workspace navigation" aria-expanded={navOpen} onClick={() => setNavOpen(value => !value)}>
        <Menu size={17}/>
      </button>
      <StarterIcon className="dcx-entry-mark" entry={active.type} size={22} title={'PrimeTech ' + workspaceLabel}/>
      <button className="dcx-back-button dcx-editor-back" type="button" aria-label="Back to all work" onClick={() => { setRoute('gallery'); setActiveId(''); }}>
        <ArrowLeft size={15}/><span>All work</span><span className="dcx-breadcrumb-separator">/</span><span>{workspaceLabel}</span>
      </button>
      <DocumentActionsMenu name={active.name} pinned={active.pinned} currentType={active.type} onRename={() => renameArtifact(active.id)} onDuplicate={() => duplicate(active)} onTogglePin={() => togglePin(active.id)} onExport={() => download(active.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json', active)} onDelete={() => requestDelete(active.id)} onSaveToLibrary={() => { const saved = saveArtifactAsTemplate(active); setIntegrationNotice(saved ? 'Saved “' + saved.title + '” to Templates › Yours.' : 'Browser storage is full. Delete a template and try again.'); onSaveToLibrary?.(active); }} onShare={onShareArtifact ? () => onShareArtifact(active) : undefined} onHandoff={onOpenCode ? handoffToAgentSam : undefined} onTurnInto={active.type === 'slides' || active.type === 'design' || active.type === 'whiteboard' ? turnInto : undefined} onMoveTo={onMoveArtifact ? () => onMoveArtifact(active) : undefined} onRefresh={onArtifactsChange ? (onRefreshArtifact ? refreshActive : undefined) : refreshActive} onStorage={() => setStorageInfoOpen(true)} onPermissions={onManagePermissions ? () => onManagePermissions(active) : undefined} onFeedback={onGiveFeedback ? () => onGiveFeedback(active) : undefined} onClose={() => { setRoute('gallery'); setActiveId(''); }}/>
    </div>
  ) : undefined;
  const documentActions = active ? (
    <div className="dcx-topbar-actions">
      <button className="dcx-topbar-icon" type="button" title={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} onClick={() => void toggleFullscreen()}>
        {fullscreen ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}
      </button>
      {onShareArtifact ? <button className="dcx-topbar-icon" type="button" title="Share document" aria-label="Share document" onClick={() => onShareArtifact(active)}>
        <Share2 size={16}/>
      </button> : null}
      <CreationMenu onCreate={createFromScratch}/>
      {onToggleOutputs ? <button className="dcx-topbar-icon" type="button" title={outputsOpen ? 'Return to canvas' : 'Show outputs and files'} aria-label={outputsOpen ? 'Return to canvas' : 'Show outputs and files'} aria-pressed={outputsOpen} onClick={onToggleOutputs}>
        {outputsOpen ? <PanelRightClose size={16}/> : <PanelRight size={16}/>}
      </button> : null}

    </div>
  ) : undefined;
  const editorChrome = {
    leading, documentActions, assistant: assistant ?? (active ? <StudioChatPane chat={studioChat}/> : undefined), assistantOpen: assistant ? effectiveAssistantOpen : true,
    onAssistantOpenChange: updateAssistantOpen, assistantDock, onAssistantDockChange
  };
  const editor = active ? active.type === 'data'
    ? <DataEditor key={active.id} artifact={active} onChange={updateActive} onAsk={ask} {...editorChrome}/>
    : active.type === 'page'
    ? <PageEditor key={active.id} artifact={active} onChange={updateActive} onAsk={ask} {...editorChrome}/>
    : active.type === 'document'
      ? <DocumentEditor key={active.id} artifact={active} onChange={updateActive} onAsk={ask} {...editorChrome}/>
      : active.type === 'spreadsheet'
        ? <SpreadsheetEditor key={active.id} artifact={active} onChange={updateActive} onAsk={ask} {...editorChrome}/>
        : active.type === 'slides'
          ? <SlideEditor key={active.id} artifact={active} onChange={updateActive} onAsk={ask} {...editorChrome}/>
          : active.type === 'system'
            ? <DesignSystemEditor artifact={active} onChange={updateActive} onAsk={ask} {...editorChrome}/>
            : active.type === 'code'
              ? <AgentSamBuildEditor artifact={active} leading={leading} documentActions={documentActions} onOpenCode={onOpenCode}/>
              : <DesignEditor artifact={active} onChange={updateActive} onAsk={ask} {...editorChrome}/> : null;
  if (route === 'brands') return <BrandCanvasApp onExit={() => setRoute(active ? 'editor' : 'gallery')}/>;
  if (route === 'references' && referenceBoardId) return <SourceLibraryApp key={referenceBoardId} initialBoardId={referenceBoardId} assetsBase={embedded ? '/design-canvas/sources' : './sources'} onExit={() => { setReferenceBoardId(undefined); setRoute('gallery'); setTab('templates'); }}/>;
  return <div ref={rootRef} data-focused-creative={route === 'editor' ? 'true' : undefined} className={'dcx-root' + (embedded ? ' is-embedded' : '') + (route === 'gallery' ? ' is-gallery' : '') + (fullscreen ? ' is-fullscreen' : '')}>
    <AgentCursor/>
    <main className="dcx-main">
      {route === 'gallery' ? <section className="dcx-gallery">
        {searchOpen || query ? <div className="dcx-search is-open dcx-gallery-search-row"><Search size={16}/><input autoFocus value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search your work" aria-label="Search your work"/><button type="button" aria-label="Clear search" onClick={()=>{setQuery('');setSearchOpen(false);}}><X size={16}/></button></div>:null}
        <div className="dcx-library-toolbar">
          <span className="dcx-brand-mark" title="PrimeTech"><PrimeMark entry="gallery" size={26} tile title="PrimeTech"/></span>
          <nav className="dcx-library-tabs" role="tablist" aria-label="Work filters">
            {(['all','pinned','yours','shared','templates'] as const).map(value => <button key={value} role="tab" aria-selected={tab === value} className={tab === value ? 'active' : ''} onClick={() => setTab(value)}>{value === 'all' ? 'All' : value === 'pinned' ? 'Pinned' : value === 'yours' ? 'Yours' : value === 'shared' ? 'Shared' : 'Templates'}</button>)}
          </nav>
          <div className="dcx-gallery-tools">
          <div className="dcx-filter-anchor">
            <button className={'dcx-gallery-tool' + (filterType !== 'all' ? ' active' : '')} title="Filter by type" aria-label="Filter by type" aria-expanded={filterOpen} onClick={() => setFilterOpen(value => !value)}><SlidersHorizontal size={16}/></button>
            {filterOpen ? <div className="dcx-filter-popover" role="group" aria-label="Filter by type">
              {([{value:'all',label:'All types'},{value:'page',label:'Pages'},{value:'document',label:'Documents'},{value:'spreadsheet',label:'Spreadsheets'},{value:'data',label:'Data'},{value:'slides',label:'Slides'},{value:'design',label:'Design'},{value:'code',label:'Create in Code'},{value:'system',label:'Design System'},{value:'whiteboard',label:'Whiteboard'}] as const).map(option => <button key={option.value} className={filterType === option.value ? 'active' : ''} onClick={() => { setFilterType(option.value); setFilterOpen(false); }}>{option.label}</button>)}
            </div> : null}
          </div>
          <button className="dcx-gallery-tool" type="button" title={viewMode === 'grid' ? 'List view' : 'Grid view'} aria-label={viewMode === 'grid' ? 'List view' : 'Grid view'} aria-pressed={viewMode === 'list'} onClick={() => setViewMode(viewMode === 'grid' ? 'list' : 'grid')}>{viewMode === 'grid' ? <List size={16}/> : <LayoutGrid size={16}/>}</button>
          <button className="dcx-gallery-tool" type="button" aria-label="Search" title="Search" onClick={() => setSearchOpen(value => !value)}><Search size={16}/></button>
          <MenuPopover label="Create" align="end" className="dcx-gallery-create-menu" triggerClassName="dcx-gallery-create" trigger={<Plus size={18}/>}>
            {close => <>
              {([{type:'page',label:'Page',Icon:FileText},{type:'document',label:'Document',Icon:FileText},{type:'data',label:'Data',Icon:BarChart3},{type:'slides',label:'Slides',Icon:Presentation},{type:'spreadsheet',label:'Sheets',Icon:Table2},{type:'design',label:'Design',Icon:Palette},{type:'system',label:'Design system',Icon:Component},{type:'whiteboard',label:'Whiteboard',Icon:StickyNote},{type:'code',label:'Create in Code',Icon:Code2}] as const).map(({type,label,Icon})=><MenuAction close={close} key={type} label={label} icon={<PrimeMark entry={type} size={20} tile/>} onClick={()=>{if(type==='code')selectCreation(type);else createFromScratch(type);}}/>)}
              <MenuAction close={close} label="Brand" icon={<StarterIcon entry="system" size={20}/>} onClick={()=>setRoute('brands')}/>
              <MenuDivider/>
              <MenuAction close={close} label="Templates" icon={<Layers size={19}/>} onClick={() => setTab('templates')}/>
              <MenuDivider/>
              <MenuAction close={close} label="Import presentation" icon={<Upload size={19}/>} onClick={()=>{presentationImportInput.current?.click();}}/>
              <MenuAction close={close} label="Upload image" icon={<Image size={19}/>} onClick={()=>{presentationUploadInput.current?.click();}}/>
            </>}
          </MenuPopover>
          </div>
        </div>
        {tab === 'templates' ? <TemplateGallery
          templates={[...studioTemplates.map((template): TemplateBrowserItem => ({ ...template, cover: template.title.trim().toLowerCase() === 'brand guidelines' ? CREATIVE_WIDGET_COVERS['brand-guidelines'] : undefined })), ...sourceTemplates].concat([])}
          assetsBase={embedded ? '/design-canvas/sources' : './sources'}
          mine={userTemplates} mineNotice={mineNotice} onUseMine={useMineTemplate} onUpload={(file) => void uploadTemplate(file)}
          loading={templatesLoading} error={templatesError} actionError={templateActionError} busyId={templateBusyId} query={query}
          onSelect={applyStudioTemplate}/> : <>
        <section className="dcx-create-section">
          <div className="dcx-section-label">Make something new</div>
          <div className="dcx-create-grid">
            <button className="dcx-create-tile design" onClick={() => selectCreation('design')}><img src={designCover} alt=""/><span>Design</span></button>
            <button className="dcx-create-tile slides" onClick={() => selectCreation('slides')}><img src={slidesCover} alt=""/><span>Slides</span></button>
            <button className="dcx-create-tile code" onClick={() => selectCreation('code')}><img src={codeCover} alt=""/><span>Create in Code</span></button>
            <button className="dcx-create-tile system" onClick={() => selectCreation('system')}><img src={systemCover} alt=""/><span>Design System</span></button>
            <button className="dcx-create-tile brand" onClick={() => setRoute('brands')}><span className="dcx-create-brand" aria-hidden="true"><SwatchBook size={30}/></span><span>Brand</span></button>
            <button className="dcx-create-tile data" onClick={() => selectCreation('data')}><span className="dcx-create-tile-art"><BarChart3 size={34}/></span><span>Data</span></button>
            <button className="dcx-create-tile whiteboard" onClick={() => selectCreation('whiteboard')}><img src={whiteboardCover} alt=""/><span>Whiteboard <i>Beta</i></span></button>
          </div>
        </section>
        <section className="dcx-artifacts-section" aria-label="Saved work"><h2 className="dcx-gallery-section-title">{tab==='all'?'Recent':tab==='pinned'?'Pinned':tab==='shared'?'Shared with you':'Your work'}</h2>
          {visible.length ? <div className={'dcx-artifact-grid' + (viewMode === 'list' ? ' is-list' : '')}>{visible.map((item) => <ArtifactCard key={item.id} artifact={item} onOpen={() => { setActiveId(item.id); setRoute('editor'); }} onRename={() => renameArtifact(item.id)} onDuplicate={() => duplicate(item)} onTogglePin={() => togglePin(item.id)} onDelete={() => requestDelete(item.id)}/>)}</div> : <EmptyState title={query ? 'No matching work' : tab === 'pinned' ? 'Nothing pinned yet' : tab === 'shared' ? 'Nothing shared with you yet' : 'Your work will appear here'} description={query ? 'Try another search or clear the type filter.' : tab === 'pinned' ? 'Pin a document from its actions menu to find it here.' : tab === 'shared' ? 'Documents shared with you will appear here.' : 'Create a Page, Document, Spreadsheet, presentation, design system or whiteboard, or open Code to work in an existing project.'}/>}
        </section>
        </>}
        {storageError ? <div className="dcx-storage-warning" role="status">{remoteStore ? 'Changes could not be saved to your AgentSam workspace.' : 'Changes could not be saved in this browser.'}</div> : null}
        {integrationNotice ? <div className="dcx-toast" role="status">{integrationNotice}<button type="button" aria-label="Dismiss message" onClick={() => setIntegrationNotice('')}><X size={13}/></button></div> : null}
        {filterOpen ? <button className="dcx-filter-dismiss" aria-label="Close filters" onClick={() => setFilterOpen(false)}/> : null}
      </section> : active && editor ? <section className="dcx-editor-view"><ShellExtrasContext.Provider value={{ floatingComposer: assistant ? undefined : <FloatingComposer chat={studioChat}/> }}>{editor}</ShellExtrasContext.Provider></section> : null}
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
        })), ...sourceTemplates]}
        loading={templatesLoading}
        error={templatesError}
        actionError={templateActionError}
        busyId={templateBusyId}
        onClose={() => { setTemplateBrowserOpen(false); setPendingImageTemplate(null); setPendingImagePrompt(''); }}
        onSelectTemplate={applyStudioTemplate}
      />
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
