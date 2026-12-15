/**
 * Account-scoped CRUD for Work tickets and projects; personal calendar events remain user-scoped.
 * Store-agnostic: `db` is any D1-compatible handle (hosted D1 or the local SQLite shim).
 * Project/ticket access is scoped to account_id; owner_user_id is audit metadata only.
 */
import { ensureWorkSchema } from './work-schema.js';
import { listProjectContextFiles } from './work-project-context.js';
import {
  WORK_PROJECT_LIFECYCLE, WORK_PROJECT_TYPES, DEFAULT_WORK_PROJECT_TYPE, workProjectTypeDef,
  defaultWorkProjectPhase, isWorkProjectPhase, normalizeWorkProjectDetail,
} from '../../../../packages/agentsam-work/src/contracts/project-types.ts';

export const TICKET_STATUSES = ['backlog', 'active', 'blocked', 'in_review', 'shipped', 'abandoned'];
export const PROJECT_STATUSES = [...WORK_PROJECT_LIFECYCLE];
export const PROJECT_TYPES = WORK_PROJECT_TYPES;
export const EVENT_TYPES = ['meeting', 'deadline', 'reminder', 'task', 'client_call', 'personal', 'travel', 'other'];
export const EVENT_STATUSES = ['scheduled', 'completed', 'cancelled', 'rescheduled'];
export const EVENT_PRIORITIES = ['low', 'normal', 'high', 'urgent'];

export class WorkHttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const clean = (v) => (v == null ? '' : String(v).trim());
const nowSec = () => Math.floor(Date.now() / 1000);
const rid = (prefix) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
const pick = (value, allowed, fallback) => (allowed.includes(clean(value)) ? clean(value) : fallback);

function parseJson(value, fallback) {
  if (value == null || value === '') return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}
const parseList = (value) => {
  const parsed = parseJson(value, []);
  return Array.isArray(parsed) ? parsed.map(clean).filter(Boolean) : [];
};
const list = (value) => (Array.isArray(value) ? value.map(clean).filter(Boolean) : []);

/** Accepts ISO string, epoch seconds/ms, Date or null → epoch seconds or null. */
function toSec(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Math.floor(value > 1e11 ? value / 1000 : value);
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}
const secToIso = (sec) => (sec == null ? null : new Date(Number(sec) * 1000).toISOString());

/** Calendar rows store UTC as "YYYY-MM-DD HH:MM:SS". */
function sqlUtc(value) {
  const ms = value instanceof Date ? value.getTime() : Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(String(value)) ? String(value) : `${String(value).replace(' ', 'T')}Z`);
  if (!Number.isFinite(ms)) throw new WorkHttpError(400, 'invalid_datetime');
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}
const sqlUtcToIso = (value) => (value ? new Date(`${String(value).replace(' ', 'T')}Z`).toISOString() : null);

/* ------------------------------ tickets ------------------------------ */

const TICKET_COLS = `id, title, description, status, status_reason, priority, project, client_id, tags,
  blocked_by, blocks, surface, parent_ticket_id, start_at, due_at, estimated_minutes, percent_complete,
  owner_kind, owner_ref, created_at, updated_at, closed_at`;

export function mapTicket(row) {
  return {
    id: clean(row.id),
    title: clean(row.title) || 'Untitled ticket',
    description: row.description != null ? String(row.description) : null,
    status: pick(row.status, TICKET_STATUSES, 'backlog'),
    statusReason: clean(row.status_reason) || null,
    priority: clean(row.priority) || null,
    project: clean(row.project) || null,
    clientId: clean(row.client_id) || null,
    tags: parseList(row.tags),
    blockedBy: parseList(row.blocked_by),
    blocks: parseList(row.blocks),
    surface: clean(row.surface) || 'platform',
    parentId: clean(row.parent_ticket_id) || null,
    startAt: secToIso(row.start_at),
    dueAt: secToIso(row.due_at),
    estimatedMinutes: row.estimated_minutes != null ? Number(row.estimated_minutes) : null,
    percentComplete: Math.max(0, Math.min(100, Number(row.percent_complete) || 0)),
    ownerKind: clean(row.owner_kind) || 'unassigned',
    ownerRef: clean(row.owner_ref) || null,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || nowSec(),
    closedAt: secToIso(row.closed_at),
  };
}

