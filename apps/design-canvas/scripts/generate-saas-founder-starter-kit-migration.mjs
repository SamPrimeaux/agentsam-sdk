import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = path.resolve('apps/design-canvas/templates/creative/design-canvas');
const packSlug = 'saas-founder-starter-kit';
const packTitle = 'SaaS Founder Starter Kit';
const entries = [
  ['tpl_sfk_lean_canvas_v1','AS-SFSK-001','lean-canvas','document_template','strategy','One-Page Lean Canvas / Business Model Snapshot','A concise business-model snapshot for validating customers, problems, value, channels, revenue and the next risk to test.','Align the business around a testable customer problem and a clear path to value.',30],
  ['tpl_sfk_pricing_matrix_v1','AS-SFSK-002','pricing-packaging-matrix','spreadsheet_template','finance','Pricing & Packaging Matrix','Compare tiers, limits, price points, upgrade triggers, billing cadence and add-on services in an editable workbook.','Define simple packages and the upgrade triggers that make the next tier valuable.',31],
  ['tpl_sfk_sop_v1','AS-SFSK-003','standard-operating-procedure','document_template','operations','Standard Operating Procedure (SOP)','A repeatable step-by-step procedure with an owner, trigger, definition of done and troubleshooting guidance.','Document a recurring business task so another capable person can complete it without guessing.',32],
  ['tpl_sfk_customer_discovery_v1','AS-SFSK-004','customer-discovery-interview','document_template','product','Customer Discovery & Interview Notes','Capture current workflows, pain, direct customer language, willingness-to-pay signals and assumptions separately from facts.','Record customer discovery conversations without confusing assumptions with evidence.',33],
  ['tpl_sfk_prd_feature_brief_v1','AS-SFSK-005','prd-feature-brief','document_template','product','Product Requirements Document (PRD) / Feature Brief','A concise, testable feature brief covering problem, scope, user flows, edge cases, acceptance criteria and success measures.','Align product and engineering on what must ship, what is explicitly out of scope and how success will be verified.',34],
  ['tpl_sfk_release_notes_v1','AS-SFSK-006','release-notes-changelog','document_template','release','Release Notes / Changelog','A customer-readable release summary organized around New, Improved and Fixed changes.','Communicate what changed and why it matters without exposing internal engineering jargon.',35],
  ['tpl_sfk_adr_v1','AS-SFSK-007','architecture-decision-record','document_template','engineering','Architecture Decision Record (ADR)','A permanent, concise record of a technical decision, its context, alternatives and trade-offs.','Record major technical choices so future work can understand why the system is shaped this way.',36],
  ['tpl_sfk_api_contract_v1','AS-SFSK-008','api-data-contract-spec','document_template','engineering','API & Data Contract Spec','Document endpoint or event behavior, authentication, request and response shapes, errors and retry semantics.','Keep frontend, backend and third-party integration contracts aligned.',37],
  ['tpl_sfk_deployment_runbook_v1','AS-SFSK-009','launch-deployment-runbook','document_template','deployment','Launch & Deployment Runbook','A repeatable pre-flight, deployment, post-deploy verification and rollback procedure.','Reduce release risk by recording the exact steps, owners and recovery path before shipping.',38],
  ['tpl_sfk_financial_model_v1','AS-SFSK-010','saas-financial-unit-economics','spreadsheet_template','finance','SaaS Financial & Unit Economics Model','A four-tab workbook for monthly actuals, fixed and variable costs, unit economics and conservative/base/optimistic scenarios.','Track MRR, cash, churn, gross margin, CAC and runway. Enter your own figures; no business assumptions are prefilled.',39],
  ['tpl_sfk_sales_proposal_v1','AS-SFSK-011','sales-demo-discovery-proposal','document_template','sales','Sales / Demo Discovery & Proposal','A reusable discovery call record and one-page proposal structure with clear investment and next steps.','Turn a prospect conversation into a grounded proposal without inventing commitments.',40],
  ['tpl_sfk_onboarding_playbook_v1','AS-SFSK-012','customer-onboarding-help-center','document_template','customer_success','Customer Onboarding & Help Center Playbook','A quick-start guide, 30–60–90 day customer checkpoints and a starter FAQ structure.','Help new customers reach first value and make support repeatable.',41],
];

const rawSql = value => ({ __sql: value });
const quote = value => value && typeof value === 'object' && typeof value.__sql === 'string'
  ? value.__sql
  : value === null || value === undefined
    ? 'NULL'
    : "'" + String(value).replaceAll("'", "''") + "'";
