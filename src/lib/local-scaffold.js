/**
 * Local-first scaffold — prove locally, then graduate with real Cloudflare / GCP / Docker tooling.
 */

import pkg from '../../package.json' with { type: 'json' };
import { createProjectManifest } from './project-config.js';
import { defaultProjectRules } from './project-rules.js';

const LANE_KEYS = {
  '1': 'fullstack',
  '2': 'cms',
  '3': 'data',
  '4': 'crm',
  '5': 'creative',
  fullstack: 'fullstack',
  cms: 'cms',
  data: 'data',
  crm: 'crm',
  creative: 'creative',
};

const LANE_LABELS = {
  fullstack: 'Full Stack',
  cms: 'CMS',
  data: 'Data Solutions',
  crm: 'Customer Management',
  creative: 'Creative & Design',
};

const AGENT_FOR_LANE = {
  fullstack: 'orchestrator',
  cms: 'cms',
  data: 'data',
  crm: 'crm',
  creative: 'creative',
};

const RUN_TARGETS = {
  '1': 'local',
  '2': 'cloudflare',
  '3': 'gcp',
  '4': 'docker',
  local: 'local',
  cloudflare: 'cloudflare',
  gcp: 'gcp',
  docker: 'docker',
};

export { LANE_KEYS, LANE_LABELS, RUN_TARGETS };

export function normalizeLane(raw) {
  const k = String(raw || 'fullstack').trim().toLowerCase();
  return LANE_KEYS[k] || (LANE_LABELS[k] ? k : 'fullstack');
}

export function normalizeRunTarget(raw) {
  const k = String(raw || 'local').trim().toLowerCase();
  return RUN_TARGETS[k] || 'local';
}

export function sdkDependencySpec(rawVersion) {
  const version = String(rawVersion || '').trim();
  if (!version) return 'latest';
  return version.includes('-') ? version : `^${version}`;
}

function migrationSql(laneKey) {
  const cmsExtra =
    laneKey === 'cms'
      ? `
CREATE TABLE IF NOT EXISTS cms_pages (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  hero_asset_key TEXT,
  content_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cms_assets (
  id TEXT PRIMARY KEY,
  r2_key TEXT NOT NULL UNIQUE,
  title TEXT,
  alt_text TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`
      : '';

  return `-- AgentSam local schema (${laneKey})
CREATE TABLE IF NOT EXISTS agent_sessions (
  id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  lane TEXT NOT NULL,
  goal TEXT,
  status TEXT NOT NULL DEFAULT 'created',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS agent_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (session_id) REFERENCES agent_sessions(id)
);

CREATE TABLE IF NOT EXISTS agent_tool_calls (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  input_json TEXT,
  output_json TEXT,
  requires_approval INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  FOREIGN KEY (session_id) REFERENCES agent_sessions(id)
);
${cmsExtra}
`.trim();
}

/**
 * @param {{ projectName: string, laneKey: string, laneLabel: string, agent: string, runTarget: string, sdkVersion: string }}
 */