export async function listTickets(db, accountId) {
  await ensureWorkSchema(db);
  const res = await db
    .prepare(`SELECT ${TICKET_COLS} FROM agentsam_tickets WHERE account_id = ? ORDER BY updated_at DESC LIMIT 1000`)
    .bind(accountId)
    .all();
  return (res.results || []).map(mapTicket);
}

async function rawTicket(db, owner, id) {
  return db.prepare(`SELECT ${TICKET_COLS} FROM agentsam_tickets WHERE id = ? AND account_id = ?`).bind(id, owner).first();
}

export async function getTicket(db, accountId, id) {
  await ensureWorkSchema(db);
  const row = await rawTicket(db, accountId, id);
  if (!row) throw new WorkHttpError(404, 'ticket_not_found');
  return mapTicket(row);
}

async function recordTicketEvent(db, accountId, actorId, ticketId, type, from, to, detail) {
  try {
    await db
      .prepare(
        `INSERT INTO agentsam_ticket_events (id, ticket_id, event_type, from_status, to_status, detail, created_at, actor_type, actor_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'user', ?)`,
      )
      .bind(rid('tev'), ticketId, type, from, to, detail || null, nowSec(), actorId || accountId)
      .run();
  } catch (err) {
    console.error('work_ticket_event_nonfatal', String(err));
  }
}

export async function createTicket(db, accountId, body = {}, actorId = accountId) {
  await ensureWorkSchema(db);
  const id = rid('tkt');
  const now = nowSec();
  const status = pick(body.status, TICKET_STATUSES, 'backlog');
  await db
    .prepare(
      `INSERT INTO agentsam_tickets (id, title, description, status, priority, project, client_id, tags, blocked_by, blocks,
         surface, parent_ticket_id, start_at, due_at, estimated_minutes, percent_complete, created_at, updated_at, closed_at,
         account_id, repository_id, source)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'manual')`,
    )
    .bind(
      id,
      clean(body.title) || 'Untitled ticket',
      body.description != null ? String(body.description) : null,
      status,
      clean(body.priority) || null,
      clean(body.project) || null,
      clean(body.clientId) || null,
      JSON.stringify(list(body.tags)),
      JSON.stringify(list(body.blockedBy)),
      JSON.stringify(list(body.blocks)),
      clean(body.surface) || 'platform',
      clean(body.parentId) || null,
      toSec(body.startAt),
      toSec(body.dueAt),
      body.estimatedMinutes != null && body.estimatedMinutes !== '' ? Math.max(0, Math.round(Number(body.estimatedMinutes) || 0)) : null,
      status === 'shipped' ? 100 : Math.max(0, Math.min(100, Math.round(Number(body.percentComplete) || 0))),
      now,
      now,
      status === 'shipped' ? now : null,
      accountId,
      clean(body.repositoryId) || 'repo_unscoped',
    )
    .run();
  await recordTicketEvent(db, accountId, actorId, id, 'created', null, status);
  return getTicket(db, accountId, id);
}

