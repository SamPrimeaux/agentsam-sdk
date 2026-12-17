import path from 'node:path';
import { tryResolveGitContext } from '../../packages/agentsam-repository/src/git-context.js';
import { inspectLocalSqlite } from '../local/sqlite.js';
import {
  getCreatedWithVersion,
  getDefaultProfile,
  getDeployTarget,
  getLocalDatabasePath,
  getProjectName,
  getProjectPreset,
  getRepositoryId,
  tryReadProjectConfig,
} from './project-config.js';
import { findCliProjectRoot } from './cli-preferences.js';
import { probeAgentsamd } from '../commands/runtime.js';

export function findAgentSamProjectRoot(startDir = process.cwd()) {
  return findCliProjectRoot(startDir);
}

async function probe(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return { online: response.ok, status: response.status, url };
  } catch {
    return { online: false, status: null, url };
  }
}

function resolveLiveHealthUrl(config) {
  const fromDeploy = config?.deployment?.cloudflare?.health_url;
  if (fromDeploy != null && String(fromDeploy).trim()) return String(fromDeploy).trim();
  return null;
}

export async function collectLocalStatus(cwd = process.cwd(), { offline = false } = {}) {
  const root = findAgentSamProjectRoot(cwd);
  const config = tryReadProjectConfig(root);
  const git = tryResolveGitContext({ cwd: root });

  let db = { ok: false, exists: false, tables: [] };
  if (config) {
    db = await inspectLocalSqlite(path.join(root, getLocalDatabasePath(config)));
  }

  const devPort = config?.dev_port ?? 8787;
  const configuredPtyPort = Number(config?.pty_port);
  const ptyPort = configuredPtyPort > 1024 && ![3099, 18766].includes(configuredPtyPort) ? configuredPtyPort : 18765;
  const liveUrl = resolveLiveHealthUrl(config);
  const probes = [
    probe(`http://127.0.0.1:${devPort}/api/health`),
    probeAgentsamd({ env: { ...process.env, AGENTSAMD_LISTEN: '127.0.0.1:' + ptyPort } }),
  ];
  if (liveUrl && !offline) probes.push(probe(liveUrl));
  const results = await Promise.all(probes);
  const api = results[0];
  const pty = {
    online: Boolean(results[1]?.ok),
    status: results[1]?.status ?? null,
    url: results[1]?.url ?? ('http://127.0.0.1:' + ptyPort + '/health'),
  };
  const live = liveUrl ? results[2] : null;

  return {
    schemaVersion: 'agentsam-local-status-v1',
    configured: Boolean(config),
    root,
    project: getProjectName(config, path.basename(root)),
    repositoryId: getRepositoryId(config),
    lane: getProjectPreset(config),
    agent: getDefaultProfile(config),
    deployTarget: getDeployTarget(config),
    scaffoldVersion: getCreatedWithVersion(config),
    git: git
      ? {
          repo: git.repoFullName || null,
          branch: git.branch || null,
          revision: git.revisionSha || null,
          dirty: Boolean(git.dirty),
        }
      : null,
    db: {
      exists: db.exists === true,
      ready: Boolean(
        db.exists &&
          db.tables?.includes('agentsam_schema_migrations') &&
          db.tables?.includes('agentsam_project_sessions'),
      ),
      path: db.dbPath || path.join(root, '.agentsam/data/agentsam.sqlite'),
      tables: db.tables || [],
      sizeBytes: db.sizeBytes || 0,
    },
    api,
    pty,
    live: liveUrl
      ? live || { online: false, status: null, url: liveUrl }
      : { online: false, status: null, url: null },
  };
}
