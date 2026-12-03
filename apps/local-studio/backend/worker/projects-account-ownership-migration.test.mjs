import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const MAIN = 'au_871d920d1233cbd1';
const DYLAN = 'au_61e0dd61ed95a3fd';
const JAKE = 'au_9878d35b7e69647d';
const KEARN = 'au_ba72f622e273bffb';
const PAWLOVE = 'au_a32bc1ad95b04890';
const NATASHA = 'au_e435c673b33dc1c5';
const JUSTIN = 'au_bf0f25e4afd68d7c';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec([
    'CREATE TABLE accounts (id TEXT PRIMARY KEY, display_name TEXT, type TEXT, status TEXT)',
    'CREATE TABLE account_memberships (account_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL, PRIMARY KEY (account_id,user_id))',
    'CREATE TABLE tenants (id TEXT PRIMARY KEY, name TEXT, owner_account_id TEXT)',
    'CREATE TABLE workspaces (id TEXT PRIMARY KEY, user_id TEXT, tenant_id TEXT, owner_tenant_id TEXT)',
    'CREATE TABLE clients (id TEXT PRIMARY KEY, name TEXT, display_name TEXT, contact_name TEXT, is_internal INTEGER NOT NULL DEFAULT 0)',
    'CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, owner_user_id TEXT, tenant_id TEXT, workspace_id TEXT, client_id TEXT, client_name TEXT, status TEXT, updated_at TEXT)',
    'CREATE TABLE agentsam_capabilities (capability_key TEXT PRIMARY KEY, domain TEXT NOT NULL, verb TEXT NOT NULL, description TEXT NOT NULL, is_mutating INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1, updated_at INTEGER DEFAULT (unixepoch()))',
    "CREATE TABLE agentsam_tools (id TEXT PRIMARY KEY, tool_name TEXT NOT NULL, display_name TEXT NOT NULL, tool_category TEXT NOT NULL, handler_type TEXT NOT NULL DEFAULT 'mcp', description TEXT, input_schema TEXT, output_schema TEXT, risk_level TEXT NOT NULL DEFAULT 'low', requires_approval INTEGER NOT NULL DEFAULT 0, requires_confirmation INTEGER NOT NULL DEFAULT 0, max_calls_per_session INTEGER, is_active INTEGER NOT NULL DEFAULT 1, is_global INTEGER DEFAULT 1, tool_key TEXT UNIQUE, capability_key TEXT, handler_key TEXT, dispatch_target TEXT NOT NULL DEFAULT 'internal', connector_access_class TEXT NOT NULL DEFAULT 'read', account_id TEXT, updated_at INTEGER DEFAULT (unixepoch()))",
    "CREATE TABLE agentsam_tool_policy (tool_id TEXT PRIMARY KEY, risk_level TEXT NOT NULL DEFAULT 'low', requires_approval INTEGER NOT NULL DEFAULT 0, requires_confirmation INTEGER NOT NULL DEFAULT 0, dispatch_target TEXT NOT NULL DEFAULT 'internal', connector_access_class TEXT NOT NULL DEFAULT 'read', max_calls_per_session INTEGER, updated_at INTEGER DEFAULT (unixepoch()))",
    "CREATE TABLE agentsam_tool_capabilities (tool_id TEXT NOT NULL, capability_key TEXT NOT NULL, requirement_type TEXT NOT NULL DEFAULT 'required', is_primary INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tool_id,capability_key))",
    'CREATE TABLE agentsam_mcp_allowlist (id TEXT PRIMARY KEY, user_id TEXT, workspace_id TEXT, tool_key TEXT)',
  ].join(';'));

  const accountInsert = db.prepare('INSERT INTO accounts VALUES (?, ?, ?, ?)');
  for (const row of [
    [MAIN, 'Sam Primeaux', 'human', 'active'],
    ['au_c4bf765aff63b31f', 'Sam Primeaux iCloud', 'human', 'active'],
    [DYLAN, 'Dylan Hollier', 'human', 'pending'],
    [JAKE, 'Jake Waalk', 'human', 'pending'],
    [KEARN, 'Kearn Dooley', 'human', 'pending'],
    [PAWLOVE, 'Paw Love Rescue', 'business', 'pending'],
    [NATASHA, 'Natasha Cloteaux', 'human', 'pending'],
    [JUSTIN, 'Justin Molaison', 'human', 'pending'],
  ]) accountInsert.run(...row);

  const membershipInsert = db.prepare('INSERT INTO account_memberships VALUES (?, ?, ?, ?)');
  for (const accountId of [MAIN, DYLAN, JAKE, KEARN, PAWLOVE, NATASHA, JUSTIN]) {
    membershipInsert.run(accountId, accountId, 'owner', 'active');
  }

  const tenantInsert = db.prepare('INSERT INTO tenants VALUES (?, ?, ?)');
  for (const row of [
    ['tenant_sam_primeaux', 'Sam Primeaux — Owner / Superadmin', 'au_c4bf765aff63b31f'],
    ['tenant_platform', 'Platform', null],
    ['tenant_meauxbility', 'Meauxbility', null],
    ['tenant_dylan_hollier', 'Dylan Hollier', DYLAN],
    ['tenant_jake_waalk', 'Jake Waalk', JAKE],
    ['tenant_kearn_dooley_ncnh', 'Kearn Dooley NCNH', KEARN],
    ['tenant_pawlove', 'Paw Love Rescue', PAWLOVE],
    ['tenant_natasha_cloteaux', 'Natasha Cloteaux', NATASHA],
  ]) tenantInsert.run(...row);

  const workspaceInsert = db.prepare('INSERT INTO workspaces VALUES (?, ?, ?, ?)');
  for (const row of [
    ['ws_inneranimalmedia', MAIN, 'tenant_sam_primeaux', 'tenant_sam_primeaux'],
    ['ws_inneranimalmedia_mcp', MAIN, 'tenant_sam_primeaux', 'tenant_sam_primeaux'],
    ['ws_designstudio', null, 'tenant_sam_primeaux', null],
    ['ws_legendary_os', null, 'tenant_sam_primeaux', 'tenant_sam_primeaux'],
    ['ws_meauxcloud', MAIN, null, 'tenant_sam_primeaux'],
    ['ws_meauxbility', MAIN, 'tenant_nonprofit_organization', 'tenant_sam_primeaux'],
    ['ws_anythingfloorsandmore', 'usr_dylan_hollier', 'tenant_anything_floors_2026', 'tenant_dylan_hollier'],
    ['ws_pawloverescue', MAIN, 'tenant_pawlove', 'tenant_pawlove'],
    ['ws_pelicanpeptides', MAIN, 'tenant_pelican_peptides', 'tenant_pelican_peptides'],
    ['ws_fuelnfreetime', null, 'tenant_sam_primeaux', 'tenant_fuelnfreetime'],
    ['ws_companionscpas', null, 'tenant_sam_primeaux', 'tenant_sam_primeaux'],
    ['ws_newiberiachurchofchrist', MAIN, 'tenant_newiberia_20260110', 'tenant_newiberia_20260110'],
    ['ws_cajunengravincompany', MAIN, 'tenant_sam_primeaux', null],
    ['ws_innerautodidact_platform', null, null, null],
  ]) workspaceInsert.run(...row);

  const clientInsert = db.prepare('INSERT INTO clients VALUES (?, ?, ?, ?, ?)');
  for (const row of [
    ['client_sam_primeaux', 'Inner Animal Media', 'Inner Animal Media', 'Sam Primeaux', 1],
    ['client_meauxbility', 'Meauxbility Foundation', 'Meauxbility Foundation', 'Sam Primeaux', 1],
    ['client_dylan_hollier', 'Anything Floors and More', 'Anything Floors and More', 'Dylan Hollier', 0],
    ['client_jake_waalk', 'Shinshu Solutions', 'Shinshu Solutions', 'Jake Waalk', 0],
    ['client_kearn_ncnh', 'New Creation Natural Health', 'New Creation Natural Health', 'Kearn Dooley', 0],
    ['client_pawlove', 'Paw Love Rescue', 'Paw Love Rescue', 'Sissy Jeansonne', 0],
    ['client_natasha_cloteaux', 'Pelican Peptides / Natasha Cloteaux', 'Pelican Peptides', 'Natasha Cloteaux', 0],
    ['client_fuelnfreetime', 'Fuel & Free Time', 'Fuel & Free Time', 'Justin Molaison', 0],
    ['client_companions_cpas', 'Companions of CPAS', 'Companions of CPAS', 'Lori Sipper', 0],
  ]) clientInsert.run(...row);

  const insert = db.prepare("INSERT INTO projects (id,name,owner_user_id,tenant_id,workspace_id,client_id,client_name,status,updated_at) VALUES (?,?,?,?,?,?,?,'active','2026-12-01')");
  const project = (id, name, tenant = 'tenant_sam_primeaux', workspace = 'ws_inneranimalmedia', clientId = null, clientName = null, owner = MAIN) =>
    insert.run(id, name, owner, tenant, workspace, clientId, clientName);

  project('proj_agentsam_sdk', 'AgentSam SDK', undefined, undefined, null, 'InnerAnimalMedia');
  project('proj_mtfdw8ll_ho75wz', 'AgentSamRemix', undefined, undefined);
  project('proj_mrb5shkc_3kos2c', 'DreamHouse', undefined, undefined);
  project('proj_mt55d26w_exdowk', 'Gerald Bathroom', undefined, undefined);
  project('inneranimalmedia', 'InnerAnimalMedia', undefined, undefined, 'client_sam_primeaux', 'InnerAnimalMedia');
  project('proj_inneranimal_mcp_007', 'InnerAnimal MCP', undefined, 'ws_inneranimalmedia_mcp', 'client-inneranimalmedia', 'InnerAnimalMedia');
  project('proj_inneranimalmedia_003', 'InnerAnimalMedia Services', undefined, 'ws_inneranimalmedia_mcp', 'client-inneranimalmedia', 'InnerAnimalMedia');
  project('proj_iam_services_002', 'IAM Services', undefined, 'ws_inneranimalmedia_mcp', 'client-inneranimalmedia', 'InnerAnimalMedia');
  project('proj_mcp_server_015', 'MCP Server', undefined, 'ws_inneranimalmedia_mcp', 'client-inneranimalmedia', 'InnerAnimalMedia');
  project('proj_meaux_services_004', 'Meaux Services', undefined, 'ws_inneranimalmedia_mcp', 'client-inneranimalmedia', 'InnerAnimalMedia');
  project('proj_meauxide_010', 'MeauxIDE', undefined, 'ws_inneranimalmedia_mcp', 'client-inneranimalmedia', 'InnerAnimalMedia');
  project('proj_legendary_os', 'Legendary OS', undefined, 'ws_legendary_os');
  project('proj_sam_primeaux_portfolio_024', 'Sam Primeaux Portfolio', undefined, 'ws_designstudio', 'client-sam-primeaux', 'Sam Primeaux');
  project('proj_mcprimeaux_012', 'MCPrimeaux', undefined, 'ws_designstudio', 'client-inneranimalmedia', 'InnerAnimalMedia');
  project('proj_meauxcloud_018', 'MeauxCloud', undefined, 'ws_meauxcloud', 'client-inneranimalmedia', 'InnerAnimalMedia');
  project('proj_meauxcad_025', 'MeauxCAD Platform', undefined, null, 'client-inneranimalmedia', 'InnerAnimalMedia');
  project('proj_gorilla_mode', 'Gorilla Mode', 'tenant_platform', 'ws_inneranimalmedia');
  project('meauxcloud', 'MeauxCloud Platform', 'tenant_platform', 'ws_meauxcloud', 'client_e148576390adcf16', 'Internal Project');
  project('meauxbility', 'Meauxbility', 'tenant_meauxbility', 'ws_meauxbility', 'client_meauxbility', 'Meauxbility Foundation');
  project('proj_samspeaks_1d74fd', 'SamSpeaks', null, null, null, null);
  project('proj_localstudio_8949e0', 'Local Studio', null, null, null, null);
  project('proj_meauxbility_001', 'Meauxbility Primary Platform', undefined, 'ws_meauxbility', 'client-meauxbility', 'Meauxbility 501(c)(3)');

  project('anything_floors', 'Anything Floors', 'tenant_dylan_hollier', 'ws_anythingfloorsandmore', 'client_dylan_hollier', 'Dylan Hollier');
  project('proj_anything_floors_017', 'Anything Floors & More Website', undefined, 'ws_anythingfloorsandmore', 'client-anything-floors', 'Anything Floors & More');
  project('shinshu_solutions', 'Shinshu Solutions', 'tenant_jake_waalk', 'ws_inneranimalmedia', 'client_jake_waalk', 'Jake Waalk');
  project('newiberiachurchofchrist', 'New Creation Natural Health', 'tenant_kearn_dooley_ncnh', 'ws_newiberiachurchofchrist', 'client_kearn_ncnh', 'Kearn Dooley');
  project('paw_love', 'Paw Love Rescue', 'tenant_pawlove', 'ws_pawloverescue', 'client_pawlove', 'Sissy Jeansonne');
  project('proj_pawlove_009', 'Paw Love Rescue Website', undefined, 'ws_pawloverescue', 'client-pawlove', 'Paw Love Rescue');
  project('pelican_peptides', 'Pelican Peptides', 'tenant_natasha_cloteaux', 'ws_pelicanpeptides', 'client_natasha_cloteaux', 'Natasha Cloteaux');
  project('proj_pelican_peptides_016', 'Pelican Peptides Website', undefined, 'ws_pelicanpeptides', 'client-pelican-peptides', 'Pelican Peptides');
  project('proj_fuelnfreetime', 'Fuel & Free Time', undefined, 'ws_fuelnfreetime', 'client_fuelnfreetime', 'Fuel & Free Time');

  project('proj_companions_cpas_web', 'Companions of CPAS Website', undefined, 'ws_companionscpas', 'client_companions_cpas', 'Companions of CPAS');
  project('proj_new_iberia_church_020', 'New Iberia Church of Christ Website', undefined, 'ws_newiberiachurchofchrist', 'client-new-iberia-church', 'New Iberia Church of Christ');
  project('proj_reynoldswrite_021', 'Reynolds Write', undefined, 'ws_inneranimalmedia', 'client-reynoldswrite', 'Reynolds Write');
  project('proj_cajunengravincompany', 'Cajun Engravin Co', undefined, 'ws_cajunengravincompany', null, 'Cajun Engravin Co');
  project('proj_iautodidact_app_005', 'iAutodidact App', undefined, 'ws_innerautodidact_platform', null, 'iAutodidact');
  project('proj_innerautodidact_platform_011', 'InnerAutodidact Platform', undefined, 'ws_innerautodidact_platform', null, 'InnerAutodidact');

  return db;
}