export async function updateTicket(db, accountId, id, patch = {}, actorId = accountId) {
  await ensureWorkSchema(db);
  const existing = await rawTicket(db, accountId, id);
  if (!existing) throw new WorkHttpError(404, 'ticket_not_found');
  const sets = [];
  const args = [];
  const set = (column, value) => {
    sets.push(`${column} = ?`);
    args.push(value);
  };
  const has = (key) => Object.prototype.hasOwnProperty.call(patch, key);

  if (has('title')) set('title', clean(patch.title) || existing.title);
  if (has('description')) set('description', patch.description != null ? String(patch.description) : null);
  if (has('priority')) set('priority', clean(patch.priority) || null);
  if (has('project')) set('project', clean(patch.project) || null);
  if (has('clientId')) set('client_id', clean(patch.clientId) || null);
  if (has('surface')) set('surface', clean(patch.surface) || 'platform');
  if (has('parentId')) set('parent_ticket_id', clean(patch.parentId) || null);
  if (has('statusReason')) set('status_reason', clean(patch.statusReason) || null);
  if (has('tags')) set('tags', JSON.stringify(list(patch.tags)));
  if (has('blockedBy')) set('blocked_by', JSON.stringify(list(patch.blockedBy)));
  if (has('blocks')) set('blocks', JSON.stringify(list(patch.blocks)));
  if (has('startAt')) set('start_at', toSec(patch.startAt));
  if (has('dueAt')) set('due_at', toSec(patch.dueAt));
  if (has('estimatedMinutes')) {
    set('estimated_minutes', patch.estimatedMinutes === null || patch.estimatedMinutes === '' ? null : Math.max(0, Math.round(Number(patch.estimatedMinutes) || 0)));
  }
  if (has('percentComplete')) set('percent_complete', Math.max(0, Math.min(100, Math.round(Number(patch.percentComplete) || 0))));

  const previous = pick(existing.status, TICKET_STATUSES, 'backlog');
  let next = previous;
  if (has('status')) {
    next = pick(patch.status, TICKET_STATUSES, previous);
    set('status', next);
    if (next === 'shipped') {
      set('closed_at', existing.closed_at || nowSec());
      if (!has('percentComplete')) set('percent_complete', 100);
    } else if (previous === 'shipped') {
      set('closed_at', null);
    }
  }
  if (!sets.length) return mapTicket(existing);
  set('updated_at', nowSec());
  await db
    .prepare(`UPDATE agentsam_tickets SET ${sets.join(', ')} WHERE id = ? AND account_id = ?`)
    .bind(...args, id, accountId)
    .run();
  if (next !== previous) await recordTicketEvent(db, accountId, actorId, id, 'status_change', previous, next, clean(patch.statusReason));
  return getTicket(db, accountId, id);
}

export async function deleteTicket(db, accountId, id) {
  await ensureWorkSchema(db);
  const existing = await rawTicket(db, accountId, id);
  if (!existing) throw new WorkHttpError(404, 'ticket_not_found');
  await db.prepare('DELETE FROM agentsam_tickets WHERE id = ? AND account_id = ?').bind(id, accountId).run();
  try {
    await db.prepare('DELETE FROM agentsam_ticket_events WHERE ticket_id = ?').bind(id).run();
  } catch (err) {
    console.error('work_ticket_events_cleanup_nonfatal', String(err));
  }
  return { id };
}

export function ticketAnalytics(tickets) {
  if (!tickets.length) return { completionRate: 0, avgCycleDays: 0, oldestActiveDays: 0 };
  const now = nowSec();
  const shipped = tickets.filter((t) => t.status === 'shipped');
  const active = tickets.filter((t) => ['active', 'blocked', 'in_review'].includes(t.status));
  const oldestActiveDays = active.length ? Math.max(...active.map((t) => Math.max(0, Math.floor((now - t.updatedAt) / 86400)))) : 0;
  const cycles = shipped
    .map((t) => (t.closedAt && t.createdAt ? (Date.parse(t.closedAt) / 1000 - t.createdAt) / 86400 : null))
    .filter((d) => d != null && d >= 0);
  return {
    completionRate: Math.round((shipped.length / tickets.length) * 100),
    avgCycleDays: cycles.length ? Math.round((cycles.reduce((a, b) => a + b, 0) / cycles.length) * 10) / 10 : 0,
    oldestActiveDays,
  };
}

/* ------------------------------ projects ------------------------------ */

const initialsFrom = (name) =>
  clean(name).split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() || '').join('') || 'P';

const DETAIL_ALIASES = { github_repo: ['repo', 'git_repo'], git_branch: ['branch'], cover_image_url: ['cover'], is_pinned: ['starred'] };
const detail = (d, key) => {
  for (const k of [key, ...(DETAIL_ALIASES[key] || [])]) if (d[k] !== undefined && d[k] !== null && d[k] !== '') return d[k];
  return null;
};
const toIso = (sec) => (Number.isFinite(Number(sec)) && Number(sec) > 0 ? new Date(Number(sec) * 1000).toISOString() : null);

