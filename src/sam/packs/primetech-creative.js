import { defineSamOperation } from '../define.js';
import { primetech } from '../../plugins/primetech-optional.js';

const { PRIMETECH_ICON_COLORWAY_IDS = [], buildIconFamily, prepareSvg, proposeMarks, selectMark, buildWordmark, buildLockup, exportBrandAssets, transformRaster, renderLayout, buildIconSet, renderSheet, planCompanion, sliceCompanionFrames, validateCompanion, renderCompanionSheet, buildTypefacePackage, buildSpriteAtlas, compareVisuals, runResponsiveVisualQa, buildDesignSystemPackage, packageCreativeAssets, buildEpubPackage, createProductionBoard, getProductionBoard, listProductionBoards, beginGeneration, completeGeneration, failGeneration, resumeProductionBoard } = primetech || {};

export const PRIMETECH_CREATIVE_OPERATION_IDS = Object.freeze([
  'primetech.iconset.build',
  'primetech.sheet.render',
  'primetech.companion.plan',
  'primetech.companion.slice',
  'primetech.companion.validate',
  'primetech.companion.sheet',
  'primetech.lockup.build',
  'primetech.brand.export',
  'primetech.raster.transform',
  'primetech.layout.render',
  'primetech.mark.propose',
  'primetech.mark.select',
  'primetech.wordmark.build',
  'primetech.svg.prepare',
  'primetech.icon-family.build',
  'primetech.typeface.package',
  'primetech.sprite-atlas.build',
  'primetech.visuals.compare',
  'primetech.visual-qa.responsive',
  'primetech.design-system.package',
  'primetech.assets.package',
  'primetech.ebook.package',
  'primetech.production-board.manage',
]);

const optionalPath = { type: 'string', minLength: 1, maxLength: 240 };
const outputSchema = {
  type: 'object',
  properties: { ok: { type: 'boolean' } },
  required: ['ok'],
  additionalProperties: true,
};
const colorwaySchema = {
  type: 'object',
  required: ['id', 'foreground', 'background'],
  properties: {
    id: { type: 'string', enum: [...PRIMETECH_ICON_COLORWAY_IDS] },
    foreground: { type: 'string', pattern: '^#[0-9a-fA-F]{3,8}$' },
    background: { type: 'string', pattern: '^#[0-9a-fA-F]{3,8}$' },
  },
  additionalProperties: false,
};

