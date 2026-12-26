import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Package-owned portable SQL SSOT (resolves inside installed npm package). */
export const PORTABLE_IDENTITY_MIGRATIONS_DIR = path.resolve(HERE, 'sqlite');

/** @deprecated Prefer PORTABLE_IDENTITY_MIGRATIONS_DIR */
export const SQLITE_MIGRATIONS_DIR = PORTABLE_IDENTITY_MIGRATIONS_DIR;

export const IDENTITY_SCHEMA_PACK_MANIFEST_PATH = path.resolve(
  HERE,
  '../schema/agentsam.identity/manifest.json',
);

/**
 * Resolve the agentsam.identity pack-family manifest from the installed package.
 * @returns {{ manifest: object, manifestPath: string, sqlDir: string }}
 */
export function resolveIdentitySchemaPack() {
  const manifestPath = IDENTITY_SCHEMA_PACK_MANIFEST_PATH;
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  return {
    manifest,
    manifestPath,
    sqlDir: PORTABLE_IDENTITY_MIGRATIONS_DIR,
  };
}

function listPortableMigrationFiles(opts = {}) {
  if (opts.includeOAuthServer && opts.includeAccountMirror === false) {
    throw new Error('identity_oauth_server_requires_account_mirror');
  }
  const files = [
    '001_identity_core.sql',
    '002_identity_oauth_client.sql',
    '005_identity_company_native.sql',
    '006_identity_account_security.sql',
    '007_identity_session_revoke_reason.sql',
  ];
  if (opts.includeAccountMirror !== false || opts.includeOAuthServer) files.push('008_identity_accounts.sql');
  files.push('009_identity_scope.sql');
  if (opts.includeOAuthServer) {
    files.push('003_identity_oauth_server.sql');
    files.push('004_identity_oauth_consent_catalog.sql');
    files.push('010_identity_oauth_authorization_binding.sql');
    files.push('011_identity_oauth_token_families.sql');
  }
  files.push('012_identity_auth_observability.sql');
  if (opts.includeOAuthServer) files.push('013_identity_cimd_client_auth.sql');
  return files;
}

function isIgnorableMigrationError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('duplicate column')
    || msg.includes('already exists')
    || msg.includes('duplicate column name')
  );
}

/** D1 bindings are asynchronous and their exec() takes one statement per line, not SQL scripts. */
function isD1Like(db) {
  return typeof db.batch === 'function' && typeof db.prepare === 'function';
}

function splitStatements(sql) {
  // Remove full-line SQL comments before splitting. A semicolon inside a comment
  // must not become a phantom statement (notably the scope migration's prose).
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*--[^\n]*$/gm, '')
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean);
}

async function runStatements(db, sql) {
  for (const statement of splitStatements(sql)) {
    try {
      if (typeof db.prepare === 'function') await db.prepare(statement).run();
      else await db.exec(statement);
    } catch (err) {
      if (isIgnorableMigrationError(err)) continue;
      throw err;
    }
  }
}

async function runSql(db, sql) {
  // D1 (and any async binding): always one awaited prepared statement at a time, in order.
  if (isD1Like(db) || typeof db.exec !== 'function') return runStatements(db, sql);
  try {
    await db.exec(sql);
    return;
  } catch (err) {
    // A script may stop mid-file on a duplicate ALTER; finish it statement by statement.
    if (!isIgnorableMigrationError(err) && !/alter table/i.test(sql)) throw err;
  }
  await runStatements(db, sql);
}

/**
 * Apply portable agentsam.identity SQL pack to a SQLite or D1-shaped target.
 * Same SQL sources for both; executor differs by driver API.
 *
 * @param {{ prepare?: Function, exec?: Function }} target
 * @param {{ includeOAuthServer?: boolean, includeAccountMirror?: boolean }} [opts]
 */
export async function applyPortableIdentityMigrations(target, opts = {}) {
  if (!target || (typeof target.exec !== 'function' && typeof target.prepare !== 'function')) {
    throw new Error('applyPortableIdentityMigrations_requires_db_target');
  }
  const files = listPortableMigrationFiles(opts);
  for (const file of files) {
    const sqlPath = path.join(PORTABLE_IDENTITY_MIGRATIONS_DIR, file);
    const sql = fs.readFileSync(sqlPath, 'utf8');
    await runSql(target, sql);
  }
}

/**
 * Stable compatibility alias — same portable pack, same sources.
 * @param {{ prepare?: Function, exec?: Function }} db
 * @param {{ includeOAuthServer?: boolean, includeAccountMirror?: boolean }} [opts]
 */
export async function applySqliteIdentityMigrations(db, opts = {}) {
  return applyPortableIdentityMigrations(db, opts);
}
