import assert from 'node:assert/strict';
import test from 'node:test';
import { createSqliteD1 } from './work-sqlite-d1.js';
import { handleWorkData, listTickets, createTicket, updateTicket, ticketAnalytics } from './work-data.js';

const ME = 'au_test_owner';
const OTHER = 'au_someone_else';

async function call(db, owner, method, path, body, accountId = owner) {
  const request = new Request('https://x.test' + path, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json' } });
  const res = await handleWorkData(request, db, owner, new URL(request.url), accountId);
  return { status: res.status, json: await res.json() };
}

test('fresh install self-bootstraps the schema and starts empty', async () => {
  const db = createSqliteD1();
  const t = await call(db, ME, 'GET', '/api/tickets');
  assert.equal(t.status, 200);
  assert.deepEqual(t.json.tickets, []);
  assert.deepEqual((await call(db, ME, 'GET', '/api/projects')).json.projects, []);
  assert.deepEqual((await call(db, ME, 'GET', '/api/calendar/events')).json.events, []);
});

test('tickets: full CRUD, shipped sets closed_at, owner isolation', async () => {
  const db = createSqliteD1();
  const created = await call(db, ME, 'POST', '/api/tickets', { title: 'Ship it', surface: 'dashboard', priority: 'P0', dueAt: '2026-10-20T12:00:00Z', estimatedMinutes: 90 });
  assert.equal(created.status, 201);
  const id = created.json.ticket.id;
  assert.equal(created.json.ticket.surface, 'dashboard');
  assert.equal(created.json.ticket.dueAt, '2026-10-20T12:00:00.000Z');

  const patched = await call(db, ME, 'PATCH', `/api/tickets/${id}`, { status: 'shipped' });
  assert.equal(patched.json.ticket.status, 'shipped');
  assert.ok(patched.json.ticket.closedAt, 'closed_at set so the shipped trigger passes');
  assert.equal(patched.json.ticket.percentComplete, 100);
  const reopened = await call(db, ME, 'PATCH', `/api/tickets/${id}`, { status: 'active' });
  assert.equal(reopened.json.ticket.closedAt, null);

  assert.equal((await call(db, OTHER, 'GET', `/api/tickets/${id}`)).status, 404);
  assert.equal((await call(db, OTHER, 'DELETE', `/api/tickets/${id}`)).status, 404);
  assert.equal((await call(db, OTHER, 'GET', '/api/tickets')).json.tickets.length, 0);

  assert.equal((await call(db, ME, 'DELETE', `/api/tickets/${id}`)).status, 200);
  assert.equal((await call(db, ME, 'GET', `/api/tickets/${id}`)).status, 404);
});

test('tickets: insert directly as shipped works (closed_at populated)', async () => {
  const db = createSqliteD1();
  const t = await createTicket(db, ME, { title: 'done', status: 'shipped' });
  assert.equal(t.status, 'shipped');
  assert.ok(t.closedAt);
  const a = ticketAnalytics(await listTickets(db, ME));
  assert.equal(a.completionRate, 100);
});

test('projects: create, derive counts from tickets, update meta, archive, hard delete, owner isolation', async () => {
  const db = createSqliteD1();
  const coverA = 'https://media.example.test/acme-cover.webp';
  const p = await call(db, ME, 'POST', '/api/projects', { name: 'Acme Site', projectType: 'client_site', phase: 'build', status: 'active', clientName: 'Acme', details: { production_url: 'https://acme.example.test' }, objective: 'Launch', githubRepo: 'acme/site', coverImageUrl: coverA });
  assert.equal(p.status, 201);
  const pid = p.json.project.id;
  assert.equal(p.json.project.status, 'active');
  assert.equal(p.json.project.projectType, 'client_site');
  assert.equal(p.json.project.phase, 'build');
  assert.equal(p.json.project.clientName, 'Acme');
  assert.equal(p.json.project.details.production_url, 'https://acme.example.test');
  assert.equal(p.json.project.objective, 'Launch');
  assert.equal(p.json.project.coverImageUrl, coverA, 'project cover persists in details_json');
  assert.deepEqual(p.json.project.contextFiles, [], 'new project context starts empty; file relationships live in the attachment registry');
  await db.prepare(`INSERT INTO agentsam_attachments
    (id, account_id, project_id, file_name, mime_type, file_size_bytes, r2_key, status, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', ?)`)
    .bind('ast_project_brief', ME, pid, 'project-brief.pdf', 'application/pdf', 2048, 'accounts/test/projects/brief', JSON.stringify({ source: 'project_context' }))
    .run();
  const listedProject = (await call(db, ME, 'GET', '/api/projects')).json.projects.find((project) => project.id === pid);
  assert.deepEqual(listedProject.contextFiles, [{
    id: 'ast_project_brief', accountId: ME, name: 'project-brief.pdf', mimeType: 'application/pdf',
    size: 2048, kind: 'file', source: { type: 'remote', attachmentId: 'ast_project_brief' }, lifetime: 'project',
  }], 'project context is hydrated from account-owned remote attachment rows');
  await createTicket(db, ME, { title: 'a', project: pid, status: 'shipped' });
  await createTicket(db, ME, { title: 'b', project: 'Acme Site', status: 'active' });
  const list = (await call(db, ME, 'GET', '/api/projects')).json.projects;
  assert.equal(list[0].openTasks, 1);
  assert.equal(list[0].progress, 50);
  assert.deepEqual(list[0].contextFiles, listedProject.contextFiles, 'project context references survive a fresh project list');

  const coverB = 'https://media.example.test/acme-cover-v2.webp';
  const retyped = await call(db, ME, 'PATCH', `/api/projects/${pid}`, { projectType: 'architectural' });
  assert.equal(retyped.json.project.phase, 'schematic', 'a phase foreign to the new type resets to that type\'s first phase');
  const badPhase = await call(db, ME, 'PATCH', `/api/projects/${pid}`, { phase: 'live' });
  assert.equal(badPhase.json.project.phase, 'schematic', 'phase is validated against the type manifest');
  const upd = await call(db, ME, 'PATCH', `/api/projects/${pid}`, { name: 'Acme Web', progress: 80, starred: true, objective: '', coverImageUrl: coverB });
  assert.equal(upd.json.project.name, 'Acme Web');
  assert.equal(upd.json.project.progress, 80);
  assert.equal(upd.json.project.starred, true);
  assert.equal(upd.json.project.objective, null);
  assert.equal(upd.json.project.coverImageUrl, coverB, 'editing a project can replace its cover image');
  assert.deepEqual((await call(db, ME, 'GET', '/api/projects')).json.projects.find((project) => project.id === pid).contextFiles, listedProject.contextFiles,
    'project metadata updates do not overwrite independently stored remote attachments');

  assert.equal((await call(db, OTHER, 'PATCH', `/api/projects/${pid}`, { name: 'x' })).status, 404);
  assert.equal((await call(db, OTHER, 'GET', '/api/projects')).json.projects.length, 0);

  const archived = await call(db, ME, 'DELETE', `/api/projects/${pid}`);
  assert.equal(archived.json.archived, true);
  assert.equal((await call(db, ME, 'GET', `/api/projects/${pid}`)).json.project.status, 'closed');
  const hard = await call(db, ME, 'DELETE', `/api/projects/${pid}?hard=1`);
  assert.equal(hard.json.deleted, true);
  assert.equal((await call(db, ME, 'GET', `/api/projects/${pid}`)).status, 404);
  assert.equal((await call(db, ME, 'POST', '/api/projects', {})).status, 400);
});

test('calendar: create, range query, move, delete, validation, owner isolation, project unlink', async () => {
  const db = createSqliteD1();
  const proj = (await call(db, ME, 'POST', '/api/projects', { name: 'P' })).json.project;
  const c = await call(db, ME, 'POST', '/api/calendar/events', { title: 'Call', start: '2026-10-15T15:00:00Z', end: '2026-10-15T16:00:00Z', type: 'client_call', projectId: proj.id });
  assert.equal(c.status, 201);
  assert.equal(c.json.event.start, '2026-10-15T15:00:00.000Z');
  const id = c.json.event.id;

  const inRange = await call(db, ME, 'GET', '/api/calendar/events?from=2026-10-12T00:00:00Z&to=2026-10-19T00:00:00Z');
  assert.equal(inRange.json.events.length, 1);
  const outRange = await call(db, ME, 'GET', '/api/calendar/events?from=2026-11-01T00:00:00Z&to=2026-11-08T00:00:00Z');
  assert.equal(outRange.json.events.length, 0);

  const moved = await call(db, ME, 'PATCH', `/api/calendar/events/${id}`, { start: '2026-10-16T15:00:00Z', end: '2026-10-16T16:30:00Z', title: 'Call 2' });
  assert.equal(moved.json.event.end, '2026-10-16T16:30:00.000Z');
  assert.equal((await call(db, ME, 'PATCH', `/api/calendar/events/${id}`, { start: '2026-10-17T10:00:00Z', end: '2026-10-17T09:00:00Z' })).status, 400);
  assert.equal((await call(db, ME, 'POST', '/api/calendar/events', { start: '2026-10-15T15:00:00Z' })).status, 400);
  assert.equal((await call(db, OTHER, 'DELETE', `/api/calendar/events/${id}`)).status, 404);

  await call(db, ME, 'DELETE', `/api/projects/${proj.id}?hard=1`);
  const after = (await call(db, ME, 'GET', '/api/calendar/events?from=2026-10-12T00:00:00Z&to=2026-10-30T00:00:00Z')).json.events;
  assert.equal(after[0].projectId, null);
  assert.equal((await call(db, ME, 'DELETE', `/api/calendar/events/${id}`)).status, 200);
});

test('synced (non-primary) events are read-only', async () => {
  const db = createSqliteD1();
  await call(db, ME, 'GET', '/api/calendar/events');
  db.exec(`INSERT INTO calendar_events (id, tenant_id, user_id, title, start_datetime, end_datetime, calendar_source) VALUES ('gce_1','t','${ME}','HTGR','2026-10-15 23:30:00','2026-10-16 00:30:00','google_calendar')`);
  const list = (await call(db, ME, 'GET', '/api/calendar/events?from=2026-10-15T00:00:00Z&to=2026-10-17T00:00:00Z')).json.events;
  assert.equal(list[0].readOnly, true);
  assert.equal((await call(db, ME, 'PATCH', '/api/calendar/events/gce_1', { title: 'x' })).status, 409);
});

test('unauthenticated and unknown routes', async () => {
  const db = createSqliteD1();
  assert.equal((await call(db, '', 'GET', '/api/tickets')).status, 401);
  const res = await handleWorkData(new Request('https://x.test/api/other'), db, ME);
  assert.equal(res, null);
});


test('project resources: full CRUD through create/update, dedupe, cleanup on hard delete', async () => {
  const db = createSqliteD1();
  const created = await call(db, ME, 'POST', '/api/projects', { name: 'Res', resources: [
    { provider: 'Cloudflare', resourceType: 'worker', resourceId: 'w1' },
    { provider: 'cloudflare', resourceType: 'worker', resourceId: 'w1' },
    { provider: '', resourceType: 'x', resourceId: 'y' },
  ] });
  const id = created.json.project.id;
  assert.deepEqual(created.json.project.resources, [{ provider: 'cloudflare', resourceType: 'worker', resourceId: 'w1' }]);
  const added = await call(db, ME, 'PATCH', `/api/projects/${id}`, { resources: [
    { provider: 'cloudflare', resourceType: 'worker', resourceId: 'w1' }, { provider: 'github', resourceType: 'repo', resourceId: 'o/r' } ] });
  assert.equal(added.json.project.resources.length, 2);
  assert.equal((await call(db, ME, 'GET', `/api/projects/${id}`)).json.project.resources.length, 2);
  const untouched = await call(db, ME, 'PATCH', `/api/projects/${id}`, { name: 'Res2' });
  assert.equal(untouched.json.project.resources.length, 2, 'patches without resources leave links alone');
  const removed = await call(db, ME, 'PATCH', `/api/projects/${id}`, { resources: [] });
  assert.deepEqual(removed.json.project.resources, []);
  await call(db, ME, 'PATCH', `/api/projects/${id}`, { resources: [{ provider: 'github', resourceType: 'repo', resourceId: 'o/r' }] });
  await call(db, ME, 'DELETE', `/api/projects/${id}?hard=1`);
  const left = await db.prepare('SELECT COUNT(*) n FROM project_resources WHERE project_id = ?').bind(id).first();
  assert.equal(left.n, 0);
});

test('projects are owned by account_id, not the creator user id', async () => {
  const db = createSqliteD1();
  const created = await call(db, ME, 'POST', '/api/projects', { name: 'Account A project' }, 'account_a');
  assert.equal(created.status, 201);
  assert.equal(created.json.project.accountId, 'account_a');
  const id = created.json.project.id;
  assert.equal((await call(db, ME, 'GET', '/api/projects', undefined, 'account_a')).json.projects.length, 1);
  assert.equal((await call(db, ME, 'GET', '/api/projects', undefined, 'account_b')).json.projects.length, 0);
  assert.equal((await call(db, ME, 'PATCH', `/api/projects/${id}`, { name: 'cross-account' }, 'account_b')).status, 404);
  assert.equal((await call(db, ME, 'PATCH', `/api/projects/${id}`, { name: 'renamed' }, 'account_a')).status, 200);
});