export function mapProject(row, tickets = [], _index = 0, extras = {}) {
  const d = parseJson(row.details_json, {});
  const id = clean(row.id);
  const name = clean(row.name) || id;
  const mine = tickets.filter((t) => [id, name].some((k) => k && clean(t.project).toLowerCase() === k.toLowerCase()));
  const live = mine.filter((t) => t.status !== 'abandoned');
  const open = live.filter((t) => t.status !== 'shipped');
  const derived = live.length ? Math.round((live.filter((t) => t.status === 'shipped').length / live.length) * 100) : 0;
  const progress = Math.max(0, Math.min(100, Number.isFinite(Number(d.progress)) ? Number(d.progress) : derived));
  const type = PROJECT_TYPES.includes(clean(row.project_type)) ? clean(row.project_type) : DEFAULT_WORK_PROJECT_TYPE;
  const def = workProjectTypeDef(type);
  const details = {};
  for (const f of def.fields) details[f.key] = normalizeWorkProjectDetail(f, detail(d, f.key));
  const target = toIso(row.target_at);
  return {
    id,
    accountId: clean(row.account_id) || null,
    name,
    contextFiles: [],
    description: clean(row.description) || undefined,
    projectType: type,
    phase: isWorkProjectPhase(type, clean(row.phase)) ? clean(row.phase) : defaultWorkProjectPhase(type),
    status: pick(row.status, PROJECT_STATUSES, 'proposed'),
    progress,
    coverImageUrl: clean(detail(d, 'cover_image_url')) || null,
    initials: initialsFrom(name),
    githubRepo: clean(detail(d, 'github_repo')) || null,
    branch: clean(detail(d, 'git_branch')) || null,
    objective: clean(d.objective) || null,
    clientName: clean(d.client_name) || null,
    domain: clean(extras.domain) || clean(d.primaryDomain) || clean(d.production_url) || null,
    launchDate: target ? target.slice(0, 10) : clean(d.launch_date) || null,
    details,
    resources: extras.resources || [],
    tags: parseList(row.tags_json),
    starred: Boolean(detail(d, 'is_pinned')),
    openTasks: open.length,
    totalTasks: live.length,
    // No time ledger is joined here. Keep estimated effort distinct from
    // tracked time so the UI cannot present guesses as billed/worked hours.
    estimatedMinutes: live.reduce((sum, t) => sum + (t.estimatedMinutes || 0), 0),
    trackedMinutes: 0,
    updatedAt: toIso(row.updated_at),
  };
}

/** Primary domain per project from the optional `domains` registry. Non-fatal: local installs have no such table. */
async function domainsByProject(db, accountId, ids) {
  const out = new Map();
  if (!ids.length) return out;
  try {
    const res = await db
      .prepare(`SELECT project_id, domain_name FROM domains WHERE account_id = ? AND project_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at ASC`)
      .bind(accountId, ...ids)
      .all();
    for (const r of res.results || []) if (!out.has(String(r.project_id))) out.set(String(r.project_id), r.domain_name);
  } catch { /* registry absent */ }
  return out;
}

const resourceKey = (r) => `${r.provider}\u0000${r.resourceType}\u0000${r.resourceId}`;

/** Normalize a client-supplied resource list; blanks and duplicates are dropped. */
function cleanResources(input) {
  const seen = new Set();
  const out = [];
  for (const r of Array.isArray(input) ? input : []) {
    const item = { provider: clean(r?.provider).toLowerCase(), resourceType: clean(r?.resourceType).toLowerCase(), resourceId: clean(r?.resourceId) };
    if (!item.provider || !item.resourceType || !item.resourceId || seen.has(resourceKey(item))) continue;
    seen.add(resourceKey(item));
    out.push(item);
  }
  return out;
}

async function resourcesByProject(db, ids) {
  const out = new Map();
  if (!ids.length) return out;
  try {
    const res = await db
      .prepare(`SELECT project_id, provider, resource_type, resource_id FROM project_resources WHERE project_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at ASC, provider, resource_type, resource_id`)
      .bind(...ids)
      .all();
    for (const r of res.results || []) {
      const list = out.get(r.project_id) || [];
      list.push({ provider: r.provider, resourceType: r.resource_type, resourceId: r.resource_id });
      out.set(r.project_id, list);
    }
  } catch { /* resource table not provisioned */ }
  return out;
}

