import { Folder } from 'lucide-react';
import { useWorkStore } from '@/lib/work/store';
import { isAuthorizedHostProject } from '@/lib/work/workspace-restore';
import { openWorkspaceFix } from '@/lib/work/connection-fix';

/** Work project selection lives in conversation chrome, never a second dock. */
export function WorkProjectSelect() {
  const projects = useWorkStore((state) => state.projects);
  const activeProjectId = useWorkStore((state) => state.activeProjectId);
  const setActiveProject = useWorkStore((state) => state.setActiveProject);
  const project = projects.find((item) => item.id === activeProjectId) ?? projects[0] ?? null;

  return <label className="agentsam-work-project-select-wrap" title={`Active project: ${project?.name ?? 'None'}`}>
    <Folder size={15} aria-hidden="true" />
    <span className="agentsam-work-project-select-name">{project?.name ?? 'Choose project'}</span>
    <select className="agentsam-work-project-select" aria-label="Active Work project"
      value={project?.id ?? ''} disabled={!projects.length}
      onChange={(event) => {
        if (!event.target.value) return;
        setActiveProject(event.target.value);
        const chosen = projects.find((item) => item.id === event.target.value);
        // Picker state must match authority state: selecting an unauthorized
        // workspace offers the reconnect modal instead of a later dead end.
        if (chosen?.kind === 'filesystem' && !isAuthorizedHostProject(chosen)) {
          openWorkspaceFix(chosen.name + ' is not authorized on this device yet. Reconnect it, or select an authorized workspace.');
        }
      }}>
      {!projects.length ? <option value="">Connect a project…</option> : null}
      {projects.map((item) => <option key={item.id} value={item.id}>
        {item.name}{isAuthorizedHostProject(item) ? ' · host' : item.kind === 'filesystem' ? ' · reconnect needed' : ''}
      </option>)}
    </select>
  </label>;
}
