/**
 * Canonical PrimeTech creative-kind registry.
 *
 * Keep creation, gallery filtering, artifact labels and host routing derived
 * from this catalog. A kind is not advertised as a canvas editor merely
 * because it can appear in a gallery or be handed off to another workspace.
 */
export const CREATIVE_KIND_REGISTRY = [
  {
    type: "page",
    label: "Page",
    cardLabel: "Page",
    filterLabel: "Pages",
    createLabel: "Page",
    icon: "file-text",
    defaultName: "Untitled page",
    editor: "page-editor",
    supportsCanvasComments: false,
    launch: "creative-workspace",
    persistence: "creative-artifact",
  },
  {
    type: "document",
    label: "Document",
    cardLabel: "Document",
    filterLabel: "Documents",
    createLabel: "Document",
    icon: "file-text",
    defaultName: "Untitled document",
    editor: "document-editor",
    supportsCanvasComments: false,
    launch: "creative-workspace",
    persistence: "creative-artifact",
  },
  {
    type: "spreadsheet",
    label: "Spreadsheet",
    cardLabel: "Spreadsheet",
    filterLabel: "Spreadsheets",
    createLabel: "Sheets",
    icon: "table",
    defaultName: "Untitled spreadsheet",
    editor: "spreadsheet-editor",
    supportsCanvasComments: false,
    launch: "creative-workspace",
    persistence: "creative-artifact",
  },
  {
    type: "slides",
    label: "Slides",
    cardLabel: "Slides",
    filterLabel: "Slides",
    createLabel: "Slides",
    icon: "presentation",
    defaultName: "Untitled presentation",
    editor: "slides-editor",
    supportsCanvasComments: true,
    launch: "creative-workspace",
    persistence: "creative-artifact",
  },
  {
    type: "design",
    label: "Design",
    cardLabel: "Design",
    filterLabel: "Design",
    createLabel: "Design",
    icon: "palette",
    defaultName: "Untitled design",
    editor: "canvas-engine",
    supportsCanvasComments: true,
    launch: "creative-workspace",
    persistence: "creative-artifact",
  },
  {
    type: "system",
    label: "Design System",
    cardLabel: "Design System",
    filterLabel: "Design System",
    createLabel: "Design System",
    icon: "component",
    defaultName: "Untitled design system",
    editor: "design-system-editor",
    supportsCanvasComments: false,
    launch: "creative-workspace",
    persistence: "creative-artifact",
  },
  {
    type: "whiteboard",
    label: "Whiteboard",
    cardLabel: "Whiteboard",
    filterLabel: "Whiteboard",
    createLabel: "Whiteboard",
    icon: "sticky-note",
    defaultName: "Untitled whiteboard",
    editor: "canvas-engine",
    supportsCanvasComments: true,
    launch: "creative-workspace",
    persistence: "creative-artifact",
  },
  {
    // New Code work is owned by Work IDE; the artifact model retains legacy
    // CodeDocument compatibility while older catalog records are migrated.
    type: "code",
    label: "Code",
    cardLabel: "Code",
    filterLabel: "Code",
    createLabel: "Create in Code",
    icon: "code",
    defaultName: "Untitled code project",
    editor: "work-ide",
    supportsCanvasComments: false,
    launch: "work-ide",
    persistence: "work-ide",
  },
] as const;

export type CreativeKindDefinition = (typeof CREATIVE_KIND_REGISTRY)[number];
export type CreativeType = CreativeKindDefinition["type"];

export function isCreativeType(value: unknown): value is CreativeType {
  return typeof value === "string" && CREATIVE_KIND_REGISTRY.some((kind) => kind.type === value);
}

export function getCreativeKind(type: CreativeType): CreativeKindDefinition {
  const kind = CREATIVE_KIND_REGISTRY.find((candidate) => candidate.type === type);
  if (!kind) throw new Error(`Unknown creative kind: ${String(type)}`);
  return kind;
}

export function getCreativeKindLabel(type: CreativeType): string {
  return getCreativeKind(type).label;
}
