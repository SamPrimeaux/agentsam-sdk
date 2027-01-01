import { projectComposerCatalog, type ComposerCatalogEntry } from '@inneranimalmedia/agentsam-workbench/capabilities';
import { receiveSideStageRegistry, sideStageComposerWidgets } from './side-stage-actions.ts';

export { projectComposerPlugins } from './composer-projection.ts';
export type { ComposerPlugin } from './composer-projection.ts';

/** Read-only composition of the *same* authenticated Settings state and SideStage actions. */
export async function loadComposerCatalog(signal?: AbortSignal): Promise<ComposerCatalogEntry[]> {
  // This client uses the existing authenticated desktop bridge when packaged
  // in Tauri, and /api/connections for hosted Studio.
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const {listLocalStudioConnections}=await import("../src/lib/connections/client");
  const payload=await listLocalStudioConnections();
  // Keep the operational Side Stage registry scoped to enabled tools, while
  // projecting the complete account catalog into the composer menu.
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  receiveSideStageRegistry(payload.side_stages ?? []);
  return projectComposerCatalog({
    plugins:payload.composer_plugins || payload.plugins || [],
    connections:payload.connections || payload.items || [],
    widgets:sideStageComposerWidgets(payload.side_stage_catalog ?? payload.side_stages ?? []),
  });
}
/** Kept as a compatibility alias for existing picker callers. */
export const loadComposerPlugins = loadComposerCatalog;

/** Skills use the existing account-owned registry, not a fixed trigger inventory. */
export type ComposerSkillRecord = {id:string; name:string; trigger:string; description?:string; content?:string; icon?:string; version?:number};
export async function loadComposerSkills(signal?: AbortSignal): Promise<ComposerSkillRecord[]> {
  const all: ComposerSkillRecord[] = [];
  let offset = 0;
  do {
    const response = await fetch('/api/settings/skills?include_content=0&limit=100&offset='+offset,{credentials:'same-origin',signal});
    if (!response.ok) throw new Error('Your skills could not be loaded.');
    const payload = await response.json();
    if (!Array.isArray(payload.skills)) throw new Error('Your skills could not be loaded.');
    all.push(...payload.skills.filter((skill:ComposerSkillRecord)=>skill && typeof skill.id==='string' && typeof skill.name==='string' && typeof skill.trigger==='string'));
    const next = Number(payload.nextOffset);
    if (!payload.hasMore) break;
    if (!Number.isSafeInteger(next) || next <= offset) throw new Error("Skill catalog returned an invalid page.");
    offset = next;
  } while (!signal?.aborted);
  return all;
}
export function projectComposerSkills(skills: ComposerSkillRecord[]): ComposerCatalogEntry[] {
  return projectComposerCatalog({skills: skills.map(skill => ({
    id: skill.id, label: skill.name, mention: skill.trigger.replace(/^\//,''), description: skill.description,
    icon: skill.icon, ready:true, status:'available',
  }))});
}

/** Resolve one selected skill only, with current account authorization. */
export async function loadComposerSkill(id:string,signal?:AbortSignal):Promise<ComposerSkillRecord> {
  const response=await fetch('/api/settings/skills/'+encodeURIComponent(id),{credentials:'same-origin',signal});
  const payload=await response.json();
  if(!response.ok||payload.ok!==true||typeof payload.skill?.content!=='string')throw new Error('The selected skill is no longer available.');
  return payload.skill;
}
