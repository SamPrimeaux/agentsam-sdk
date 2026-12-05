import type {
  AgentSamWidgetProvider,
  AgentSamWidgetProviderData,
} from '@inneranimalmedia/agentsam-contracts/widgets';

type JsonRecord = Record<string, unknown>;
type Fetcher = typeof fetch;

export type ProviderConnectionOption = {
  id: string;
  label: string;
  preferred: boolean;
};

export type ProviderConnectionResult = {
  status: 'ready' | 'not_connected' | 'error';
  connections: ProviderConnectionOption[];
  message?: string;
};

const record = (value: unknown): JsonRecord =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
const list = (value: unknown): JsonRecord[] =>
  Array.isArray(value) ? value.filter(item => item && typeof item === 'object' && !Array.isArray(item)) as JsonRecord[] : [];
const text = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
const number = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : undefined;

async function getJson(fetcher: Fetcher, path: string) {
  const response = await fetcher(path, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { accept: 'application/json' },
  });
  const body = record(await response.json().catch(() => null));
  return { response, body };
}

function notConnected(provider: AgentSamWidgetProvider, message: string): AgentSamWidgetProviderData {
  return { provider, status: 'not_connected', source: 'live', message, updatedAt: new Date().toISOString() };
}
function failed(provider: AgentSamWidgetProvider, message: string): AgentSamWidgetProviderData {
  return { provider, status: 'error', source: 'live', message, updatedAt: new Date().toISOString() };
}

function selectConnection(connections: JsonRecord[], configuration: Record<string, unknown> = {}) {
  const requested = text(configuration.connectionId || configuration.connection_id).trim();
  if (requested) {
    const connection = connections.find(row => text(row.id || row.connection_id) === requested) || null;
    return { connection, invalidRequested: !connection, needsChoice: false };
  }
  const preferred = connections.find(row => row.preferred === true || row.isDefault === true || row.is_default === true || row.selected === true);
  if (preferred) return { connection: preferred, invalidRequested: false, needsChoice: false };
  if (connections.length === 1) return { connection: connections[0], invalidRequested: false, needsChoice: false };
  return { connection: null, invalidRequested: false, needsChoice: connections.length > 1 };
}

function noSelectedConnection(provider: AgentSamWidgetProvider, selection: ReturnType<typeof selectConnection>): AgentSamWidgetProviderData {
  const label = provider === 'google_drive' ? 'Google Drive' : provider === 'github' ? 'GitHub' : 'Cloudflare';
  if (selection.invalidRequested) {
    return notConnected(provider, `The selected ${label} account is no longer connected. Choose another account in the widget settings.`);
  }
  if (selection.needsChoice) {
    return notConnected(provider, `Choose a ${label} account in the widget settings to show its data.`);
  }
  return notConnected(provider, `Connect ${label} in Settings to show its data here.`);
}

function connectionId(connection: JsonRecord, provider: AgentSamWidgetProvider) {
  return text(connection.id || connection.connection_id) || `${provider}:${text(connection.accountIdentifier || connection.account_identifier)}`;
}
function connectionLabel(connection: JsonRecord, provider: AgentSamWidgetProvider) {
  return text(connection.accountLabel || connection.account_label || connection.accountIdentifier || connection.account_identifier,
    provider === 'google_drive' ? 'Google Drive account' : provider === 'github' ? 'GitHub account' : 'Cloudflare account');
}

/** Account-owned connection choices. Only IDs and display labels cross into the browser. */
export async function loadProviderWidgetConnections(
  provider: AgentSamWidgetProvider,
  fetcher: Fetcher = fetch,
): Promise<ProviderConnectionResult> {
  try {
    const path = provider === 'cloudflare'
      ? '/api/connections/cloudflare/accounts'
      : `/api/work/connect/${provider}/status`;
    const { response, body } = await getJson(fetcher, path);
    if (!response.ok || body.ok !== true) {
      return { status: 'error', connections: [], message: 'Connected accounts could not be loaded. Try again.' };
    }
    const rows = provider === 'cloudflare' ? list(body.accounts) : list(body.connections);
    const connections = rows.map(row => ({
      id: provider === 'cloudflare'
        ? text(row.connection_id || row.connectionId || row.id)
        : text(row.id || row.connection_id || row.connectionId),
      label: connectionLabel(row, provider),
      preferred: row.preferred === true || row.isDefault === true || row.is_default === true,
    })).filter(item => item.id);
    return connections.length
      ? { status: 'ready', connections }
      : { status: 'not_connected', connections: [], message: `No ${provider === 'google_drive' ? 'Google Drive' : provider === 'github' ? 'GitHub' : 'Cloudflare'} accounts are connected.` };
  } catch {
    return { status: 'error', connections: [], message: 'Connected accounts could not be loaded. Try again.' };
  }
}

/**
 * Read-only, account-scoped provider projections for packaged Workbench widgets.
 * OAuth tokens remain in the Worker/provider connector and are never returned here.
 */