const platformOwnerSql = "(SELECT id FROM auth_users WHERE is_superadmin = 1 AND status = 'active' ORDER BY id LIMIT 1)";
const platformStorageAccountSql = `(SELECT g.provider_account_id FROM agentsam_plugin_oauth_grants g JOIN agentsam_plugin_installations i ON i.id = g.installation_id JOIN agentsam_plugins p ON p.id = i.plugin_id WHERE i.account_id = ${platformOwnerSql} AND p.plugin_key = 'cloudflare' AND p.provider_key = 'cloudflare' AND i.enabled = 1 AND i.setup_status = 'connected' AND g.provider_key = 'cloudflare' AND g.revoked_at IS NULL ORDER BY g.updated_at DESC LIMIT 1)`;
const platformStorageInstallationSql = `(SELECT i.id FROM agentsam_plugin_installations i JOIN agentsam_plugins p ON p.id = i.plugin_id JOIN agentsam_plugin_oauth_grants g ON g.installation_id = i.id WHERE i.account_id = ${platformOwnerSql} AND p.plugin_key = 'cloudflare' AND p.provider_key = 'cloudflare' AND i.enabled = 1 AND i.setup_status = 'connected' AND g.provider_key = 'cloudflare' AND g.provider_account_id = ${platformStorageAccountSql} AND g.revoked_at IS NULL ORDER BY g.updated_at DESC LIMIT 1)`;
const valueRows = [];
let columnsForInsert;
let updatesForInsert;
const report = [];

for (const [id,sku,slug,kind,category,title,description,useCase,sortOrder] of entries) {
  const isDocument = kind === 'document_template';
  const filename = isDocument ? 'document.json' : 'spreadsheet.json';
  const relativePath = path.join(isDocument ? 'documents' : 'spreadsheets', packSlug, slug, 'v1', filename);
  const filePath = path.join(root, relativePath);
  const content = fs.readFileSync(filePath, 'utf8');
  const payload = JSON.parse(content);
  if (isDocument && payload.type !== 'document') throw new Error(`${id}: expected document payload`);
  if (!isDocument && payload.type !== 'spreadsheet') throw new Error(`${id}: expected spreadsheet payload`);
  const sha = crypto.createHash('sha256').update(content).digest('hex');
  const payloadKey = `templates/creative/design-canvas/${relativePath.split(path.sep).join('/')}`;
  const schema = isDocument
    ? 'https://schemas.inneranimalmedia.com/design-canvas/document/v1.schema.json'
    : 'https://schemas.inneranimalmedia.com/design-canvas/spreadsheet/v1.schema.json';
  const renderer = isDocument ? 'design-canvas.document' : 'design-canvas.spreadsheet';
  const tags = ['business','founder','saas',isDocument?'document':'spreadsheet','starter-kit'];
  const specs = {
    document_type: isDocument ? 'document' : 'spreadsheet',
    document_engine: isDocument ? 'TextDocument' : 'SpreadsheetDocument',
    template_role: isDocument ? 'document' : 'spreadsheet',
    scaffold: { editable: true, stock_images: false, example_content: false },
    collection: packSlug,
    quality: isDocument ? 'editorial' : 'functional',
    ...(isDocument ? {} : {
      sheet_count: payload.data.sheets.length,
      column_count: Math.max(...payload.data.sheets.map(sheet => sheet.columns.length)),
      formula_support: 'same-sheet arithmetic, aggregate functions and IFERROR',
    }),
  };
  const columns = [
    'id','sku','app_id','resource_kind','pack_slug','pack_title','category','title','description','use_case',
    'tags_json','specs_json','payload_storage_provider','payload_storage_account_id','payload_storage_bucket',
    'payload_storage_access_mode','payload_storage_binding_name','payload_storage_installation_id',
    'payload_r2_key','payload_sha256','payload_schema_uri',
    'preview_storage_provider','preview_storage_account_id','preview_storage_bucket','preview_storage_access_mode',
    'preview_storage_binding_name','preview_storage_installation_id','preview_r2_key',
    'renderer_key','compatible_apps_json','source_refs_json','version','status','sort_order',
  ];
  const values = [
    id,sku,'design-canvas',kind,packSlug,packTitle,category,title,description,useCase,
    JSON.stringify(tags),JSON.stringify(specs),'cloudflare_r2',rawSql(platformStorageAccountSql),'theme-store',
    'plugin_oauth',null,rawSql(platformStorageInstallationSql),payloadKey,sha,schema,
    'cloudflare_r2',rawSql(platformStorageAccountSql),'theme-store','plugin_oauth',null,
    rawSql(platformStorageInstallationSql),null,renderer,'["design-canvas"]','[]',1,'active',sortOrder,
  ];
  const updates = columns.slice(1).map(column => `${column}=excluded.${column}`).join(',\n    ');
  columnsForInsert = columns;
  updatesForInsert = updates;
  valueRows.push(values.map(quote).join(', '));
  report.push({ id, sku, title, kind, payloadKey, sha256: sha, bytes: Buffer.byteLength(content) });
}

const insert = `INSERT INTO studio_templates (${columnsForInsert.join(', ')})
VALUES
  ${valueRows.map(values => '(' + values + ')').join(',\n  ')}
ON CONFLICT(id) DO UPDATE SET
    ${updatesForInsert},
    updated_at=unixepoch();`;
const migration = [
  '-- agentsam-engine: d1',
  '-- Seed the SaaS Founder Starter Kit into the canonical studio_templates catalog.',
  '-- Payload locations/access live in studio_templates; Cloudflare credentials resolve through the referenced plugin installation.',
  '',
  insert,
  '',
].join('\n');
const migrationPath = path.resolve('apps/local-studio/backend/migrations/1447_saas_founder_starter_kit_storage_alignment.sql');
fs.writeFileSync(migrationPath, migration);
console.log(JSON.stringify({ migrationPath, count: report.length, templates: report }, null, 2));