test('1417 backfills only verified personal and customer-owned projects to account_id', () => {
  const db = fixture();
  try {
    const migration = readFileSync(
      fileURLToPath(new URL('../migrations/1421_projects_account_ownership.sql', import.meta.url)),
      'utf8',
    );
    db.exec(migration);

    const assignments = db.prepare('SELECT id, account_id FROM projects WHERE account_id IS NOT NULL ORDER BY id').all();
    const actual = Object.fromEntries(assignments.map(row => [row.id, row.account_id]));
    const expected = {
      proj_agentsam_sdk: MAIN,
      proj_mtfdw8ll_ho75wz: MAIN,
      proj_mrb5shkc_3kos2c: MAIN,
      proj_mt55d26w_exdowk: MAIN,
      inneranimalmedia: MAIN,
      proj_inneranimal_mcp_007: MAIN,
      proj_inneranimalmedia_003: MAIN,
      proj_iam_services_002: MAIN,
      proj_mcp_server_015: MAIN,
      proj_meaux_services_004: MAIN,
      proj_meauxide_010: MAIN,
      proj_legendary_os: MAIN,
      proj_sam_primeaux_portfolio_024: MAIN,
      proj_mcprimeaux_012: MAIN,
      proj_meauxcloud_018: MAIN,
      proj_meauxcad_025: MAIN,
      proj_gorilla_mode: MAIN,
      meauxcloud: MAIN,
      meauxbility: MAIN,
      proj_samspeaks_1d74fd: MAIN,
      proj_localstudio_8949e0: MAIN,
      anything_floors: DYLAN,
      proj_anything_floors_017: DYLAN,
      shinshu_solutions: JAKE,
      newiberiachurchofchrist: KEARN,
      paw_love: PAWLOVE,
      proj_pawlove_009: PAWLOVE,
      pelican_peptides: NATASHA,
      proj_pelican_peptides_016: NATASHA,
      proj_fuelnfreetime: JUSTIN,
    };
    assert.deepEqual(actual, expected);

    const ambiguous = db.prepare(
      "SELECT id, account_id FROM projects WHERE id IN ('proj_meauxbility_001','proj_companions_cpas_web','proj_new_iberia_church_020','proj_reynoldswrite_021','proj_cajunengravincompany','proj_iautodidact_app_005','proj_innerautodidact_platform_011') ORDER BY id",
    ).all();
    assert.equal(ambiguous.length, 7);
    assert.ok(ambiguous.every(row => row.account_id == null));

    const columns = db.prepare("SELECT name FROM pragma_table_info('projects')").all().map(row => row.name);
    assert.ok(columns.includes('account_id'));
    assert.ok(!columns.includes('owner_account_id'));

    const tool = db.prepare("SELECT tool_key,handler_type,handler_key,capability_key,is_active,is_global,dispatch_target,connector_access_class,account_id FROM agentsam_tools WHERE id='ast_work_project_context_read'").get();
    assert.deepEqual({ ...tool }, {
      tool_key: 'work_project_context_read',
      handler_type: 'workflow',
      handler_key: 'work_project_context_read',
      capability_key: 'work.project.read',
      is_active: 1,
      is_global: 1,
      dispatch_target: 'internal',
      connector_access_class: 'read',
      account_id: null,
    });

    const policy = db.prepare("SELECT risk_level,requires_approval,requires_confirmation,dispatch_target,connector_access_class,max_calls_per_session FROM agentsam_tool_policy WHERE tool_id='ast_work_project_context_read'").get();
    assert.deepEqual({ ...policy }, {
      risk_level: 'low',
      requires_approval: 0,
      requires_confirmation: 0,
      dispatch_target: 'internal',
      connector_access_class: 'read',
      max_calls_per_session: null,
    });
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM agentsam_tool_capabilities WHERE tool_id='ast_work_project_context_read'").get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM agentsam_mcp_allowlist').get().count, 0);
  } finally {
    db.close();
  }
});
