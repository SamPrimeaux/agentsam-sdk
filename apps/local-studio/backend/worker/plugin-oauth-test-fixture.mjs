import { DatabaseSync } from 'node:sqlite';

class D1Statement {
  constructor(sqlite, sql, log) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.log = log;
    this.args = [];
  }
  bind(...args) {
    this.args = args;
    return this;
  }
  first() {
    this.log.push({ sql: this.sql, args: this.args });
    return this.sqlite.prepare(this.sql).get(...this.args) || null;
  }
  all() {
    this.log.push({ sql: this.sql, args: this.args });
    return { results: this.sqlite.prepare(this.sql).all(...this.args) };
  }
  run() {
    this.log.push({ sql: this.sql, args: this.args });
    const result = this.sqlite.prepare(this.sql).run(...this.args);
    return { meta: { changes: Number(result.changes || 0), last_row_id: Number(result.lastInsertRowid || 0) } };
  }
}

const providerDefinitions = [
  {
    id: 'plg_1111111111111111', pluginKey: 'google-drive', provider: 'google_drive',
    connectUrl: '/api/oauth/google/start',
    defaults: ['openid','email','profile','https://www.googleapis.com/auth/drive.file'],
    available: ['https://www.googleapis.com/auth/drive.file','https://www.googleapis.com/auth/drive','https://www.googleapis.com/auth/drive.readonly','https://www.googleapis.com/auth/drive.metadata.readonly'],
    required: ['https://www.googleapis.com/auth/drive.file'],
  },
  {
    id: 'plg_2222222222222222', pluginKey: 'google-calendar', provider: 'google_calendar',
    connectUrl: '/api/oauth/google/start',
    defaults: ['openid','email','profile','https://www.googleapis.com/auth/calendar.events'],
    available: ['https://www.googleapis.com/auth/calendar.events'],
    required: ['https://www.googleapis.com/auth/calendar.events'],
  },
  {
    id: 'plg_3333333333333333', pluginKey: 'google-cloud', provider: 'google_cloud',
    connectUrl: '/api/oauth/google/start',
    defaults: ['openid','email','profile','https://www.googleapis.com/auth/cloud-platform.read-only'],
    available: ['https://www.googleapis.com/auth/cloud-platform.read-only','https://www.googleapis.com/auth/cloud-platform'],
    required: ['https://www.googleapis.com/auth/cloud-platform.read-only'],
  },
  {
    id: 'plg_4444444444444444', pluginKey: 'github', provider: 'github',
    connectUrl: '/api/oauth/github/start',
    defaults: ['offline_access'], available: ['offline_access'], required: [],
  },
  {
    id: 'plg_5555555555555555', pluginKey: 'google-gmail', provider: 'google_gmail',
    connectUrl: '/api/oauth/google/start',
    defaults: ['openid','email','profile'], available: ['openid','email','profile'], required: ['openid','email'],
  },
];