export const PRIMETECH_CREATIVE_INPUT_SCHEMAS = Object.freeze({
  iconFamily: {
    type: 'object', required: ['sourceSvgPath', 'colorways'],
    properties: {
      sourceSvgPath: optionalPath,
      outputDir: optionalPath,
      colorways: { type: 'array', minItems: 8, maxItems: 8, items: colorwaySchema },
      sizes: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'integer', minimum: 16, maximum: 4096 } },
    }, additionalProperties: false,
  },
  iconsetBuild: {
    type: 'object', required: ['brand', 'colorways'],
    properties: {
      brand: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }, markPath: optionalPath, outputDir: optionalPath, fontPath: optionalPath, boardTitle: { type: 'string', maxLength: 120 },
      shapes: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'string', enum: ['bare', 'circle', 'squircle', 'square'] } },
      sizes: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'integer', minimum: 16, maximum: 4096 } },
      colorways: { type: 'array', minItems: 1, maxItems: 24, items: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }, label: { type: 'string', maxLength: 60 }, caption: { type: 'string', maxLength: 120 }, background: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, foreground: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, facets: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' } }, markInset: { type: 'number', minimum: 0.05, maximum: 0.35 } }, additionalProperties: false } },
    }, additionalProperties: false,
  },
  sheetRender: {
    type: 'object', required: ['name', 'title', 'rows', 'fontPath'],
    properties: {
      name: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }, title: { type: 'string', maxLength: 120 }, subtitle: { type: 'string', maxLength: 200 }, footer: { type: 'string', maxLength: 300 }, fontPath: optionalPath, outputDir: optionalPath,
      cell: { type: 'integer', minimum: 48, maximum: 400 }, theme: { type: 'object' },
      columns: { type: 'array', maxItems: 8, items: { type: 'object', properties: { label: { type: 'string', maxLength: 60 }, caption: { type: 'string', maxLength: 80 } }, additionalProperties: false } },
      rows: { type: 'array', minItems: 1, maxItems: 40, items: { type: 'object', required: ['cells'], properties: { label: { type: 'string', maxLength: 80 }, caption: { type: 'string', maxLength: 120 }, cells: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', required: ['path'], properties: { path: optionalPath, backdrop: { type: 'string', maxLength: 16 } }, additionalProperties: false } } }, additionalProperties: false } },
    }, additionalProperties: false,
  },
  companionPlan: {
    type: 'object', required: ['spec'],
    properties: { companionDir: optionalPath, spec: { type: 'object', required: ['id', 'species', 'role', 'personality'], properties: {
      id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }, name: { type: 'string', maxLength: 60 }, species: { type: 'string', maxLength: 80 }, role: { type: 'string', maxLength: 100 }, personality: { type: 'string', maxLength: 240 }, tagline: { type: 'string', maxLength: 320 }, appearance: { type: 'string', maxLength: 600 }, referencePath: optionalPath, heroPath: optionalPath,
      traits: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 40 } }, useCases: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 40 } }, contexts: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 40 } },
      frame: { type: 'object', properties: { size: { type: 'integer', minimum: 64, maximum: 2048 }, perState: { type: 'integer', minimum: 1, maximum: 24 } }, additionalProperties: false },
      states: { type: 'array', maxItems: 24, items: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }, label: { type: 'string', maxLength: 40 }, description: { type: 'string', maxLength: 200 } }, additionalProperties: false } },
    }, additionalProperties: false } }, additionalProperties: false,
  },
  companionSlice: {
    type: 'object', required: ['state', 'sourcePath'],
    properties: { id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }, companionDir: optionalPath, state: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }, sourcePath: optionalPath, cols: { type: 'integer', minimum: 1, maximum: 24 }, rows: { type: 'integer', minimum: 1, maximum: 24 }, inset: { type: 'integer', minimum: 0, maximum: 200 }, tolerance: { type: 'integer', minimum: 1, maximum: 120 }, margin: { type: 'number', minimum: 0, maximum: 0.3 }, align: { type: 'string', enum: ['bottom', 'center'] }, scale: { type: 'number', minimum: 0.01, maximum: 20 } }, additionalProperties: false,
  },
  companionValidate: {
    type: 'object', required: [],
    properties: { id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }, companionDir: optionalPath, driftTolerance: { type: 'number', minimum: 0.01, maximum: 0.5 } }, additionalProperties: false,
  },
  companionSheet: {
    type: 'object', required: ['fontPath'],
    properties: { id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }, companionDir: optionalPath, fontPath: optionalPath, brandLine: { type: 'string', maxLength: 80 }, theme: { type: 'object' }, outputDir: optionalPath }, additionalProperties: false,
  },
  lockupBuild: {
    type: 'object', required: ['brand'],
    properties: { brand: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }, layout: { type: 'string', enum: ['horizontal', 'stacked'] }, markPath: optionalPath, wordmarkPath: optionalPath, gap: { type: 'number', minimum: 0, maximum: 1 }, wordmarkScale: { type: 'number', minimum: 0.1, maximum: 1 }, outputDir: optionalPath }, additionalProperties: false,
  },
  brandExport: {
    type: 'object', required: ['brand'],
    properties: { brand: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }, markPath: optionalPath, lockupPath: optionalPath, background: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, darkBackground: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, monoDark: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, monoLight: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, outputDir: optionalPath }, additionalProperties: false,
  },
  rasterTransform: {
    type: 'object', required: ['sourcePath', 'operations'],
    properties: {
      sourcePath: optionalPath, outputPath: optionalPath, format: { type: 'string', enum: ['png', 'webp', 'jpeg'] }, quality: { type: 'integer', minimum: 40, maximum: 100 },
      operations: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', required: ['op'], properties: { op: { type: 'string', enum: ['trim', 'resize', 'pad', 'square', 'flatten', 'removeBackground', 'recolor'] } }, additionalProperties: true } },
    }, additionalProperties: false,
  },
  layoutRender: {
    type: 'object', required: ['name', 'document', 'formats'],
    properties: {
      name: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }, fontPath: optionalPath, outputDir: optionalPath,
      formats: { type: 'array', minItems: 1, maxItems: 12, items: { type: ['string', 'object'] } },
      document: { type: 'object', required: ['layers'], properties: { background: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, layers: { type: 'array', minItems: 1, maxItems: 60, items: { type: 'object', required: ['type', 'box'], properties: { id: { type: 'string' }, type: { type: 'string', enum: ['rect', 'text', 'svg', 'image'] }, box: { type: 'object', required: ['x', 'y', 'w', 'h'], properties: { x: { type: 'number', minimum: 0, maximum: 1 }, y: { type: 'number', minimum: 0, maximum: 1 }, w: { type: 'number', minimum: 0.001, maximum: 1 }, h: { type: 'number', minimum: 0.001, maximum: 1 } }, additionalProperties: false } }, additionalProperties: true } }, variants: { type: 'object' } }, additionalProperties: false },
    }, additionalProperties: false,
  },
  markPropose: {
    type: 'object', required: ['brand', 'candidates'],
    properties: {
      brand: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' },
      candidates: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', required: ['svg'], properties: { id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' }, label: { type: 'string', maxLength: 120 }, svg: { type: 'string', maxLength: 524288 } }, additionalProperties: false } },
      referencePath: optionalPath,
      outputDir: optionalPath,
    }, additionalProperties: false,
  },
  markSelect: {
    type: 'object', required: ['brand', 'proposalDir', 'candidateId'],
    properties: {
      brand: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' },
      proposalDir: optionalPath,
      candidateId: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' },
      acceptReview: { type: 'boolean' },
      brandDir: optionalPath,
    }, additionalProperties: false,
  },
  wordmarkBuild: {
    type: 'object', required: ['brand', 'text', 'fontPath'],
    properties: {
      brand: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,79}$' },
      text: { type: 'string', minLength: 1, maxLength: 80 },
      fontPath: optionalPath,
      letterSpacing: { type: 'number', minimum: -0.2, maximum: 1 },
      outputDir: optionalPath,
    }, additionalProperties: false,
  },
  svgPrepare: {
    type: 'object', required: ['sourceSvgPath'],
    properties: {
      sourceSvgPath: optionalPath,
      outputDir: optionalPath,
      padding: { type: 'number', minimum: 0, maximum: 0.4 },
      square: { type: 'boolean' },
    }, additionalProperties: false,
  },
  typeface: {
    type: 'object', required: ['sourcePath'],
    properties: {
      sourcePath: optionalPath, outputDir: optionalPath,
      licenseText: { type: 'string', maxLength: 20000 },
      specimenText: { type: 'string', maxLength: 4000 },
    }, additionalProperties: false,
  },
  spriteAtlas: {
    type: 'object', required: ['framePaths'],
    properties: {
      framePaths: { type: 'array', minItems: 1, maxItems: 256, items: optionalPath },
      outputDir: optionalPath,
      columns: { type: 'integer', minimum: 1, maximum: 32 },
      cellWidth: { type: 'integer', minimum: 1, maximum: 4096 },
      cellHeight: { type: 'integer', minimum: 1, maximum: 4096 },
      padding: { type: 'integer', minimum: 0, maximum: 128 },
      fps: { type: 'integer', minimum: 1, maximum: 60 },
      loop: { type: 'boolean' },
    }, additionalProperties: false,
  },
  visualCompare: {
    type: 'object', required: ['referencePath', 'renderedPath'],
    properties: {
      referencePath: optionalPath, renderedPath: optionalPath, outputDir: optionalPath,
      pixelThreshold: { type: 'integer', minimum: 1, maximum: 255 },
      maxMeanAbsoluteError: { type: 'number', minimum: 0, maximum: 255 },
      maxChangedPixelRatio: { type: 'number', minimum: 0, maximum: 1 },
    }, additionalProperties: false,
  },
  responsiveQa: {
    type: 'object',
    properties: {
      baseUrl: { type: 'string', pattern: '^https?://', maxLength: 2048 },
      workflowId: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,79}$' },
      workflowCollectionPath: optionalPath,
      workflow: { type: 'object', additionalProperties: true },
      targetPreset: { type: 'string', minLength: 1, maxLength: 80 },
      routes: { type: 'array', maxItems: 80, items: { type: 'object', additionalProperties: true } },
      deviceProfileIds: { type: 'array', maxItems: 24, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 80 } },
      assertions: { type: 'object', additionalProperties: true },
      storageStatePath: optionalPath, outputDir: optionalPath, baselineDir: optionalPath,
      browserName: { type: 'string', enum: ['chromium', 'firefox', 'webkit'] },
      browserExecutablePath: optionalPath,
      headless: { type: 'boolean' }, fullPage: { type: 'boolean' },
      timeoutMs: { type: 'integer', minimum: 1000, maximum: 120000 },
      settleMs: { type: 'integer', minimum: 0, maximum: 5000 },
      locale: { type: 'string', minLength: 2, maxLength: 32 },
      colorScheme: { type: 'string', enum: ['light', 'dark', 'no-preference'] },
      extraHTTPHeaders: { type: 'object', additionalProperties: true },
    }, additionalProperties: false,
  },
  designSystem: {
    type: 'object', required: ['tokensPath'],
    properties: { tokensPath: optionalPath, outputDir: optionalPath, projectName: { type: 'string', minLength: 1, maxLength: 160 } },
    additionalProperties: false,
  },
  assetPackage: {
    type: 'object', required: ['assetPaths'],
    properties: {
      assetPaths: { type: 'array', minItems: 1, maxItems: 512, items: optionalPath },
      outputDir: optionalPath, packageName: { type: 'string', minLength: 1, maxLength: 120 },
    }, additionalProperties: false,
  },
  ebook: {
    type: 'object', required: ['sourcePath'],
    properties: { sourcePath: optionalPath, outputDir: optionalPath },
    additionalProperties: false,
  },
  productionBoard: {
    type: 'object', required: ['action'],
    properties: {
      action: { type: 'string', enum: ['create', 'get', 'list', 'begin', 'complete', 'fail', 'resume'] },
      title: { type: 'string', minLength: 1, maxLength: 160 },
      objective: { type: 'string', minLength: 1, maxLength: 1200 },
      brief: { type: 'string', maxLength: 12000 },
      projectId: { type: ['string', 'null'], maxLength: 160 },
      tags: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 48 } },
      boardId: { type: 'string', pattern: '^ptb_[a-f0-9]{24}$' },
      generationId: { type: 'string', minLength: 1, maxLength: 160 },
      idempotencyKey: { type: 'string', minLength: 1, maxLength: 200 },
      kind: { type: 'string', pattern: '^[a-z][a-z0-9_.-]{1,79}$' },
      generationBrief: { type: 'string', minLength: 1, maxLength: 8000 },
      prompt: { type: 'string', maxLength: 12000 },
      sourceRefs: { type: 'array', maxItems: 64, items: { type: 'string', maxLength: 1024 } },
      artifacts: { type: 'array', maxItems: 256, items: { type: 'object', additionalProperties: true } },
      quality: { type: 'object', additionalProperties: true },
      error: { type: 'object', required: ['code'], properties: { code: { type: 'string', minLength: 1, maxLength: 120 }, message: { type: 'string', maxLength: 1000 } }, additionalProperties: false },
      retryable: { type: 'boolean' },
      expectedRevision: { type: 'integer', minimum: 1 },
    }, additionalProperties: false,
  },
});

