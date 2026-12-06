/** TypeScript declarations for PrimeTech creative-production builders. */
export interface CreativeOperationResult { ok: true; [key: string]: unknown; }
export type IconColorwayId = 'technical-slate' | 'lagoon' | 'industrial-ember' | 'alloy-blue' | 'prime-electric' | 'prime-spectrum' | 'reverse' | 'core-mono';
export interface IconColorway {
  id: IconColorwayId;
  foreground: string;
  background: string;
  sourceColorMap?: Record<string, string>;
  markInset?: number;
}
export interface IconFamilyOutput {
  path: string;
  contentType: 'image/svg+xml' | 'image/png';
  bytes: number;
  sha256: string;
  colorway: IconColorwayId;
  shape: 'bare' | 'circle' | 'squircle';
  size?: number;
  quality?: { transparentCorners: boolean; visiblePixelCount: number };
}
export interface IconFamilyResult extends CreativeOperationResult {
  schema: 'primetech.icon-family.v1';
  outputDir: string;
  variantCount: number;
  outputCount: number;
  sourceSha256: string;
  manifestPath: string;
  manifestSha256: string;
  outputs: IconFamilyOutput[];
}
export interface BuildIconFamilyOptions {
  projectRoot: string;
  sourceSvgPath: string;
  outputDir?: string;
  colorways: IconColorway[];
  sizes?: number[];
}
export interface BuildTypefacePackageOptions {
  projectRoot: string;
  sourcePath: string;
  outputDir?: string;
  licenseText?: string | null;
  specimenText?: string | null;
}
export interface TypefacePackageResult extends CreativeOperationResult {
  schema: 'agentsam.typeface-package.v1';
  family: string;
  style: string;
  glyphCount: number;
  format: 'ttf';
  variableFont: false;
  fontPath: string;
  packagePath: string;
  packageBytes: number;
  packageSha256: string;
  manifestPath: string;
  license: 'included' | 'not-supplied';
}
export interface BuildSpriteAtlasOptions {
  projectRoot: string;
  framePaths: string[];
  outputDir?: string;
  columns?: number | null;
  cellWidth?: number | null;
  cellHeight?: number | null;
  padding?: number;
  fps?: number;
  loop?: boolean;
  pivot?: [number, number];
}
export interface SpriteAtlasResult extends CreativeOperationResult {
  schema: string;
  frameCount: number;
  fps: number;
  atlasPath: string;
  atlasSha256: string;
  manifestPath: string;
  previewPath: string;
  width: number;
  height: number;
  quality: Record<string, unknown>;
}
export interface CompareVisualsOptions {
  projectRoot: string;
  referencePath: string;
  renderedPath: string;
  outputDir?: string;
  pixelThreshold?: number;
  maxMeanAbsoluteError?: number;
  maxChangedPixelRatio?: number;
}
export interface VisualComparisonResult extends CreativeOperationResult {
  status: string;
  metrics: Record<string, number>;
  reportPath: string;
  diffPath: string;
  overlayPath: string;
  report: Record<string, unknown>;
}
export interface BuildDesignSystemPackageOptions {
  projectRoot: string;
  tokensPath: string;
  outputDir?: string;
  projectName?: string;
}
export interface DesignSystemPackageResult extends CreativeOperationResult {
  status: string;
  outputDir: string;
  tokenCount: number;
  warnings: string[];
  cssPath: string;
  normalizedPath: string;
  tailwindPath: string;
  manifestPath: string;
}
export interface CreativeDeliveryFile { path: string; archivePath?: string; role?: string; }
export interface PackageCreativeAssetsOptions {
  projectRoot: string;
  name: string;
  files: CreativeDeliveryFile[];
  outputDir?: string;
  metadata?: Record<string, unknown>;
  includeReadme?: boolean;
}
export interface CreativeAssetPackageResult extends CreativeOperationResult {
  packageName: string;
  fileCount: number;
  totalBytes: number;
  packagePath: string;
  packageBytes: number;
  packageSha256: string;
  manifestPath: string;
  files: Array<Record<string, unknown>>;
}
export interface BuildEpubPackageOptions { projectRoot: string; sourcePath: string; outputDir?: string; }
export interface EpubPackageResult extends CreativeOperationResult {
  format: 'epub-3';
  title: string;
  author: string;
  chapterCount: number;
  epubPath: string;
  epubBytes: number;
  epubSha256: string;
  previewPath: string;
  manifestPath: string;
  validation: { mimetype: true; container: boolean; packageDocument: true; navigation: true };
}
export const PRIMETECH_ICON_COLORWAY_IDS: readonly IconColorwayId[];
export const PRIMETECH_ICON_SHAPES: readonly ('bare' | 'circle' | 'squircle')[];
export const PRIMETECH_ICON_SIZES: readonly number[];
export function buildIconFamily(options: BuildIconFamilyOptions): Promise<IconFamilyResult>;
export function buildTypefacePackage(options: BuildTypefacePackageOptions): Promise<TypefacePackageResult>;
export function buildSpriteAtlas(options: BuildSpriteAtlasOptions): Promise<SpriteAtlasResult>;
export function compareVisuals(options: CompareVisualsOptions): Promise<VisualComparisonResult>;
export function buildDesignSystemPackage(options: BuildDesignSystemPackageOptions): Promise<DesignSystemPackageResult>;
export function packageCreativeAssets(options: PackageCreativeAssetsOptions): Promise<CreativeAssetPackageResult>;
export function buildEpubPackage(options: BuildEpubPackageOptions): Promise<EpubPackageResult>;

