import {
  Archive,
  ArrowUpDown,
  CalendarRange,
  Check,
  Copy,
  ExternalLink,
  Folder,
  MoreHorizontal,
  Pin,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { WorkCapabilities, WorkNavigate, WorkProject, WorkProjectInput, WorkTicket, WorkArtifact } from "../../contracts/index";
import { ProjectPortfolio } from "../ProjectPortfolio";
import type { WorkActions } from "../actions";
import { ProjectCreateDialog, ProjectDeleteDialog, ProjectEditor } from "../ProjectEditor";
import { Empty, ErrorLine, useAction } from "../shared";

type Scope = "all" | "active" | "production" | "starred" | "archived";
type Sort = "updated" | "attention" | "progress" | "name";

export const statusTone = (status: string): "neutral" | "accent" | "success" | "warning" =>
  status === "production" ? "success" :
  status === "archived" || status === "maintenance" ? "neutral" :
  status === "qa" || status === "staging" ? "warning" : "accent";

function projectDateLabel(value?: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.floor((today - day) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return days + " days ago";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function ProjectsSurface({
  projects,
  loading = false,
  tickets = [],
  artifacts = [],
  onOpenTicket,
  capabilities,
  actions = {},
  onNavigate,
  headerActions,
  mediaLibraryHref,
  onRefreshAssets,
}: {
  projects: WorkProject[];
  loading?: boolean;
  tickets?: WorkTicket[];
  artifacts?: WorkArtifact[];
  onOpenTicket?: (ticket: WorkTicket) => void;
  capabilities?: WorkCapabilities["projects"];
  actions?: WorkActions;
  onNavigate: WorkNavigate;
  headerActions?: ReactNode;
  mediaLibraryHref?: string;
  onRefreshAssets?: () => Promise<unknown> | void;
}) {
  const [scope, setScope] = useState<Scope>("all");
  const [sort, setSort] = useState<Sort>("updated");
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const [view, setView] = useState<"list" | "timeline">("list");
  const [editing, setEditing] = useState<WorkProject | "new" | null>(null);
  const [removing, setRemoving] = useState<WorkProject | null>(null);
  const [removeIntent, setRemoveIntent] = useState<"archive" | "delete">("archive");
  const [menu, setMenu] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const { error, run } = useAction();
  const caps = capabilities ?? {
    create: Boolean(actions.createProject),
    update: Boolean(actions.updateProject),
    delete: Boolean(actions.deleteProject),
  };

  useEffect(() => {
    if (!menu && !sortOpen) return;
    const close = () => {
      setMenu(null);
      setSortOpen(false);
    };
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menu, sortOpen]);

  const counts = useMemo(() => ({
    all: projects.filter((project) => project.status !== "archived").length,
    active: projects.filter((project) => project.status !== "archived" && project.status !== "production").length,
    production: projects.filter((project) => project.status === "production").length,
    starred: projects.filter((project) => project.starred && project.status !== "archived").length,
    archived: projects.filter((project) => project.status === "archived").length,
  }), [projects]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return projects.filter((project) => {
      if (scope === "all" && project.status === "archived") return false;
      if (scope === "active" && (project.status === "archived" || project.status === "production")) return false;
      if (scope === "production" && project.status !== "production") return false;
      if (scope === "starred" && (!project.starred || project.status === "archived")) return false;
      if (scope === "archived" && project.status !== "archived") return false;
      return !needle || [
        project.name,
        project.description ?? "",
        project.objective ?? "",
        project.clientName ?? "",
        project.domain ?? "",
      ].join(" ").toLowerCase().includes(needle);
    }).sort((left, right) => {
      if (sort === "name") return left.name.localeCompare(right.name);
      if (sort === "progress") return right.progress - left.progress;
      if (sort === "attention") {
        const score = (project: WorkProject) =>
          project.status === "qa" || project.status === "staging" ? 0 :
          project.openTasks > 0 ? 1 : project.status === "production" ? 3 : 2;
        return score(left) - score(right) || (right.updatedAt || "").localeCompare(left.updatedAt || "");
      }
      return (right.updatedAt || "").localeCompare(left.updatedAt || "");
    });
  }, [projects, scope, query, sort]);

  const update = (id: string, patch: WorkProjectInput) =>
    run(async () => { await actions.updateProject?.(id, patch); });

  const projectHref = (project: WorkProject) => "/projects/" + encodeURIComponent(project.id);

  async function copyProjectLink(project: WorkProject) {
    const href = window.location.origin + projectHref(project);
    try {
      await navigator.clipboard.writeText(href);
      setNotice("Project link copied");
    } catch {
      setNotice("Clipboard access is unavailable in this browser");
    }
  }

  function openInNewTab(project: WorkProject) {
    window.open(projectHref(project), "_blank", "noopener,noreferrer");
  }

  return (
    <div className="aw-page aw-projects-page aw-projects">
      <header className="aw-projects__head">
        <h1>Projects</h1><span className="aw-sr-only">Current objective</span>
        <div className="aw-projects__actions">
          {searchOpen ? (
            <label className="aw-projects__search">
              <Search size={16}/>
              <input
                autoFocus
                aria-label="Search projects"
                placeholder="Search projects"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <button type="button" aria-label="Close search" onClick={() => { setSearchOpen(false); setQuery(""); }}><X size={15}/></button>
            </label>
          ) : (
            <button type="button" className="aw-projects__icon-button aw-projects__search-toggle" aria-label="Search projects" title="Search projects" onClick={() => setSearchOpen(true)}>
              <Search size={17}/>
            </button>
          )}
          <div className="aw-projects__sort" onClick={(event) => event.stopPropagation()}>
            <button
              type="button"
              className="aw-projects__icon-button"
              aria-label="Sort and filter projects"
              aria-haspopup="menu"
              aria-expanded={sortOpen}
              title="Sort and filter"
              onClick={() => setSortOpen((open) => !open)}
            >
              <ArrowUpDown size={17}/>
            </button>
            {sortOpen ? (
              <div className="aw-project-menu aw-projects__sort__menu" role="menu">
                <span className="aw-project-menu__label">Show</span>
                {([
                  ["all", "All", counts.all],
                  ["active", "Active", counts.active],
                  ["production", "Production", counts.production],
                  ["starred", "Starred", counts.starred],
                  ["archived", "Archived", counts.archived],
                ] as Array<[Scope, string, number]>).map(([value, label, count]) => (
                  <button key={value} type="button" role="menuitem" data-selected={scope === value} onClick={() => { setScope(value); setSortOpen(false); }}>
                    <span>{label}</span><small>{count}</small>{scope === value ? <Check size={14}/> : null}
                  </button>
                ))}
                <div className="aw-project-menu__divider"/>
                <span className="aw-project-menu__label">Sort by</span>
                {([
                  ["updated", "Recently updated"],
                  ["attention", "Needs attention"],
                  ["progress", "Most progressed"],
                  ["name", "Name A–Z"],
                ] as Array<[Sort, string]>).map(([value, label]) => (
                  <button key={value} type="button" role="menuitem" data-selected={sort === value} onClick={() => { setSort(value); setSortOpen(false); }}>
                    <span>{label}</span>{sort === value ? <Check size={14}/> : null}
                  </button>
                ))}
                <div className="aw-project-menu__divider"/>
                <button type="button" role="menuitem" onClick={() => { setView((current) => current === "list" ? "timeline" : "list"); setSortOpen(false); }}>
                  <span>{view === "list" ? "Portfolio timeline" : "Project list"}</span><CalendarRange size={14}/>
                </button>
              </div>
            ) : null}
          </div>
          {headerActions}
          {caps.create && actions.createProject ? (
            <button type="button" className="aw-projects__new" aria-label="+ New project" onClick={() => setEditing("new")}><Plus size={16}/><span>New project</span></button>
          ) : null}
        </div>
      </header>

      <nav className="aw-projects__scopes" aria-label="Filter projects">
        {([
          ["all", "All", counts.all],
          ["active", "Active", counts.active],
          ["production", "Production", counts.production],
          ["starred", "Pinned", counts.starred],
        ] as Array<[Scope, string, number]>).map(([value, label, count]) => (
          <button key={value} type="button" aria-pressed={scope === value} data-active={scope === value}
            onClick={() => setScope(value)}>
            <span>{label}</span><small>{count}</small>
          </button>
        ))}
      </nav>

      <ErrorLine message={error}/>
      {notice ? <div className="aw-projects__notice" role="status"><span>{notice}</span><button type="button" aria-label="Dismiss notification" onClick={() => setNotice("")}><X size={13}/></button></div> : null}

      {loading ? (
        <section className="aw-projects__grid" aria-label="Loading projects" aria-busy="true">
          {Array.from({ length: 6 }, (_, index) => <div key={index} className="aw-project-row aw-project-row--skeleton"><span/><span/></div>)}
        </section>
      ) : view === "timeline" && visible.length ? (
        <ProjectPortfolio projects={visible} tickets={tickets} onNavigate={onNavigate} onOpenTicket={onOpenTicket}/>
      ) : visible.length ? (
        <section className="aw-projects__grid" aria-label="Projects">
          {visible.map((project) => {
            return (
            <article
              key={project.id}
              className="aw-project-row"
              data-menu-open={menu === project.id ? "true" : "false"}
            >
              <button type="button" className="aw-project-row__open" onClick={() => onNavigate(projectHref(project))}>
                <span className="aw-project-row__icon"><Folder size={17} strokeWidth={1.8}/></span>
                <span className="aw-project-row__copy">
                  <strong>{project.name}</strong>
                  <small>{project.status === "archived" ? "Archived" : projectDateLabel(project.updatedAt) || "Project workspace"}</small>
                </span>
              </button>
              <div className="aw-project-row__actions">
                {caps.update ? (
                  <button
                    type="button"
                    className="aw-project-row__pin"
                    aria-label={project.starred ? "Unpin project" : "Pin project"}
                    title={project.starred ? "Unpin project" : "Pin project"}
                    aria-pressed={Boolean(project.starred)}
                    data-pinned={project.starred ? "true" : "false"}
                    onClick={() => void update(project.id, { starred: !project.starred })}
                  >
                    <Pin size={16} fill={project.starred ? "currentColor" : "none"}/>
                  </button>
                ) : null}
                {(caps.update || caps.delete) ? (
                  <div className="aw-project-row__menu" onClick={(event) => event.stopPropagation()}>
                    <button
                      type="button"
                      className="aw-project-row__more"
                      aria-label={"More actions for " + project.name}
                      aria-haspopup="menu"
                      aria-expanded={menu === project.id}
                      onClick={() => setMenu((current) => current === project.id ? null : project.id)}
                    >
                      <MoreHorizontal size={17}/>
                    </button>
                    {menu === project.id ? (
                      <div className="aw-project-menu aw-project-row__popover" role="menu">
                        <button type="button" role="menuitem" onClick={() => onNavigate(projectHref(project))}>Open project</button>
                        <button type="button" role="menuitem" onClick={() => openInNewTab(project)}>Open in new tab <ExternalLink size={14}/></button>
                        <button type="button" role="menuitem" onClick={() => void copyProjectLink(project)}>Copy link <Copy size={14}/></button>
                        <div className="aw-project-menu__divider"/>
                        {caps.update ? <button type="button" role="menuitem" onClick={() => { setMenu(null); void update(project.id, { starred: !project.starred }); }}>{project.starred ? "Unpin" : "Pin"}</button> : null}
                        {caps.update ? <button type="button" role="menuitem" onClick={() => { setMenu(null); setEditing(project); }}>Edit details</button> : null}
                        {caps.update && project.status === "archived" ? (
                          <button type="button" role="menuitem" onClick={() => { setMenu(null); void update(project.id, { status: "development" }); }}>Restore</button>
                        ) : null}
                        {caps.delete && project.status !== "archived" ? (
                          <button type="button" role="menuitem" onClick={() => { setMenu(null); setRemoveIntent("archive"); setRemoving(project); }}>Archive</button>
                        ) : null}
                        {caps.delete ? (
                          <button type="button" role="menuitem" data-danger onClick={() => { setMenu(null); setRemoveIntent("delete"); setRemoving(project); }}>Delete</button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </article>
            );
          })}
        </section>
      ) : (
        <div className="aw-projects__empty">
          <Empty
            title={projects.length ? "No projects here" : "No projects yet"}
            hint={projects.length ? "Try another filter or clear your search." : "Create a project to keep its work, context and sessions together."}
            action={caps.create && actions.createProject ? <button type="button" className="aw-projects__new" aria-label="+ New project" onClick={() => setEditing("new")}><Plus size={16}/><span>New project</span></button> : undefined}
          />
        </div>
      )}

      {editing === "new" ? (
        <ProjectCreateDialog
          onClose={() => setEditing(null)}
          onSave={async (input) => { await actions.createProject?.(input); }}
        />
      ) : editing ? (
        <ProjectEditor
          project={editing}
          coverImages={artifacts}
          mediaLibraryHref={mediaLibraryHref}
          onRefreshAssets={onRefreshAssets}
          onClose={() => setEditing(null)}
          onSave={async (input) => { await actions.updateProject?.(editing.id, input); }}
        />
      ) : null}

      <label className="aw-projects__mobile-search">
        <Search size={19}/>
        <input aria-label="Search projects" placeholder="Search projects" value={query} onChange={(event) => setQuery(event.target.value)}/>
        {query ? <button type="button" aria-label="Clear search" onClick={() => setQuery("")}><X size={17}/></button> : null}
      </label>

      {removing ? (
        <ProjectDeleteDialog
          project={removing}
          intent={removeIntent}
          onClose={() => setRemoving(null)}
          onArchive={removeIntent === "archive" && actions.deleteProject ? async () => { await actions.deleteProject?.(removing.id); } : undefined}
          onDelete={removeIntent === "delete" && actions.deleteProject ? async () => { await actions.deleteProject?.(removing.id, { hard: true }); } : undefined}
        />
      ) : null}
    </div>
  );
}