/** Replace the project's resource set (full CRUD through one list). Only the owner's project id reaches here. */
async function replaceResources(db, projectId, input) {
  const wanted = cleanResources(input);
  await db.prepare('DELETE FROM project_resources WHERE project_id = ?').bind(projectId).run();
  for (const r of wanted) {
    await db.prepare('INSERT INTO project_resources (project_id, provider, resource_type, resource_id) VALUES (?,?,?,?)')
      .bind(projectId, r.provider, r.resourceType, r.resourceId).run();
  }
}

export async function listProjects(db, accountId, tickets = []) {
  await ensureWorkSchema(db);
  const res = await db
    .prepare(
      `SELECT * FROM projects WHERE account_id = ?
       ORDER BY CASE WHEN status = 'closed' THEN 1 ELSE 0 END, updated_at DESC LIMIT 300`,
    )
    .bind(accountId)
    .all();
  const rows = res.results || [];
  const ids = rows.map((r) => r.id);
  const domains = await domainsByProject(db, accountId, ids);
  const resources = await resourcesByProject(db, ids);
  const projects = rows.map((row, i) => mapProject(row, tickets, i, { domain: domains.get(String(row.id)), resources: resources.get(row.id) }));
  const contextFiles = await listProjectContextFiles(db, accountId, projects.map((project) => project.id));
  return projects.map((project) => ({
    ...project,
    contextFiles: contextFiles.get(project.id) || [],
  }));
}

async function rawProject(db, accountId, id) {
  return db.prepare('SELECT * FROM projects WHERE id = ? AND account_id = ?').bind(id, accountId).first();
}

/** Free-form keys the editor sends flat (not manifest fields); stored in details_json under their canonical names. */
const FLAT_DETAIL_KEYS = { objective: 'objective', githubRepo: 'github_repo', branch: 'git_branch', progress: 'progress', coverImageUrl: 'cover_image_url', starred: 'is_pinned', clientName: 'client_name' };

/** Merge a patch into details_json: flat keys, then manifest-declared `details`. Empty values delete the key. */
function mergeDetails(existing, body, type) {
  const d = { ...existing };
  const put = (key, value) => {
    if (value === null || value === undefined || value === '' || value === false) {
      delete d[key];
      for (const alias of DETAIL_ALIASES[key] || []) delete d[alias];
    } else {
      d[key] = value;
      for (const alias of DETAIL_ALIASES[key] || []) delete d[alias];
    }
  };
  for (const [from, to] of Object.entries(FLAT_DETAIL_KEYS)) if (Object.prototype.hasOwnProperty.call(body, from)) put(to, body[from]);
  if (body.details && typeof body.details === 'object') {
    for (const f of workProjectTypeDef(type).fields) {
      if (Object.prototype.hasOwnProperty.call(body.details, f.key)) put(f.key, normalizeWorkProjectDetail(f, body.details[f.key]));
    }
  }
  return d;
}

const dateToEpoch = (v) => {
  const t = Date.parse(clean(v));
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
};