export function buildLocalScaffoldFiles({
  projectName,
  laneKey,
  laneLabel,
  agent,
  runTarget,
  sdkVersion = pkg.version,
}) {
  const sdkRange = sdkDependencySpec(sdkVersion);
  const migration = migrationSql(laneKey);

  return [
    {
      path: '.agentsam/config.json',
      content: `${JSON.stringify(
        createProjectManifest({
          projectName,
          preset: laneKey,
          profile: agent,
          runTarget,
          sdkVersion,
        }),
        null,
        2,
      )}\n`,
    },
    {
      path: '.agentsamrules',
      content: defaultProjectRules(projectName),
    },
    {
      path: '.agentsam/start-local.md',
      content: `# Agent Sam local project

Local is the default authority. No Worker, Cloudflare account, tunnel, or hosted database is required.

\`\`\`bash
npm install
npm run smoke
npm run status
npm run dev
\`\`\`

Useful local surfaces:

\`\`\`bash
npm run db:status
npx agentsam                    # enter Agent Sam
npx agentsam start-local        # PTY on ws://127.0.0.1:18766
npm run ollama:setup            # optional local/free model config
npm run ollama:status           # probe local Ollama + models
\`\`\`

The local SQLite database lives at \`.agentsam/data/agentsam.sqlite\` and is initialized from \`db/schema.sql\`.

When you're ready to run on Cloudflare, GCP, or Docker (all supported end-to-end):

\`\`\`bash
npx agentsam connections setup   # Cloudflare OAuth (Local Studio)
npx agentsam google-cloud doctor # GCP OAuth / gcloud
npx agentsam dockerize           # Containerize this project
npx agentsam deploy              # Cloudflare Worker graduation
\`\`\`
`,
    },
    {
      path: '.gitignore',
      content: `node_modules/
.env
.dev.vars
dist/
.wrangler/
.agentsam/data/
.agentsam/cli.json
.agentsam/tui-venv/
.agentsam/knowledge/
.agentsam/cache/
.agentsam/merkle/
.agentsam/merkle.json
*.db
*.sqlite
*.sqlite-*
`,
    },
    {
      path: 'package.json',
      content: `${JSON.stringify(
        {
          name: projectName,
          version: '0.1.0',
          type: 'module',
          private: true,
          scripts: {
            dev: 'node --env-file=.env --watch src/dev-server.js',
            start: 'node --env-file=.env src/dev-server.js',
            smoke: 'node --env-file=.env ./scripts/smoke.mjs',
            status: 'agentsam status',
            'db:init': 'agentsam db init',
            'db:status': 'agentsam db status',
            pty: 'agentsam start-local',
            'ollama:setup': 'agentsam ollama setup',
            'ollama:status': 'agentsam ollama status',
            deploy: 'agentsam deploy',
          },
          engines: {
            node: '>=22.5.0',
          },
          dependencies: {
            '@inneranimalmedia/agentsam-sdk': sdkRange,
          },
        },
        null,
        2,
      )}\n`,
    },
    {
      path: '.env',
      content: `AGENTSAM_PROJECT=${projectName}
AGENTSAM_LANE=${laneKey}
AGENTSAM_AGENT=${agent}
AGENTSAM_DB=.agentsam/data/agentsam.sqlite
PORT=8787
`,
    },
    {
      path: '.env.example',
      content: `AGENTSAM_PROJECT=${projectName}
AGENTSAM_LANE=${laneKey}
AGENTSAM_AGENT=${agent}
AGENTSAM_DB=.agentsam/data/agentsam.sqlite
PORT=8787

# Optional free/local model runtime. Enable with: agentsam ollama setup
# OLLAMA_BASE_URL=http://127.0.0.1:11434
# OLLAMA_MODEL=qwen2.5-coder
# OLLAMA_EMBED_MODEL=mxbai-embed-large
`,
    },
    {
      path: 'db/schema.sql',
      content: `${migration}\n`,
    },
    {
      path: 'src/agent.js',
      content: `import { AgentSam } from '@inneranimalmedia/agentsam-sdk';

export function createAgent(options = {}) {
  return new AgentSam({
    env: options.env || {},
    project: options.project || process.env.AGENTSAM_PROJECT || '${projectName}',
    lane: options.lane || process.env.AGENTSAM_LANE || '${laneKey}',
    agent: options.agent || process.env.AGENTSAM_AGENT || '${agent}',
  });
}
`,
    },
    {
      path: 'src/dev-server.js',
      content: `import { createServer } from 'node:http';
import { createLocalSqliteDatabase } from '@inneranimalmedia/agentsam-sdk/local/sqlite';
import { createAgent } from './agent.js';

const port = Number(process.env.PORT || 8787);
const DB = await createLocalSqliteDatabase(
  process.env.AGENTSAM_DB || '.agentsam/data/agentsam.sqlite',
);
const app = createAgent({ env: { DB } });

const server = createServer(async (req, res) => {
  const url = \`http://127.0.0.1:\${port}\${req.url || '/'}\`;
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value != null) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
  }

  let body;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    body = Buffer.concat(chunks);
  }

  try {
    const response = await app.handle(new Request(url, { method: req.method, headers, body }));
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: error?.message || String(error) }));
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(\`Agent Sam local API  http://127.0.0.1:\${port}\`);
  console.log(\`SQLite               \${process.env.AGENTSAM_DB || '.agentsam/data/agentsam.sqlite'}\`);
});

function shutdown() {
  server.close(() => {
    DB.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
`,
    },
    {
      path: 'scripts/smoke.mjs',
      content: `import { createLocalSqliteDatabase } from '@inneranimalmedia/agentsam-sdk/local/sqlite';
import { createAgent } from '../src/agent.js';

const DB = await createLocalSqliteDatabase(
  process.env.AGENTSAM_DB || '.agentsam/data/agentsam.sqlite',
);
const app = createAgent({ env: { DB } });

const health = await app.handle(new Request('http://127.0.0.1:8787/api/health'));
const healthData = await health.json();
if (!healthData.ok) throw new Error('health check failed');

const created = await app.handle(
  new Request('http://127.0.0.1:8787/api/agentsam/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ goal: 'prove local persistence' }),
  }),
);
const createdData = await created.json();
if (!createdData.ok || !createdData.session?.id) throw new Error('session create failed');

const loaded = await app.handle(
  new Request(\`http://127.0.0.1:8787/api/agentsam/session/\${createdData.session.id}\`),
);
const loadedData = await loaded.json();
if (!loadedData.ok || loadedData.session?.id !== createdData.session.id) {
  throw new Error('local SQLite persistence check failed');
}

DB.close();
console.log('Agent Sam local smoke passed');
console.log('  health   ok');
console.log('  sqlite   session persisted');
console.log('  project  ${projectName}');
`,
    },
    {
      path: 'README.md',
      content: `# ${projectName}

Agent Sam local project — **${laneLabel}** lane, \`${agent}\` agent.

## Start locally

\`\`\`bash
npm install
npm run smoke
npm run status
npm run dev
\`\`\`

Local API: **http://127.0.0.1:8787**

Local state:

- Git repository initialized by \`agentsam init\`
- \`.env\` for local configuration
- SQLite at \`.agentsam/data/agentsam.sqlite\`
- schema at \`db/schema.sql\`

## Agent Sam terminal experience

\`\`\`bash
npx agentsam                  # enter the interactive Agent Sam experience
npm run pty                  # local PTY on ws://127.0.0.1:18766
npm run db:status
npm run ollama:setup         # optional local/free model config
npm run ollama:status        # local Ollama + model readiness
\`\`\`

Ollama is optional and local-only; it is not deployed as an edge model. Remote AgentSam sessions can reach it by executing the CLI through the existing user-hosted terminal tunnel.

No Worker or cloud account is required for local development.

## Graduate intentionally

\`\`\`bash
npm run deploy
\`\`\`

Selected run target: **${runTarget}**.

| Target | Proven path |
| --- | --- |
| local | SQLite + local API on this host |
| cloudflare | Local Studio CF OAuth · \`agentsam connections\` · \`agentsam deploy\` |
| gcp | \`agentsam google-cloud\` OAuth / gcloud |
| docker | \`agentsam dockerize\` compose/build/run |

Cloud adapters and credentials are configured with those commands — not left as aspirational flags.
`,
    },
  ];
}