export type {
  ResponsiveQaDeviceProfile,
  ResponsiveQaWorkflow,
  ResponsiveQaRunInput,
  ResponsiveQaRunResult,
} from '../index.js';
export {
  RESPONSIVE_QA_DEVICE_PROFILES,
  validateResponsiveQaWorkflow,
  runResponsiveVisualQa,
} from '../index.js';

export interface PrepareSvgOptions {
  projectRoot: string;
  sourceSvgPath: string;
  outputDir?: string;
  /** Padding around the artwork as a fraction of its longest side. Default 0.08. */
  padding?: number;
  /** Fit to a square canvas centered on the artwork. Default true. */
  square?: boolean;
}
export interface SvgPrepareFinding { severity: 'warn' | 'info'; code: string; message: string; }
export interface SvgPreparePaletteColor { hex: string; count: number; contrastOnWhite: number; contrastOnBlack: number; }
export interface SvgPrepareOutput { path: string; contentType: string; bytes: number; sha256: string; }
export interface SvgPrepareResult extends CreativeOperationResult {
  status: 'pass' | 'review';
  outputDir: string;
  manifestPath: string;
  source: { path: string; bytes: number; sha256: string; originalPreserved: true };
  prepared: { path: string; bytes: number; sha256: string; viewBox: number[]; sourceViewBox: number[]; square: boolean };
  sanitize: { removed: Array<{ code: string; count: number }> };
  palette: SvgPreparePaletteColor[];
  features: { text: boolean; embeddedRaster: boolean; gradients: boolean; filters: boolean; currentColor: boolean; fullBleedBackground: boolean };
  legibility: { ink16: number; ink32: number; sparseAt16: boolean };
  findings: SvgPrepareFinding[];
  outputs: SvgPrepareOutput[];
}
/** Sanitize, optimize and normalize an SVG master (any source, including AI-generated) into a clean, fitted, checksummed one. */
export function prepareSvg(options: PrepareSvgOptions): Promise<SvgPrepareResult>;

export interface MarkCandidateInput { id?: string; label?: string; svg: string }
export interface ProposeMarksOptions { projectRoot: string; brand: string; candidates: MarkCandidateInput[]; referencePath?: string; outputDir?: string }
export interface MarkCandidateResult { id: string; label: string; ok: boolean; status: 'pass' | 'review' | 'rejected'; warnings: number; findings?: string[]; ink16: number; ink32?: number; palette?: string[]; preparedPath?: string; preparedSha256?: string; error?: string }
export interface MarkProposalResult { ok: boolean; outputDir: string; manifestPath: string; schema: 'primetech.mark-proposal.v1'; brand: string; reference: string | null; order: string[]; candidates: MarkCandidateResult[]; sheet: string | null; selected: { candidate: string; mark: string } | null }
export function proposeMarks(options: ProposeMarksOptions): Promise<MarkProposalResult>;
export interface SelectMarkOptions { projectRoot: string; brand: string; proposalDir: string; candidateId: string; acceptReview?: boolean; brandDir?: string }
export interface SelectMarkResult { ok: true; schema: 'primetech.brand-mark.v1'; brand: string; mark: { path: string; sha256: string; previousSha256: string | null }; selectedFrom: { proposal: string; candidate: string; label: string; status: string; findings: string[]; acceptedReview: boolean }; palette: string[]; recordPath: string }
export function selectMark(options: SelectMarkOptions): Promise<SelectMarkResult>;
export interface BuildWordmarkOptions { projectRoot: string; brand: string; text: string; fontPath: string; letterSpacing?: number; outputDir?: string }
export interface WordmarkResult extends SvgPrepareResult { wordmark: { schema: 'primetech.wordmark.v1'; brand: string; text: string; font: { path: string; sha256: string; family: string | null }; letterSpacing: number; outlined: true }; wordmarkPath: string }
export function buildWordmark(options: BuildWordmarkOptions): Promise<WordmarkResult>;