export async function createProject(db, accountId, _actorId, body = {}) {
  await ensureWorkSchema(db);
  const name = clean(body.name);
  if (!name) throw new WorkHttpError(400, 'name_required');
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'project';
  const id = `proj_${slug}_${crypto.randomUUID().slice(0, 6)}`;
  const type = pick(body.projectType, PROJECT_TYPES, DEFAULT_WORK_PROJECT_TYPE);
  const phase = isWorkProjectPhase(type, clean(body.phase)) ? clean(body.phase) : defaultWorkProjectPhase(type);
  const status = pick(body.status, PROJECT_STATUSES, 'proposed');
  await db
    .prepare(
      `INSERT INTO projects (id, account_id, name, description, project_type, phase, status, target_at, closed_at, details_json, tags_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      id, accountId, name, clean(body.description), type, phase, status,
      dateToEpoch(body.launchDate), status === 'closed' ? nowSec() : null,
      JSON.stringify(mergeDetails({}, body, type)), JSON.stringify(list(body.tags)),
    )
    .run();
  if (Array.isArray(body.resources)) await replaceResources(db, id, body.resources);
  return mapProject(await rawProject(db, accountId, id), [], 0, { resources: (await resourcesByProject(db, [id])).get(id) });
}

export async function updateProject(db, accountId, id, patch = {}) {
  await ensureWorkSchema(db);
  const existing = await rawProject(db, accountId, id);
  if (!existing) throw new WorkHttpError(404, 'project_not_found');
  const has = (key) => Object.prototype.hasOwnProperty.call(patch, key);
  const sets = [];
  const args = [];
  const set = (column, value) => {
    sets.push(`${column} = ?`);
    args.push(value);
  };
  const type = has('projectType') ? pick(patch.projectType, PROJECT_TYPES, existing.project_type) : existing.project_type;
  if (has('name')) set('name', clean(patch.name) || existing.name);
  if (has('description')) set('description', clean(patch.description));
  if (has('launchDate')) set('target_at', dateToEpoch(patch.launchDate));
  if (has('status')) {
    const status = pick(patch.status, PROJECT_STATUSES, existing.status);
    set('status', status);
    set('closed_at', status === 'closed' ? existing.closed_at || nowSec() : null);
  }
  if (has('projectType')) set('project_type', type);
  if (has('projectType') || has('phase')) {
    const wanted = has('phase') ? clean(patch.phase) : clean(existing.phase);
    set('phase', isWorkProjectPhase(type, wanted) ? wanted : defaultWorkProjectPhase(type));
  }
  if (has('tags')) set('tags_json', JSON.stringify(list(patch.tags)));
  const touchesDetails = has('details') || Object.keys(FLAT_DETAIL_KEYS).some(has);
  if (touchesDetails) set('details_json', JSON.stringify(mergeDetails(parseJson(existing.details_json, {}), patch, type)));
  if (sets.length) {
    set('updated_at', nowSec());
    await db.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ? AND account_id = ?`).bind(...args, id, accountId).run();
  }
  if (has('resources') && Array.isArray(patch.resources)) {
    await replaceResources(db, id, patch.resources);
    await db.prepare('UPDATE projects SET updated_at = ? WHERE id = ? AND account_id = ?').bind(nowSec(), id, accountId).run();
  }
  return mapProject(await rawProject(db, accountId, id), [], 0, { resources: (await resourcesByProject(db, [id])).get(id) });
}

/** Default = close (reversible). `hard` removes the row; linked events keep working (project_id cleared). */
export async function deleteProject(db, accountId, id, { hard = false } = {}) {
  await ensureWorkSchema(db);
  const existing = await rawProject(db, accountId, id);
  if (!existing) throw new WorkHttpError(404, 'project_not_found');
  if (!hard) {
    await updateProject(db, accountId, id, { status: 'closed' });
    return { id, archived: true };
  }
  await db.prepare('UPDATE calendar_events SET project_id = NULL WHERE project_id = ?').bind(id).run();
  await db.prepare('DELETE FROM project_resources WHERE project_id = ?').bind(id).run();
  await db.prepare('DELETE FROM projects WHERE id = ? AND account_id = ?').bind(id, accountId).run();
  return { id, deleted: true };
}

/* ------------------------------ calendar ------------------------------ */

export function mapEvent(row) {
  return {
    id: clean(row.id),
    title: clean(row.title) || 'Untitled',
    description: clean(row.description) || null,
    location: clean(row.location) || null,
    type: pick(row.event_type, EVENT_TYPES, 'meeting'),
    start: sqlUtcToIso(row.start_datetime),
    end: sqlUtcToIso(row.end_datetime),
    allDay: Boolean(row.all_day),
    status: pick(row.status, EVENT_STATUSES, 'scheduled'),
    // The stored column default is a fixed blue; surface it as "no color" so the UI uses the host accent.
    color: clean(row.color) && clean(row.color).toLowerCase() !== '#3b82f6' ? clean(row.color) : null,
    priority: pick(row.priority, EVENT_PRIORITIES, 'normal'),
    projectId: clean(row.project_id) || null,
    clientId: clean(row.client_id) || null,
    source: clean(row.calendar_source) || 'primary',
    readOnly: (clean(row.calendar_source) || 'primary') !== 'primary',
  };
}