export function createPluginOAuthTestFixture(options = {}) {
  const sqlite = new DatabaseSync(':memory:');
  const log = [];
  sqlite.exec(`
    CREATE TABLE agentsam_plugins(
      id TEXT PRIMARY KEY,plugin_key TEXT UNIQUE,provider_key TEXT,plugin_kind TEXT,
      auth_type TEXT,oauth_connect_url TEXT,config_json TEXT NOT NULL DEFAULT '{}',
      display_name TEXT,composer_visible INTEGER NOT NULL DEFAULT 1,
      settings_visible INTEGER NOT NULL DEFAULT 1,sort_priority INTEGER NOT NULL DEFAULT 0,
      metadata_json TEXT NOT NULL DEFAULT '{}',capabilities_json TEXT NOT NULL DEFAULT '[]',updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE agentsam_plugin_installations(
      id TEXT PRIMARY KEY DEFAULT ('pinst_' || lower(hex(randomblob(8)))),
      account_id TEXT NOT NULL,plugin_id TEXT NOT NULL,instance_key TEXT NOT NULL DEFAULT 'default',
      enabled INTEGER NOT NULL DEFAULT 1,setup_status TEXT NOT NULL DEFAULT 'unconfigured',
      secret_ref TEXT,resource_scope_json TEXT NOT NULL DEFAULT '{}',config_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      health_status TEXT NOT NULL DEFAULT 'unknown',last_health_at INTEGER,last_healthy_at INTEGER,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,last_error_code TEXT,last_error_message TEXT,
      composer_visible INTEGER NOT NULL DEFAULT 1,settings_visible INTEGER NOT NULL DEFAULT 1,
      UNIQUE(account_id,plugin_id,instance_key)
    );
    CREATE TABLE agentsam_plugin_oauth_grants(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,plugin_id TEXT NOT NULL,installation_id TEXT NOT NULL UNIQUE,
      grant_kind TEXT NOT NULL,provider_key TEXT NOT NULL,provider_account_id TEXT,client_id TEXT,
      resource_url TEXT,issuer_url TEXT,credentials_ciphertext TEXT,credential_format TEXT NOT NULL,
      scopes_json TEXT NOT NULL,expires_at INTEGER,connected_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
      revoked_at INTEGER,last_refresh_at INTEGER,last_refresh_error_code TEXT,
      refresh_failure_count INTEGER NOT NULL DEFAULT 0,metadata_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE agentsam_plugin_oauth_states(
      state_hash TEXT PRIMARY KEY,account_id TEXT NOT NULL,plugin_id TEXT NOT NULL,client_id TEXT NOT NULL,
      verifier_ciphertext TEXT NOT NULL,scopes_json TEXT NOT NULL,resource_url TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,source_client TEXT NOT NULL DEFAULT 'web',expires_at INTEGER NOT NULL,
      consumed_at INTEGER,created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      flow_kind TEXT NOT NULL DEFAULT 'remote_plugin',provider_key TEXT,installation_id TEXT,
      state_format TEXT NOT NULL DEFAULT 'legacy_plugin_v1',metadata_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE agentsam_plugin_health_checks(
      id TEXT PRIMARY KEY DEFAULT ('plgh_' || lower(hex(randomblob(8)))),
      plugin_id TEXT NOT NULL,plugin_key TEXT NOT NULL,account_id TEXT NOT NULL,
      environment TEXT NOT NULL,check_kind TEXT NOT NULL,check_source TEXT NOT NULL,
      status TEXT NOT NULL,started_at INTEGER NOT NULL,completed_at INTEGER NOT NULL,
      latency_ms INTEGER,http_status INTEGER,provider_request_id TEXT,error_code TEXT,
      error_message TEXT,details_json TEXT NOT NULL DEFAULT '{}',created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
  `);
  const DB = {
    prepare(sql) {
      return new D1Statement(sqlite, sql, log);
    },
    batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const env = {
    DB,
    VAULT_MASTER_KEY: 'agentsam-plugin-oauth-test-vault-key',
    GOOGLE_CLIENT_ID: 'google-client',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    GITHUB_CLIENT_ID: 'github-client',
    GITHUB_CLIENT_SECRET: 'github-secret',
    CLOUDFLARE_OAUTH_CLIENT_ID: 'cloudflare-client',
  };
  const providers = options.providers || providerDefinitions;
  for (const provider of providers) {
    sqlite.prepare(`
      INSERT INTO agentsam_plugins(
        id,plugin_key,provider_key,plugin_kind,auth_type,oauth_connect_url,
        config_json,display_name,composer_visible,settings_visible,sort_priority
      ) VALUES(?,?,?,'oauth','oauth',?,?,?,1,1,?)
    `).run(
      provider.id,provider.pluginKey,provider.provider,provider.connectUrl,
      JSON.stringify({...(provider.provider==='cloudflare' && provider.pluginKey==='cloudflare' ? {
        oauth_client_id:env.CLOUDFLARE_OAUTH_CLIENT_ID, oauth_authority:'cloudflare', token_auth_method:'none_pkce',
        callback_url:'https://agentsam.example/api/connections/cloudflare/callback',
      } : {}),oauth_permissions:{
        default_scopes:provider.defaults,
        available_scopes:provider.available,
        required_scopes:provider.required,
      }}),
      provider.pluginKey,provider.sortPriority || 0,
    );
  }
  return { sqlite, DB, env, log };
}
