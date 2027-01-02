/**
 * A read-only projection, NOT a registry. Hosts provide their installed and
 * authorized tools, OAuth connections, widgets, skills and agents.
 * Selecting a mention never grants permission to execute.
 */
export type ComposerKind = 'action' | 'connection' | 'mcp' | 'plugin' | 'widget' | 'skill' | 'agent' | 'command';
export type ComposerAction =
  | { type: 'mention' }
  | { type: 'local-action' }
  | { type: 'open-side-stage'; tab: string }
  | { type: 'setup'; pluginId: string };
export type ComposerCatalogEntry = {
  id: string; kind: ComposerKind; label: string; mention: string; ready: boolean;
  status: string; description?: string; iconUrl?: string; iconDarkUrl?: string; icon?: string;
  capabilities?: string[]; aliases?: string[]; action: ComposerAction;
  /** One-click repair target (OAuth reconnect / setup) when not ready. */
  setupUrl?: string; pluginKey?: string;
};
type Plugin = Record<string, any>;
type Connection = Record<string, any>;
type HostItem = {
  id: string; label: string; mention?: string; description?: string;
  ready?: boolean; status?: string; icon?: string; iconUrl?: string;
  capabilities?: string[]; action?: ComposerAction;
};
export type ComposerCatalogSources = {
  plugins?: Plugin[]; connections?: Connection[]; widgets?: HostItem[];
  skills?: HostItem[]; agents?: HostItem[]; commands?: HostItem[];
};
export const COMPOSER_GROUPS: Array<{kind: ComposerKind; label: string}> = [
  {kind:'action', label:'Add'},
  {kind:'mcp', label:'MCP servers'},
  {kind:'connection', label:'Connections'},
  {kind:'plugin', label:'Plugins'},
  {kind:'skill', label:'Skills'},
  {kind:'widget', label:'Apps / widgets'},
  {kind:'agent', label:'Agents'},
  {kind:'command', label:'Commands'},
];
const enabled = (value: unknown) => value === 1 || value === true;
function mention(value: unknown): string | null {
  // Plugin keys use underscores/dots (google_drive, cf.api); dropping those
  // rows hid connected plugins from the composer. Normalize instead.
  const raw=String(value||'').trim().toLowerCase().replace(/^@/,'')
    .replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
  return /^[a-z0-9][a-z0-9-]*$/.test(raw) ? '@'+raw : null;
}
export function projectComposerCatalog(sources: ComposerCatalogSources = {}): ComposerCatalogEntry[] {
  const result: ComposerCatalogEntry[]=[];
  const seen=new Map<string,number>();
  const add=(entry:ComposerCatalogEntry) => {
    if(!entry.mention) return;
    const key=entry.id.startsWith('plugin:') && entry.pluginKey ? 'plugin:'+entry.pluginKey : entry.kind+':'+entry.id, at=seen.get(key);
    // One plugin can have several installs; a usable one replaces a stale one.
    if(at!==undefined){ if(entry.ready && !result[at].ready) result[at]=entry; return; }
    seen.set(key,result.push(entry)-1);
  };
  for(const row of sources.connections || []) {
    if(row.kind!=='oauth') continue; // BYOK model keys are not tool connections.
    const token=mention(row.provider);
    if(!token) continue;
    const ready=row.status==='connected';
    add({id:'connection:'+row.provider,kind:'connection',
      label:String(row.display_name||row.label||row.provider),mention:token,ready,
      status:ready?'connected':'needs_auth',description:ready?'Connected service':'Needs reconnecting',
      setupUrl:typeof row.setup_url==='string'?row.setup_url:undefined,pluginKey:String(row.provider||''),
      action:ready?{type:'mention'}:{type:'setup',pluginId:String(row.provider)}});
  }
  for(const row of sources.plugins||[]) {
    // Installed plugins remain discoverable in the + menu even when disabled or
    // not yet authorized. Visibility and readiness are separate concerns.
    if(!row || row.composer_visible === false || row.composer_visible === 0) continue;
    const token=(Array.isArray(row.mention_aliases)?row.mention_aliases:[])
      .map(mention).find(Boolean)||mention(row.plugin_key)||mention(row.id);
    if(!token) continue;
    const key=String(row.plugin_key||'');
    if(!key || !row.id) continue;
    const kind:ComposerKind=row.plugin_kind==='mcp'||row.transport==='mcp'||
      row.tool_lanes?.includes('mcp')||key.endsWith('-mcp')?'mcp':'plugin';
    const healthStatus=String(row.health_status||'unknown');
    const setupStatus=String(row.setup_status||'unconfigured');
    const healthy=!['disabled','unhealthy','unreachable','auth_error'].includes(healthStatus);
    const configured=setupStatus==='connected'||
      (setupStatus==='configured'&&['none','workers_binding'].includes(String(row.auth_type||'')));
    const isEnabled=enabled(row.is_enabled);
    const ready=isEnabled&&healthy&&configured;
    const status=healthStatus==='auth_error'?'reconnect':!isEnabled?(setupStatus==='unconfigured'?'needs_auth':'enable'):
      !configured?'needs_auth':!healthy?'check status':healthStatus==='unknown'?'unknown':'connected';
    add({id:'plugin:'+String(row.id||key),kind,mention:token,label:String(row.display_name_override||row.display_name||key),
      description:row.description_override||row.description||((row.tool_count||0)+' tools'),ready,status,
      iconUrl:row.icon_url_override||row.icon_url,iconDarkUrl:row.icon_dark_url_override||row.icon_dark_url,capabilities:Array.isArray(row.capabilities)?row.capabilities:[],
      setupUrl:typeof row.setup_url==='string'&&row.setup_url?row.setup_url:undefined,pluginKey:key,
      aliases:Array.isArray(row.mention_aliases)?row.mention_aliases.filter((v:unknown)=>typeof v==='string'):[],
      action:ready?{type:'mention'}:{type:'setup',pluginId:String(row.id||key)}});
  }
  for(const [kind,items] of [
    ['widget',sources.widgets],['skill',sources.skills],['agent',sources.agents],['command',sources.commands]
  ] as const) {
    for(const item of items||[]) {
      const token=mention(item.mention)||mention(item.id);
      if(!token) continue;
      add({id:kind+':'+item.id,kind,mention:token,label:item.label,
        description:item.description,status:item.status||(item.ready?'available':'unavailable'),
        ready:item.ready===true,icon:item.icon,iconUrl:item.iconUrl,
        capabilities:item.capabilities,action:item.action||{type:'mention'}});
    }
  }
  const usablePlugins=new Set(result.filter(row=>row.id.startsWith('plugin:')&&row.ready).map(row=>row.pluginKey));
  return result.filter(row=>row.kind!=='connection'||!usablePlugins.has(row.pluginKey)).sort((a,b)=>COMPOSER_GROUPS.findIndex(x=>x.kind===a.kind)-
    COMPOSER_GROUPS.findIndex(x=>x.kind===b.kind)||a.label.localeCompare(b.label));
}
export function filterComposerCatalog(entries: readonly ComposerCatalogEntry[],query=''): ComposerCatalogEntry[] {
  const q=String(query).trim().replace(/^@/,'').toLowerCase();
  if(!q)return [...entries];
  return entries.filter(row=>[row.label,row.mention,row.description,row.kind,row.pluginKey,...(row.aliases||[]),...(row.capabilities||[])]
    .some(value=>String(value||'').toLowerCase().includes(q)))
    .sort((a,b)=>Number(b.mention.slice(1).startsWith(q))-Number(a.mention.slice(1).startsWith(q)));
}