export async function listEvents(db, owner, { from, to } = {}) {
  await ensureWorkSchema(db);
  const start = sqlUtc(from || new Date(Date.now() - 31 * 86400000));
  const end = sqlUtc(to || new Date(Date.now() + 62 * 86400000));
  const res = await db
    .prepare(
      `SELECT * FROM calendar_events WHERE user_id = ? AND start_datetime < ? AND end_datetime >= ?
       ORDER BY start_datetime ASC LIMIT 2000`,
    )
    .bind(owner, end, start)
    .all();
  return (res.results || []).map(mapEvent);
}

async function rawEvent(db, owner, id) {
  return db.prepare('SELECT * FROM calendar_events WHERE id = ? AND user_id = ?').bind(id, owner).first();
}

export async function createEvent(db, owner, body = {}) {
  await ensureWorkSchema(db);
  const title = clean(body.title);
  if (!title) throw new WorkHttpError(400, 'title_required');
  if (!body.start) throw new WorkHttpError(400, 'start_required');
  const start = sqlUtc(body.start);
  const end = sqlUtc(body.end || new Date(Date.parse(`${start.replace(' ', 'T')}Z`) + 3600000));
  if (end < start) throw new WorkHttpError(400, 'end_before_start');
  const id = rid('evt');
  await db
    .prepare(
      `INSERT INTO calendar_events (id, tenant_id, user_id, title, description, location, event_type, start_datetime, end_datetime,
         timezone, all_day, status, color, priority, client_id, project_id, created_by, calendar_source)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'primary')`,
    )
    .bind(
      id,
      owner,
      owner,
      title,
      clean(body.description) || null,
      clean(body.location) || null,
      pick(body.type, EVENT_TYPES, 'meeting'),
      start,
      end,
      clean(body.timezone) || 'UTC',
      body.allDay ? 1 : 0,
      pick(body.status, EVENT_STATUSES, 'scheduled'),
      clean(body.color) || null,
      pick(body.priority, EVENT_PRIORITIES, 'normal'),
      clean(body.clientId) || null,
      clean(body.projectId) || null,
      owner,
    )
    .run();
  return mapEvent(await rawEvent(db, owner, id));
}

