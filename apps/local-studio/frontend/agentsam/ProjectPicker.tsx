import { useEffect, useState, type FormEvent } from 'react';
import { Check, ChevronDown, Folder, Plus, Search, X } from 'lucide-react';
import type { WorkProject } from '@inneranimalmedia/agentsam-work/contracts';
import { useWorkStore } from '@/lib/work/store';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

/**
 * Project selection uses the very same WorkHost as /admin/projects.
 * The chat's existing workProjectId stores its association; never replace
 * its local projectId, conversation ID, messages, or draft.
 */
export function ProjectPicker({ chatId, showTrigger = true }: { chatId: string; showTrigger?: boolean }) {
  const chats = useWorkStore(state => state.chats);
  const [revision, setRevision] = useState(0);
  const projectId = useWorkStore((state) => state.chats.find((chat) => chat.id === chatId)?.workProjectId);
  const [projects, setProjects] = useState<WorkProject[]>([]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = projects.find((project) => project.id === projectId);
  const activity = (id: string) => Math.max(0, ...chats.filter(chat => chat.workProjectId === id).map(chat => chat.updatedAt));
  const visible = projects
    .filter((project) => [project.name, project.description, project.clientName].some(value => value?.toLowerCase().includes(query.trim().toLowerCase())))
    .sort((a, b) => activity(b.id) - activity(a.id) || a.name.localeCompare(b.name));

  useEffect(() => {
    if (!open && !projectId) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    void import('@/components/work/LocalStudioWorkPage')
      .then(({ sharedLiveWorkHost }) => sharedLiveWorkHost().snapshot({ surface: 'projects' }))
      .then((snapshot) => { if (!cancelled) setProjects(snapshot.projects); })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'Could not load projects');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, projectId, revision]);

  async function assign(id: string | null) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const { sharedLiveWorkHost } = await import('@/components/work/LocalStudioWorkPage');
      const host = sharedLiveWorkHost();
      if (!host.assignProjectChat) throw new Error('Project chat linking is unavailable');
      await host.assignProjectChat(chatId, id);
      setOpen(false);
      setQuery('');
      window.dispatchEvent(new Event('agentsam:projects-changed'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not select project');
    } finally {
      setBusy(false);
    }
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    const title = name.trim();
    if (!title || busy) return;
    setBusy(true);
    setError('');
    try {
      const { sharedLiveWorkHost } = await import('@/components/work/LocalStudioWorkPage');
      const host = sharedLiveWorkHost();
      if (!host.createProject || !host.assignProjectChat) throw new Error('Project creation is unavailable');
      const project = await host.createProject({ name: title });
      await host.assignProjectChat(chatId, project.id);
      setProjects((current) => [project, ...current.filter((item) => item.id !== project.id)]);
      setOpen(false);
      setCreateOpen(false);
      setQuery('');
      setName('');
      window.dispatchEvent(new Event('agentsam:projects-changed'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create project');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener('agentsam:open-project-picker:' + chatId, show);
    return () => window.removeEventListener('agentsam:open-project-picker:' + chatId, show);
  }, [chatId]);

  return (
    <>
      <Popover
        modal={false}
        open={open}
        onOpenChange={next => {
          setOpen(next);
          if (next) setQuery('');
        }}
      >
        <div className="agentsam-project-picker">
          <PopoverTrigger asChild>
            <button
              type="button"
              className="agentsam-project-trigger"
              data-hidden-trigger={!showTrigger}
              aria-label="Choose project"
              aria-expanded={open}
              aria-hidden={!showTrigger}
              tabIndex={showTrigger ? undefined : -1}
              onClick={() => setCreateOpen(false)}
            >
              <Folder size={14} aria-hidden="true" />
              <span>{active?.name || (projectId ? (loading ? 'Loading project…' : 'Project unavailable') : 'Choose project')}</span>
              <ChevronDown size={13} aria-hidden="true" />
            </button>
          </PopoverTrigger>
        </div>
        <PopoverContent side="top" align="start" className="agentsam-project-menu">
          <label className="agentsam-picker-search agentsam-project-search">
            <Search size={15} aria-hidden="true" />
            <input
              aria-label="Search projects"
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search projects"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <div className="agentsam-project-options" aria-busy={loading || busy} role="group" aria-label="Projects">
            {loading ? <p role="status">Loading projects…</p> : null}
            {!loading && error ? (
              <div role="alert">
                <p>Projects are unavailable. {error}</p>
                <button type="button" className="agentsam-project-option" onClick={() => setRevision(value => value + 1)}>Retry loading projects</button>
              </div>
            ) : null}
            {projectId ? (
              <button type="button" className="agentsam-project-option" disabled={busy} onClick={() => void assign(null)}>
                <X size={15} aria-hidden="true" />
                <span>Don't work in a project</span>
              </button>
            ) : null}
            {!loading && !error && !query && visible.some(project => activity(project.id) > 0) ? (
              <p className="agentsam-project-section-label">Recent projects</p>
            ) : null}
            {!loading && !error && visible.map((project) => (
              <button
                type="button"
                key={project.id}
                onClick={() => void assign(project.id)}
                disabled={busy}
                className="agentsam-project-option"
                aria-pressed={project.id === projectId}
              >
                <Folder size={15} aria-hidden="true" />
                <span>
                  {project.name}
                  <small>{[project.status, project.clientName || project.description].filter(Boolean).join(' · ')}</small>
                </span>
                {project.id === projectId ? <Check size={15} aria-hidden="true" /> : null}
              </button>
            ))}
            {!loading && !error && !visible.length ? <p>No matching projects</p> : null}
          </div>
          <div className="agentsam-project-menu-footer">
            <button
              type="button"
              className="agentsam-project-new-trigger"
              onClick={() => {
                setOpen(false);
                setError('');
                setCreateOpen(true);
              }}
              disabled={busy || loading || Boolean(error)}
            >
              <Plus size={15} aria-hidden="true" /> New project
            </button>
          </div>
        </PopoverContent>
      </Popover>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="agentsam-project-create-dialog">
          <header className="agentsam-project-create-header">
            <div>
              <DialogTitle>Create project</DialogTitle>
              <DialogDescription>Create a project to organize conversations and work.</DialogDescription>
            </div>
            <DialogClose asChild>
              <button type="button" className="agentsam-project-create-close" aria-label="Close create project dialog">
                <X size={17} aria-hidden="true" />
              </button>
            </DialogClose>
          </header>
          <form className="agentsam-project-create-form" onSubmit={(event) => void create(event)}>
            <label>
              Project name
              <Input autoFocus value={name} onChange={(event) => setName(event.target.value)} maxLength={120} placeholder="Project name" />
            </label>
            {error ? <p role="alert" className="agentsam-project-create-error">{error}</p> : null}
            <div className="agentsam-project-create-actions">
              <Button type="button" variant="ghost" onClick={() => setCreateOpen(false)} disabled={busy}>Cancel</Button>
              <Button type="submit" disabled={!name.trim() || busy}>{busy ? 'Creating…' : 'Create project'}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