export interface BuildLockupOptions { projectRoot: string; brand: string; layout?: 'horizontal' | 'stacked'; markPath?: string; wordmarkPath?: string; gap?: number; wordmarkScale?: number; outputDir?: string }
export interface LockupResult extends SvgPrepareResult { lockup: { layout: 'horizontal' | 'stacked'; path: string; mark: string; wordmark: string } }
export function buildLockup(options: BuildLockupOptions): Promise<LockupResult>;
export interface ExportBrandAssetsOptions { projectRoot: string; brand: string; markPath?: string; lockupPath?: string; background?: string; darkBackground?: string; monoDark?: string; monoLight?: string; outputDir?: string }
export interface BrandExportOutput { path: string; purpose: string; contentType: string; bytes: number; sha256: string }
export interface BrandExportResult { ok: true; schema: 'primetech.brand-export.v1'; brand: string; outputDir: string; manifestPath: string; mark: { path: string; sha256: string }; lockup: { used: boolean; path?: string }; colors: Record<string, string>; outputs: BrandExportOutput[] }
export function exportBrandAssets(options: ExportBrandAssetsOptions): Promise<BrandExportResult>;
export type RasterOperation =
  | { op: 'trim'; threshold?: number }
  | { op: 'resize'; width?: number; height?: number; fit?: 'inside' | 'cover' | 'contain' | 'fill' }
  | { op: 'pad'; ratio?: number; px?: number; background?: string }
  | { op: 'square'; background?: string }
  | { op: 'flatten'; background?: string }
  | { op: 'removeBackground'; color?: string; tolerance?: number; feather?: number }
  | { op: 'recolor'; color: string };
export interface TransformRasterOptions { projectRoot: string; sourcePath: string; operations: RasterOperation[]; outputPath?: string; format?: 'png' | 'webp' | 'jpeg'; quality?: number }
export interface TransformRasterResult { ok: true; schema: 'primetech.raster-transform.v1'; source: { path: string; sha256: string; width: number; height: number; originalPreserved: true }; output: { path: string; sha256: string; width: number; height: number; format: string; bytes: number; hasAlpha: boolean }; operations: Array<{ op: string; params: Record<string, unknown>; width: number; height: number }>; recordPath: string }
export function transformRaster(options: TransformRasterOptions): Promise<TransformRasterResult>;
export const RASTER_OPERATIONS: readonly string[];
export interface LayoutBox { x: number; y: number; w: number; h: number }
export type LayoutLayer =
  | { id?: string; type: 'rect'; box: LayoutBox; fill: string; radius?: number; opacity?: number; hidden?: boolean }
  | { id?: string; type: 'text'; box: LayoutBox; text: string; fill?: string; align?: 'left' | 'center' | 'right'; letterSpacing?: number; maxSize?: number; hidden?: boolean }
  | { id?: string; type: 'svg' | 'image'; box: LayoutBox; path: string; fit?: 'contain' | 'cover'; color?: string; hidden?: boolean };
export interface LayoutDocument { background?: string; layers: LayoutLayer[]; variants?: Record<string, Record<string, Partial<LayoutLayer>>> }
export type LayoutFormat = string | { id: string; width: number; height: number };
export interface RenderLayoutOptions { projectRoot: string; name: string; document: LayoutDocument; formats: LayoutFormat[]; fontPath?: string; outputDir?: string }
export interface RenderLayoutResult { ok: true; schema: 'primetech.layout.v1'; name: string; outputDir: string; manifestPath: string; outputs: Array<{ format: string; width: number; height: number; svg: { path: string; sha256: string; bytes: number }; png: { path: string; sha256: string; bytes: number } }> }
export function renderLayout(options: RenderLayoutOptions): Promise<RenderLayoutResult>;
export const FORMAT_PRESETS: Readonly<Record<string, { width: number; height: number }>>;