export async function updateEvent(db, owner, id, patch = {}) {
  await ensureWorkSchema(db);
  const existing = await rawEvent(db, owner, id);
  if (!existing) throw new WorkHttpError(404, 'event_not_found');
  if ((clean(existing.calendar_source) || 'primary') !== 'primary') throw new WorkHttpError(409, 'external_event_read_only');
  const has = (key) => Object.prototype.hasOwnProperty.call(patch, key);
  const sets = [];
  const args = [];
  const set = (column, value) => {
    sets.push(`${column} = ?`);
    args.push(value);
  };
  if (has('title')) set('title', clean(patch.title) || existing.title);
  if (has('description')) set('description', clean(patch.description) || null);
  if (has('location')) set('location', clean(patch.location) || null);
  if (has('type')) set('event_type', pick(patch.type, EVENT_TYPES, existing.event_type));
  if (has('status')) set('status', pick(patch.status, EVENT_STATUSES, existing.status));
  if (has('priority')) set('priority', pick(patch.priority, EVENT_PRIORITIES, existing.priority));
  if (has('color')) set('color', clean(patch.color) || existing.color);
  if (has('allDay')) set('all_day', patch.allDay ? 1 : 0);
  if (has('projectId')) set('project_id', clean(patch.projectId) || null);
  if (has('clientId')) set('client_id', clean(patch.clientId) || null);
  const start = has('start') ? sqlUtc(patch.start) : existing.start_datetime;
  const end = has('end') ? sqlUtc(patch.end) : existing.end_datetime;
  if (end < start) throw new WorkHttpError(400, 'end_before_start');
  if (has('start')) set('start_datetime', start);
  if (has('end')) set('end_datetime', end);
  if (sets.length) {
    set('updated_at', new Date().toISOString().slice(0, 19).replace('T', ' '));
    await db.prepare(`UPDATE calendar_events SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).bind(...args, id, owner).run();
  }
  return mapEvent(await rawEvent(db, owner, id));
}

export async function deleteEvent(db, owner, id) {
  await ensureWorkSchema(db);
  const existing = await rawEvent(db, owner, id);
  if (!existing) throw new WorkHttpError(404, 'event_not_found');
  await db.prepare('DELETE FROM calendar_events WHERE id = ? AND user_id = ?').bind(id, owner).run();
  return { id };
}

/* ------------------------------ routing ------------------------------ */

const WORK_DATA_PATHS = [
  /^\/api\/tickets(\/[^/]+)?$/,
  /^\/api\/projects(\/[^/]+)?$/,
  /^\/api\/calendar\/events(\/[^/]+)?$/,
];
export const isWorkDataRequest = (pathname) => WORK_DATA_PATHS.some((re) => re.test(pathname));

const respond = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

/** Returns a Response, or null when the path is not a Work data route. */
export async function handleWorkData(request, db, actorId, url = new URL(request.url), accountId = actorId) {
  const method = request.method.toUpperCase();
  const path = url.pathname;
  const [, , resource, ...rest] = path.split('/');
  const id = rest[0] ? decodeURIComponent(rest[0]) : '';
  const calendarId = resource === 'calendar' ? decodeURIComponent(path.split('/')[4] || '') : '';
  if (!isWorkDataRequest(path)) return null;
  if (!actorId) return respond({ ok: false, error: 'unauthorized' }, 401);
  if ((resource === 'tickets' || resource === 'projects') && !accountId) return respond({ ok: false, error: 'account_required' }, 409);
  const body = ['POST', 'PATCH', 'PUT'].includes(method) ? await request.json().catch(() => ({})) : {};
  try {
    if (resource === 'tickets') {
      if (!id && method === 'GET') {
        const tickets = await listTickets(db, accountId);
        return respond({ ok: true, tickets, analytics: ticketAnalytics(tickets) });
      }
      if (!id && method === 'POST') return respond({ ok: true, ticket: await createTicket(db, accountId, body, actorId) }, 201);
      if (id && method === 'GET') return respond({ ok: true, ticket: await getTicket(db, accountId, id) });
      if (id && (method === 'PATCH' || method === 'PUT')) return respond({ ok: true, ticket: await updateTicket(db, accountId, id, body, actorId) });
      if (id && method === 'DELETE') return respond({ ok: true, ...(await deleteTicket(db, accountId, id)) });
    }
    if (resource === 'projects') {
      if (!id && method === 'GET') return respond({ ok: true, projects: await listProjects(db, accountId, await listTickets(db, accountId)) });
      if (!id && method === 'POST') return respond({ ok: true, project: await createProject(db, accountId, actorId, body) }, 201);
      if (id && method === 'GET') {
        const projects = await listProjects(db, accountId, await listTickets(db, accountId));
        const project = projects.find((p) => p.id === id);
        if (!project) throw new WorkHttpError(404, 'project_not_found');
        return respond({ ok: true, project });
      }
      if (id && (method === 'PATCH' || method === 'PUT')) return respond({ ok: true, project: await updateProject(db, accountId, id, body) });
      if (id && method === 'DELETE') return respond({ ok: true, ...(await deleteProject(db, accountId, id, { hard: url.searchParams.get('hard') === '1' })) });
    }
    if (resource === 'calendar') {
      if (!calendarId && method === 'GET') {
        return respond({ ok: true, events: await listEvents(db, actorId, { from: url.searchParams.get('from'), to: url.searchParams.get('to') }) });
      }
      if (!calendarId && method === 'POST') return respond({ ok: true, event: await createEvent(db, actorId, body) }, 201);
      if (calendarId && (method === 'PATCH' || method === 'PUT')) return respond({ ok: true, event: await updateEvent(db, actorId, calendarId, body) });
      if (calendarId && method === 'DELETE') return respond({ ok: true, ...(await deleteEvent(db, actorId, calendarId)) });
    }
    return respond({ ok: false, error: 'method_not_allowed' }, 405);
  } catch (err) {
    if (err instanceof WorkHttpError) return respond({ ok: false, error: err.code }, err.status);
    console.error('work_data_error', String(err));
    return respond({ ok: false, error: String(err?.message || err) }, 500);
  }
}
