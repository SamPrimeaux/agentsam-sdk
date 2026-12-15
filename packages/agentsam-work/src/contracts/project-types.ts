/**
 * Single source of truth for Work project types.
 *
 * A project has a real-world `projectType`, a type-defined `phase`, and one
 * universal lifecycle `status`. Phases and typed detail fields live here, not
 * in database CHECK constraints, so adding a type never needs a migration.
 * Server validation and the editor UI are both generated from this manifest.
 */
export const WORK_PROJECT_LIFECYCLE = ["proposed", "active", "on_hold", "closed"] as const;
export type WorkProjectLifecycle = (typeof WORK_PROJECT_LIFECYCLE)[number];

export type WorkProjectFieldKind = "text" | "date" | "url" | "number";
export type WorkProjectFieldDef = { key: string; label: string; kind: WorkProjectFieldKind; placeholder?: string };
export type WorkProjectPhaseDef = { id: string; label: string };
export type WorkProjectTypeDef = {
  id: string;
  label: string;
  phases: WorkProjectPhaseDef[];
  /** Keys stored in `details_json`. Values are validated by kind on the server. */
  fields: WorkProjectFieldDef[];
};

const phases = (...pairs: [string, string][]): WorkProjectPhaseDef[] => pairs.map(([id, label]) => ({ id, label }));

export const WORK_PROJECT_TYPE_MANIFEST: WorkProjectTypeDef[] = [
  {
    id: "architectural",
    label: "Architectural / construction",
    phases: phases(
      ["schematic", "Schematic design"],
      ["design_development", "Design development"],
      ["construction_documents", "Construction documents"],
      ["permitting", "Permitting"],
      ["construction", "Construction"],
      ["closeout", "Closeout"],
    ),
    fields: [
      { key: "client_name", label: "Client", kind: "text" },
      { key: "site_address", label: "Site address", kind: "text" },
      { key: "permit_number", label: "Permit number", kind: "text" },
      { key: "gross_area_sqft", label: "Gross area (sq ft)", kind: "number" },
    ],
  },
  {
    id: "software_app",
    label: "Software app",
    phases: phases(["discovery", "Discovery"], ["build", "Build"], ["qa", "QA"], ["live", "Live"]),
    fields: [
      { key: "github_repo", label: "Repository", kind: "text", placeholder: "owner/repo" },
      { key: "git_branch", label: "Branch", kind: "text" },
      { key: "production_url", label: "Production URL", kind: "url" },
    ],
  },
  {
    id: "client_site",
    label: "Client site",
    phases: phases(["discovery", "Discovery"], ["design", "Design"], ["build", "Build"], ["live", "Live"]),
    fields: [
      { key: "client_name", label: "Client", kind: "text" },
      { key: "production_url", label: "Production URL", kind: "url" },
      { key: "launch_date", label: "Launch date", kind: "date" },
    ],
  },
  {
    id: "agent_workflow",
    label: "Agent workflow",
    phases: phases(["design", "Design"], ["build", "Build"], ["testing", "Testing"], ["live", "Live"]),
    fields: [{ key: "github_repo", label: "Repository", kind: "text", placeholder: "owner/repo" }],
  },
  {
    id: "brand",
    label: "Brand",
    phases: phases(["discovery", "Discovery"], ["identity", "Identity"], ["rollout", "Rollout"], ["maintained", "Maintained"]),
    fields: [{ key: "client_name", label: "Client", kind: "text" }],
  },
];

export const WORK_PROJECT_TYPES: string[] = WORK_PROJECT_TYPE_MANIFEST.map((t) => t.id);
export const DEFAULT_WORK_PROJECT_TYPE = "software_app";

export const workProjectTypeDef = (id: string | null | undefined): WorkProjectTypeDef =>
  WORK_PROJECT_TYPE_MANIFEST.find((t) => t.id === id) ??
  WORK_PROJECT_TYPE_MANIFEST.find((t) => t.id === DEFAULT_WORK_PROJECT_TYPE)!;

export const defaultWorkProjectPhase = (type: string | null | undefined): string => workProjectTypeDef(type).phases[0].id;

export const isWorkProjectPhase = (type: string | null | undefined, phase: string): boolean =>
  workProjectTypeDef(type).phases.some((p) => p.id === phase);

/** Keep only the fields the type declares, coerced by kind. Unknown keys are preserved by callers, not here. */
export function normalizeWorkProjectDetail(def: WorkProjectFieldDef, value: unknown): string | number | null {
  if (value === null || value === undefined || value === "") return null;
  if (def.kind === "number") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  const s = String(value).trim();
  if (!s) return null;
  if (def.kind === "date") return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
  return s;
}