export type IconSetShape = 'bare' | 'circle' | 'squircle' | 'square';
export interface IconSetColorway { id: string; label?: string; caption?: string; background?: string; foreground?: string; facets?: string[]; markInset?: number }
export interface BuildIconSetOptions { projectRoot: string; brand: string; markPath?: string; colorways: IconSetColorway[]; shapes?: IconSetShape[]; sizes?: number[]; outputDir?: string; fontPath?: string; boardTitle?: string }
export interface IconSetResult { ok: true; schema: 'primetech.iconset.v1'; brand: string; outputDir: string; manifestPath: string; source: { path: string; sha256: string; originalPreserved: true; facets: string[] | 'single-color' }; shapes: IconSetShape[]; sizes: number[]; findings: Array<{ severity: string; code: string; colorway?: string }>; board: { path: string; sha256: string } | null; outputs: Array<{ path: string; contentType: string; bytes: number; sha256: string; colorway: string; shape: IconSetShape; size?: number }>; outputCount: number }
export function buildIconSet(options: BuildIconSetOptions): Promise<IconSetResult>;
export const ICONSET_SHAPES: readonly IconSetShape[];
export const ICONSET_DEFAULT_SIZES: readonly number[];
export interface SheetCell { path: string; backdrop?: 'checker' | 'none' | string }
export interface SheetRow { label?: string; caption?: string; cells: SheetCell[] }
export interface RenderSheetOptions { projectRoot: string; name: string; title: string; subtitle?: string; columns?: Array<{ label?: string; caption?: string }>; rows: SheetRow[]; fontPath: string; cell?: number; theme?: Record<string, string>; footer?: string; outputDir?: string }
export interface RenderSheetResult { ok: true; schema: 'primetech.sheet.v1'; name: string; width: number; height: number; rows: number; columns: number; outputDir: string; manifestPath: string; svg: { path: string; sha256: string }; png: { path: string; sha256: string } }
export function renderSheet(options: RenderSheetOptions): Promise<RenderSheetResult>;
export interface CompanionState { id: string; label?: string; description?: string }
export interface CompanionSpecInput { id: string; name?: string; species: string; role: string; personality: string; tagline?: string; appearance?: string; referencePath?: string; heroPath?: string; traits?: string[]; useCases?: string[]; contexts?: string[]; frame?: { size?: number; perState?: number }; states?: CompanionState[] }
export interface CompanionPlanResult { ok: true; companionDir: string; specPath: string; id: string; stateCount: number; totalFrames: number; prompts: Array<{ state: string; frames: string[]; prompt: string }> }
export function planCompanion(options: { projectRoot: string; spec: CompanionSpecInput; companionDir?: string }): Promise<CompanionPlanResult>;
export interface SliceCompanionOptions { projectRoot: string; id?: string; companionDir?: string; state: string; sourcePath: string; cols?: number; rows?: number; inset?: number; tolerance?: number; margin?: number; align?: 'bottom' | 'center'; scale?: number }
export interface SliceCompanionResult { ok: true; companion: string; state: string; frames: Array<{ path: string; sha256: string; bytes: number }>; scale: number; recordPath: string }
export function sliceCompanionFrames(options: SliceCompanionOptions): Promise<SliceCompanionResult>;
export interface ValidateCompanionResult { ok: boolean; status: 'pass' | 'review' | 'fail'; companion: string; expected: { states: number; perState: number; size: number; total: number }; missing: number; states: Array<Record<string, unknown>>; findings: Array<{ severity: 'warn' | 'fail'; code: string; state?: string; frame?: number }>; recordPath: string }
export function validateCompanion(options: { projectRoot: string; id?: string; companionDir?: string; driftTolerance?: number }): Promise<ValidateCompanionResult>;
export interface CompanionSheetResult { ok: true; companion: string; width: number; height: number; svg: { path: string; sha256: string }; png: { path: string; sha256: string } }
export function renderCompanionSheet(options: { projectRoot: string; id?: string; companionDir?: string; fontPath: string; theme?: Record<string, string>; brandLine?: string; outputDir?: string }): Promise<CompanionSheetResult>;
export function normalizeCompanionSpec(input: CompanionSpecInput): Required<Pick<CompanionSpecInput, 'id' | 'species' | 'role' | 'personality'>> & Record<string, unknown>;
export function companionPrompts(spec: ReturnType<typeof normalizeCompanionSpec>): Array<{ state: string; frames: string[]; prompt: string }>;
export function frameName(id: string, state: string, index: number): string;
export const COMPANION_DEFAULT_STATES: readonly CompanionState[];