export async function loadProviderWidgetData(
  widgetId: string,
  configuration: Record<string, unknown> = {},
  fetcher: Fetcher = fetch,
): Promise<AgentSamWidgetProviderData> {
  try {
    if (widgetId === 'cloudflare-resources') {
      const query = new URLSearchParams({ per_page: '200', return_to: '/admin/settings/customize?view=widgets' });
      const requested = text(configuration.connectionId || configuration.connection_id).trim();
      if (requested) query.set('connection_id', requested);
      const { response, body } = await getJson(fetcher, `/api/connections/cloudflare/resources?${query.toString()}`);
      const code = text(body.error);
      if (code === 'cloudflare_account_selection_required' || text(body.status) === 'account_required') {
        return notConnected('cloudflare', 'Choose a Cloudflare account in Settings → Storage to view its resources.');
      }
      if (['not_connected', 'not_configured'].includes(text(body.status))) {
        return notConnected('cloudflare', 'Connect or re-authorize Cloudflare in Settings → Storage to view account resources.');
      }
      if (!response.ok || body.ok !== true || ['error', 'needs_scope'].includes(text(body.status))) {
        return failed('cloudflare', 'Cloudflare resource discovery failed. Check the connection and permissions in Settings → Storage.');
      }
      const r2 = record(body.r2);
      const images = record(body.images);
      const stream = record(body.stream);
      const buckets = list(r2.buckets).map(bucket => ({
        name: text(bucket.name),
        location: text(bucket.location || bucket.jurisdiction),
      })).filter(bucket => bucket.name);
      const partial = text(body.status) === 'partial';
      return {
        provider: 'cloudflare', status: 'ready', source: 'live',
        accountLabel: 'Authorized Cloudflare account',
        updatedAt: text(body.checked_at, new Date().toISOString()),
        message: partial ? 'Some resource families need additional Cloudflare permissions.' : undefined,
        data: {
          r2: { status: text(r2.status), count: number(r2.count) ?? buckets.length, buckets },
          images: { status: text(images.status), count: number(images.count) },
          stream: { status: text(stream.status), count: number(stream.count) },
        },
      };
    }

    if (widgetId === 'github-activity') {
      const statusResult = await getJson(fetcher, '/api/work/connect/github/status');
      if (!statusResult.response.ok || statusResult.body.ok !== true) {
        return failed('github', 'GitHub connection status could not be verified.');
      }
      const connections = list(statusResult.body.connections);
      const selection = selectConnection(connections, configuration);
      if (!selection.connection) return noSelectedConnection('github', selection);
      const id = connectionId(selection.connection, 'github');
      if (!id.startsWith('github:')) return failed('github', 'The GitHub connection did not return a valid account reference.');
      const query = new URLSearchParams({ connection_id: id });
      const repoResult = await getJson(fetcher, `/api/work/github/repos?${query.toString()}`);
      if (!repoResult.response.ok || repoResult.body.ok === false) {
        if ([401, 403].includes(repoResult.response.status) || text(repoResult.body.error).includes('oauth_required')) {
          return notConnected('github', 'GitHub authorization needs to be reconnected or reviewed in Settings → Git & PRs.');
        }
        return failed('github', 'GitHub repository access failed. Check the connection in Settings → Git & PRs.');
      }
      const repositories = list(repoResult.body.repositories).map(repo => ({
        id: text(repo.id || repo.fullName),
        fullName: text(repo.fullName),
        description: text(repo.description),
        private: repo.private === true,
        defaultBranch: text(repo.defaultBranch),
        updatedAt: text(repo.updatedAt),
        htmlUrl: text(repo.htmlUrl),
      })).filter(repo => repo.fullName);
      return {
        provider: 'github', status: 'ready', source: 'live',
        accountLabel: connectionLabel(selection.connection, 'github'),
        updatedAt: new Date().toISOString(),
        data: { repositories, totalCount: number(repoResult.body.totalCount) ?? repositories.length, hasMore: repoResult.body.hasMore === true },
      };
    }

    if (widgetId === 'google-drive-recent') {
      const statusResult = await getJson(fetcher, '/api/work/connect/google_drive/status');
      if (!statusResult.response.ok || statusResult.body.ok !== true) {
        return failed('google_drive', 'Google Drive connection status could not be verified.');
      }
      const connections = list(statusResult.body.connections);
      const selection = selectConnection(connections, configuration);
      if (!selection.connection) return noSelectedConnection('google_drive', selection);
      const id = connectionId(selection.connection, 'google_drive');
      if (!id.startsWith('google_drive:')) return failed('google_drive', 'The Google Drive connection did not return a valid account reference.');
      const query = new URLSearchParams({ source: 'drive', connection_id: id, page: '1', page_size: '6', kind: 'all' });
      const filesResult = await getJson(fetcher, `/api/admin/media?${query.toString()}`);
      if (!filesResult.response.ok || filesResult.body.ok === false) {
        const code = text(filesResult.body.error);
        if ([401, 403].includes(filesResult.response.status) || code.includes('reconnect') || code.includes('scope_missing')) {
          return notConnected('google_drive', 'Google Drive authorization needs to be reconnected or its read-only scope reviewed in Settings → Storage.');
        }
        return failed('google_drive', 'Google Drive could not list recent files. Check the connection in Settings → Storage.');
      }
      const files = list(filesResult.body.items || filesResult.body.assets).map(file => {
        const meta = record(file.meta);
        return {
          id: text(file.id),
          name: text(file.filename || file.original_filename || file.name, 'Untitled file'),
          mimeType: text(file.content_type || file.mime_type || file.mimeType, 'Drive file'),
          updatedAt: text(file.updated_at || file.modified_at || file.modifiedTime),
          webViewUrl: text(meta.web_view_url || file.webViewLink),
          size: number(file.size) ?? 0,
        };
      });
      const account = record(filesResult.body.account);
      return {
        provider: 'google_drive', status: 'ready', source: 'live',
        accountLabel: text(account.label, connectionLabel(selection.connection, 'google_drive')),
        updatedAt: new Date().toISOString(),
        data: { files },
      };
    }

    return { provider: 'cloudflare', status: 'unsupported', source: 'live', message: `No provider data adapter is registered for ${widgetId}.` };
  } catch {
    const provider: AgentSamWidgetProvider = widgetId === 'github-activity' ? 'github' : widgetId === 'google-drive-recent' ? 'google_drive' : 'cloudflare';
    return failed(provider, 'The provider data request could not be completed. No credentials were exposed.');
  }
}