export function buildLocalScaffoldMeta(body, sdkVersion = pkg.version) {
  const projectName = String(body.projectName || body.project_name || 'agentsam-project')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'agentsam-project';
  const laneKey = normalizeLane(body.lane);
  const laneLabel = LANE_LABELS[laneKey] || 'Full Stack';
  const agent = AGENT_FOR_LANE[laneKey] || 'orchestrator';
  const runTarget = normalizeRunTarget(body.runTarget || body.run_target || 'local');
  const nextByTarget = {
    local: [
      'npm install',
      'npm run smoke',
      'npm run status',
      'npm run dev',
      'npx agentsam',
      'Optional: npm run pty · npm run ollama:setup',
    ],
    cloudflare: [
      'npm install',
      'npm run smoke',
      'agentsam connections setup',
      'agentsam cloudflare',
      'npm run deploy',
    ],
    gcp: [
      'npm install',
      'npm run smoke',
      'agentsam google-cloud doctor',
      'agentsam google-cloud auth',
      'agentsam compute',
    ],
    docker: [
      'npm install',
      'npx agentsam dockerize',
      'docker compose up --build',
    ],
  };

  return {
    projectName,
    laneKey,
    laneLabel,
    agent,
    runTarget,
    files: buildLocalScaffoldFiles({ projectName, laneKey, laneLabel, agent, runTarget, sdkVersion }),
    next_steps: nextByTarget[runTarget] || nextByTarget.local,
  };
}
