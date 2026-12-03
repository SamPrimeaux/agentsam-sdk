import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const encode = value => JSON.stringify(value ?? {});
const decode = value => JSON.parse(value);
const draftId = /^wf_[0-9a-f-]{36}$/;
const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;
class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
async function readGraph(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 512 * 1024) throw new RequestError(413, 'Workflow draft is too large.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw new RequestError(400, 'Invalid workflow JSON.'); }
}
function listGraphs(db) {
  const nodes = db.prepare('SELECT * FROM agentsam_workflow_nodes WHERE workflow_id=? ORDER BY rowid');
  const edges = db.prepare('SELECT * FROM agentsam_workflow_edges WHERE workflow_id=? ORDER BY rowid');
  return db.prepare("SELECT * FROM agentsam_workflows WHERE scope_type='platform' AND lifecycle='draft' ORDER BY updated_at DESC, rowid DESC").all().map(row => ({
    id:row.id, workflowKey:row.workflow_key, revision:row.revision, scopeType:row.scope_type,
    displayName:row.display_name, description:row.description, lifecycle:row.lifecycle, entryNodeKey:row.entry_node_key, ui:decode(row.ui_json), metadata:decode(row.metadata_json),
    nodes:nodes.all(row.id).map(n => ({
      id:n.id, nodeKey:n.node_key, kind:n.node_kind, title:n.title, description:n.description,
      resolutionMode:n.resolution_mode, capabilityKey:n.capability_key, pinnedToolId:n.pinned_tool_id, agentProfileId:n.agent_profile_id,
      config:decode(n.config_json), inputSchema:decode(n.input_schema_json), outputSchema:decode(n.output_schema_json),
      retryPolicy:decode(n.retry_policy_json), timeoutMs:n.timeout_ms, ui:decode(n.ui_json),
    })),
    edges:edges.all(row.id).map(e => ({
      id:e.id, fromNodeKey:e.from_node_key, toNodeKey:e.to_node_key, conditionType:e.condition_type,
      condition:decode(e.condition_json), priority:e.priority, isFallback:Boolean(e.is_fallback), ui:decode(e.ui_json),
    })),
  }));
}
function saveGraph(db, graph) {
  if (!graph || !draftId.test(graph.id) || typeof graph.displayName !== 'string' || !graph.displayName.trim()
      || graph.displayName.length > 160 || !Number.isSafeInteger(graph.revision) || graph.revision < 0
      || !Array.isArray(graph.nodes) || graph.nodes.length > 120 || !Array.isArray(graph.edges) || graph.edges.length > 400) {
    throw new RequestError(400, 'Invalid workflow draft.');
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = db.prepare('SELECT revision,scope_type,lifecycle FROM agentsam_workflows WHERE id=?').get(graph.id);
    if ((current?.revision ?? 0) !== graph.revision || (current && (current.scope_type !== 'platform' || current.lifecycle !== 'draft'))) {
      throw new RequestError(409, 'This draft changed in another window. Reload before saving.');
    }
    if (current) {
      db.prepare('UPDATE agentsam_workflows SET revision=revision+1, display_name=?, description=?, entry_node_key=?, metadata_json=?, ui_json=?, updated_at=unixepoch() WHERE id=?')
        .run(graph.displayName.trim(), graph.description ?? null, graph.entryNodeKey ?? null, encode(graph.metadata), encode(graph.ui), graph.id);
    } else {
      db.prepare("INSERT INTO agentsam_workflows (id,workflow_key,revision,scope_type,display_name,description,entry_node_key,lifecycle,metadata_json,ui_json) VALUES (?,?,1,'platform',?,?,?,'draft',?,?)")
        .run(graph.id, graph.id, graph.displayName.trim(), graph.description ?? null, graph.entryNodeKey ?? null, encode(graph.metadata), encode(graph.ui));
    }
    const oldNodes = new Map(db.prepare('SELECT id,node_key FROM agentsam_workflow_nodes WHERE workflow_id=?').all(graph.id).map(n => [n.node_key,n.id]));
    const oldEdges = new Map(db.prepare('SELECT id,from_node_key,to_node_key,condition_type,priority FROM agentsam_workflow_edges WHERE workflow_id=?').all(graph.id).map(e => [JSON.stringify([e.from_node_key,e.to_node_key,e.condition_type,e.priority]),e.id]));
    db.prepare('DELETE FROM agentsam_workflow_nodes WHERE workflow_id=?').run(graph.id);
    const insertNode=db.prepare('INSERT INTO agentsam_workflow_nodes (id,workflow_id,node_key,node_kind,title,description,resolution_mode,capability_key,pinned_tool_id,agent_profile_id,config_json,input_schema_json,output_schema_json,retry_policy_json,timeout_ms,ui_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    for(const n of graph.nodes) insertNode.run(oldNodes.get(n.nodeKey) ?? randomUUID(),graph.id,n.nodeKey,n.kind,n.title,n.description??null,n.resolutionMode??null,n.capabilityKey??null,n.pinnedToolId??null,n.agentProfileId??null,encode(n.config),encode(n.inputSchema),encode(n.outputSchema),encode(n.retryPolicy),n.timeoutMs??null,encode(n.ui));
    const insertEdge=db.prepare('INSERT INTO agentsam_workflow_edges (id,workflow_id,from_node_key,to_node_key,condition_type,condition_json,priority,is_fallback,ui_json) VALUES (?,?,?,?,?,?,?,?,?)');
    for(const e of graph.edges) insertEdge.run(oldEdges.get(JSON.stringify([e.fromNodeKey,e.toNodeKey,e.conditionType,e.priority??0])) ?? randomUUID(),graph.id,e.fromNodeKey,e.toNodeKey,e.conditionType,encode(e.condition),e.priority??0,e.isFallback?1:0,encode(e.ui));
    const saved=listGraphs(db).find(item=>item.id===graph.id);
    db.exec('COMMIT');
    return saved;
  } catch(error) {
    db.exec('ROLLBACK');
    if(error instanceof RequestError) throw error;
    if(error.errcode === 787 || (error.errcode & 255) === 19 || error.code === 'ERR_INVALID_ARG_TYPE' || error instanceof TypeError) throw new RequestError(422, 'The workflow graph has invalid nodes or connections.');
    throw error;
  }
}
export function localWorkflowCanvasPlugin() {
  return {
    name:'local-workflow-canvas', apply:'serve',
    configureServer(server) {
      let database;
      let opening;
      const directory=resolve(server.config.root,'../../.agentsam/data');
      const getDatabase=()=>opening??=import('node:sqlite').then(({DatabaseSync})=>{
        mkdirSync(directory,{recursive:true,mode:0o700});
        database=new DatabaseSync(resolve(directory,'workflow-canvas.sqlite'));
        database.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
        // The isolated local draft store has no project catalogue of its own.
        // Keep the FK target present so the shared schema can also run locally.
        database.exec(`CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY, account_id TEXT, name TEXT, description TEXT, status TEXT, updated_at TEXT
        );`);
        // Upgrade an existing local draft store before the shared schema creates
        // project-scoped indexes. CREATE TABLE IF NOT EXISTS cannot add columns.
        for (const table of ['agentsam_workflows', 'agentsam_workflow_runs']) {
          const exists = database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
          if (!exists) continue;
          const columns = database.prepare(`PRAGMA table_info(${table})`).all();
          if (!columns.some(column => column.name === 'project_id')) {
            database.exec(`ALTER TABLE ${table} ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;`);
          }
        }
        database.exec(readFileSync(new URL('./workflow-canvas-schema.sql', import.meta.url), 'utf8'));
        return database;
      });
      server.httpServer?.once('close',()=>database?.close());
      server.middlewares.use(async (req,res,next)=>{
        if(new URL(req.url||'/', 'http://localhost').pathname!=='/api/local/workflow-canvas') return next();
        const reply=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
        const host=req.headers.host||'';
        const originAllowed=['http://'+host,'https://'+host].includes(req.headers.origin);
        if(!localHost.test(host)||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
            || (req.headers.origin&&!originAllowed) || ![undefined,'same-origin','none'].includes(req.headers['sec-fetch-site'])) return reply(403,{error:'This workflow store is available on this device only.'});
        if(req.method!=='GET'&&req.method!=='PUT')return reply(405,{error:'Unsupported request.'});
        if(req.method==='PUT'&&(!originAllowed||!req.headers['content-type']?.startsWith('application/json')))return reply(403,{error:'Use the local Workflow Canvas to save drafts.'});
        try {
          const db=await getDatabase();
          return reply(200,req.method==='GET'?listGraphs(db):saveGraph(db,await readGraph(req)));
        } catch(error) {
          if(!(error instanceof RequestError)) server.config.logger.error(error.stack||String(error));
          return reply(error.status||500,{error:error.status?error.message:'The local workflow database is unavailable.'});
        }
      });
    },
  };
}