function defineCreativeOperation({ id, action, summary, purpose, skill, capability, schema, handler, execution, accepts, phases, artifacts, risk = 'write', status = 'experimental' }) {
  return defineSamOperation({
    id, module: 'primetech', action, summary, purpose, outcome: summary,
    description: summary,
    skill: { id: skill, help: true },
    accepts: accepts || ['brand-assets', 'svg', 'png', 'jpeg', 'webp', 'typeface-json', 'sprite-frames', 'design-tokens', 'epub-source'],
    phases: phases || ['validate-input', 'produce-artifacts', 'verify-output', 'write-manifest'],
    artifacts: artifacts || ['manifest', 'source-preserving-derivatives', 'quality-evidence'],
    execution: execution || { lanes: ['local'], model: 'never', network: 'none', sideEffects: 'local_write', embedding: 'never', provider_spend: 'never' },
    risk, status, capabilities: [capability],
    input_schema: schema, output_schema: outputSchema,
    handler,
  });
}

export function createPrimeTechCreativeOperations({ projectRoot } = {}) {
  if (!primetech) return [];
  if (typeof projectRoot !== 'string' || !projectRoot.startsWith('/')) throw new Error('primetech_project_root_binding_required');
  const root = projectRoot;
  return [
    defineCreativeOperation({
      id: 'primetech.iconset.build', action: 'build-icon-set',
      summary: 'Build a complete icon set from one master mark for any brand: any number of colorways with one color per facet, in bare, circle, squircle and square shapes, as SVG and PNG at chosen sizes, with transparency checks and an optional labeled board.',
      purpose: 'Produce whole logo and icon families (like multi-facet marks in several colorways) from a single approved master.',
      skill: 'primetech-iconography', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.iconsetBuild,
      handler: input => buildIconSet({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.sheet.render', action: 'render-sheet',
      summary: 'Render a labeled grid board from data: title, column headings and one row per item with images in cells (hex, checkerboard or no backdrop), using outlined text from a project font, as SVG and PNG.',
      purpose: 'Present icon families, colorways, variants and asset comparisons as an editable, regenerable board.',
      skill: 'primetech-brand-kit', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.sheetRender,
      handler: input => renderSheet({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.companion.plan', action: 'plan-companion',
      summary: 'Write the canonical companion spec (profile, traits, states, frame size and count) with exact frame filenames and consistent per-state image-generation prompts.',
      purpose: 'Make a companion or pet a data file that drives generation, slicing, validation and its production sheet.',
      skill: 'primetech-character-sprites', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.companionPlan,
      handler: input => planCompanion({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.companion.slice', action: 'slice-companion-frames',
      summary: 'Cut a generated strip or grid for one state into named, transparent, uniformly scaled and ground-aligned square frames, removing a flat background and preserving motion across frames.',
      purpose: 'Turn model-generated animation strips into production frames without hand cleanup.',
      skill: 'primetech-character-sprites', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.companionSlice,
      handler: input => sliceCompanionFrames({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.companion.validate', action: 'validate-companion',
      summary: 'Check every expected companion frame exists at the specified size with transparency and margins, and flag position or scale drift in stationary states.',
      purpose: 'Gate a companion pack before packing or publishing, with a written validation record.',
      skill: 'primetech-character-sprites', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.companionValidate,
      handler: input => validateCompanion({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.companion.sheet', action: 'render-companion-sheet',
      summary: 'Render the companion production sheet from its spec and frames: profile, traits, contexts, metadata, naming and the full state-by-frame map, as editable SVG and PNG.',
      purpose: 'Produce a reviewable production sheet that regenerates whenever the spec or frames change.',
      skill: 'primetech-character-sprites', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.companionSheet,
      handler: input => renderCompanionSheet({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.lockup.build', action: 'build-lockup',
      summary: 'Compose the brand mark and wordmark into a horizontal or stacked lockup SVG with controlled proportions, then sanitize and fit it.',
      purpose: 'Produce the primary logo lockups from the selected mark and wordmark.',
      skill: 'primetech-iconography', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.lockupBuild,
      handler: input => buildLockup({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.brand.export', action: 'export-brand-assets',
      summary: 'Produce the production asset set from the brand mark and lockup: favicon.svg/ico/png, apple-touch and Android and maskable icons, social avatar, OG, Twitter and LinkedIn banners (light and dark), mono variants, a head snippet and PWA icon manifest, all checksummed.',
      purpose: 'Turn an approved mark into everything a site, app and social profiles need.',
      skill: 'primetech-brand-kit', capability: 'media.export', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.brandExport,
      handler: input => exportBrandAssets({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.raster.transform', action: 'transform-raster',
      summary: 'Apply ordered deterministic edits to a raster (remove a uniform background while keeping interior areas, trim, pad, square, resize, flatten, recolor to a single color) and write a new file with a record; the source is never modified.',
      purpose: 'Clean up and adapt supplied or generated raster logos, photos and marks.',
      skill: 'primetech-iconography', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.rasterTransform,
      handler: input => transformRaster({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.layout.render', action: 'render-layout',
      summary: 'Render one design document (rectangles, outlined auto-fitted text, SVG and image layers in normalized boxes) to many formats at once, such as OG, Instagram post and story, banners and thumbnails, with per-format layer overrides for deliberate resizing; writes SVG and PNG per format.',
      purpose: 'Make social posts, banners and covers from the brand assets and reflow them across sizes.',
      skill: 'primetech-brand-kit', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.layoutRender,
      handler: input => renderLayout({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.mark.propose', action: 'propose-marks',
      summary: 'Compare several candidate logo or icon SVGs (written by the agent, supplied by the user, or redrawn from a reference raster) after sanitizing and fitting each: ranked side by side on light and dark backgrounds and at 32px and 16px, with a contact sheet.',
      purpose: 'Create a brand mark when no master exists: explore distinct vector candidates, see which hold up at real sizes, then choose. Nothing becomes the brand mark until primetech.mark.select.',
      skill: 'primetech-iconography', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.markPropose,
      handler: input => proposeMarks({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.mark.select', action: 'select-mark',
      summary: 'Promote one proposed candidate to the brand mark at brand/<brand>/<brand>-mark.svg, recording its provenance, review status and the previous mark checksum. A candidate that needs review requires acceptReview.',
      purpose: 'Make an approved candidate the brand master that icon, lockup and packaging builders use.',
      skill: 'primetech-iconography', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.markSelect,
      handler: input => selectMark({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.wordmark.build', action: 'build-wordmark',
      summary: 'Outline brand text with a project font into a real vector wordmark (no live text), then sanitize, fit and check it; works with no existing art.',
      purpose: 'Create a wordmark from type alone, with kerning and tracking, as a clean SVG master.',
      skill: 'primetech-iconography', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.wordmarkBuild,
      handler: input => buildWordmark({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.svg.prepare', action: 'prepare-svg',
      summary: 'Sanitize, optimize and fit any SVG master, including AI-generated logos and icons, to a clean centered viewBox; extract the palette with contrast ratios; and report 16px and 32px legibility, live text, embedded raster and background problems with checksummed previews.',
      purpose: 'Turn a rough or AI-generated vector into a trustworthy master before building icon families, lockups or exports, without altering the source file.',
      skill: 'primetech-iconography', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.svgPrepare,
      handler: input => prepareSvg({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.icon-family.build', action: 'build-icon-family',
      summary: 'Build a complete icon family from an approved SVG master: three shapes, eight named colorways, requested raster sizes, transparent-corner checks and a checksummed manifest.',
      purpose: 'Turn an approved vector mark into a consistent, production-ready icon family without altering the source master.',
      skill: 'primetech-iconography', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.iconFamily,
      handler: input => buildIconFamily({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.typeface.package', action: 'package-typeface',
      summary: 'Validate a Typeface Studio source document, compile and reparse a static TTF, generate specimen and source files, and package the verified typeface.',
      purpose: 'Convert designed glyph contours into a usable, verifiable font deliverable while preserving editable source geometry.',
      skill: 'primetech-type-design', capability: 'media.export', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.typeface,
      handler: input => buildTypefacePackage({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.sprite-atlas.build', action: 'build-sprite-atlas',
      summary: 'Pack ordered character or pet animation frames into a transparent sprite atlas with frame metadata and a controllable HTML preview.',
      purpose: 'Produce an editable, indexed sprite sheet and preview without changing the supplied source frames.',
      skill: 'primetech-character-sprites', capability: 'media.export', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.spriteAtlas,
      handler: input => buildSpriteAtlas({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.visuals.compare', action: 'compare-visuals',
      summary: 'Compare same-sized reference and rendered images, calculate pixel error metrics, and save diff, overlay and evidence report.',
      purpose: 'Provide measurable visual regression evidence without claiming semantic quality from pixel similarity alone.',
      skill: 'primetech-visual-qa', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.visualCompare,
      handler: input => compareVisuals({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.visual-qa.responsive', action: 'run-responsive-visual-qa',
      summary: 'Run a configurable Playwright acceptance matrix across phone, tablet, laptop, desktop and ultrawide viewports; capture screenshots, inspect responsive geometry and interactions, compare approved baselines and write an evidence report.',
      purpose: 'Replace single-width smoke checks with reusable, model-independent browser automation and explicit release evidence.',
      skill: 'primetech-visual-qa', capability: 'browser.capture', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.responsiveQa,
      accepts: ['browser-url', 'responsive-workflow', 'playwright-storage-state', 'screenshot', 'visual-baseline'],
      execution: { lanes: ['local'], model: 'never', network: 'optional', sideEffects: 'local_write', embedding: 'never', provider_spend: 'never' },
      handler: input => runResponsiveVisualQa({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.design-system.package', action: 'package-design-system',
      summary: 'Validate design tokens, calculate contrast ratios, generate CSS variables and documentation, and package the design system with source provenance.',
      purpose: 'Turn approved tokens into a portable design-system deliverable with explicit contrast evidence.',
      skill: 'primetech-design-systems', capability: 'design.write', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.designSystem,
      handler: input => buildDesignSystemPackage({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.assets.package', action: 'package-creative-assets',
      summary: 'Package selected creative assets with preserved source files, content hashes, metadata and a machine-readable delivery manifest.',
      purpose: 'Create a traceable handoff package from user-approved source assets and generated derivatives.',
      skill: 'primetech-creative-delivery', capability: 'media.export', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.assetPackage,
      handler: input => packageCreativeAssets({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.ebook.package', action: 'package-epub',
      summary: 'Validate a structured book source and generate an EPUB 3 archive, navigation, preview and integrity manifest.',
      purpose: 'Produce a standards-structured digital publication with source and archive verification.',
      skill: 'primetech-digital-publishing', capability: 'media.export', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.ebook,
      handler: input => buildEpubPackage({ projectRoot: root, ...input }),
    }),
    defineCreativeOperation({
      id: 'primetech.production-board.manage', action: 'manage-production-board',
      summary: 'Create, inspect and update a revisioned PrimeTech production board with idempotent generation receipts, quality gates, retryable failures and resumable work.',
      purpose: 'Keep multi-stage creative production traceable and recoverable without inventing progress or losing artifact lineage.',
      skill: 'primetech-brand-kit', capability: 'workflow.execute', schema: PRIMETECH_CREATIVE_INPUT_SCHEMAS.productionBoard,
      handler: async input => {
        const { action, generationBrief, ...data } = input;
        if (action === 'create') return createProductionBoard({ projectRoot: root, ...data });
        if (action === 'get') return getProductionBoard({ projectRoot: root, ...data });
        if (action === 'list') return listProductionBoards({ projectRoot: root });
        if (action === 'begin') return beginGeneration({ projectRoot: root, brief: generationBrief, ...data });
        if (action === 'complete') return completeGeneration({ projectRoot: root, ...data });
        if (action === 'fail') return failGeneration({ projectRoot: root, ...data });
        if (action === 'resume') return resumeProductionBoard({ projectRoot: root, ...data });
        throw new Error('production_board_action_invalid');
      },
    }),
  ];
}
