/** OpenAI-managed agent/session and container transport. Credentials are
 * supplied by the existing host/provider credential resolver, never by an
 * operation payload. No retries of resource-creating requests. */
const BASE = 'https://api.openai.com/v1';
const pathId = value => {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError('provider_resource_id_required');
  return encodeURIComponent(value);
};
const query = (params = {}) => {
  const result = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) result.set(key, String(value));
  }
  return result.size ? '?' + result.toString() : '';
};
export function createOpenAIAgentsAdapter({ apiKey, fetchImpl = globalThis.fetch } = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new TypeError('openai_credential_required');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch_required');
  async function request(path, { method = 'GET', body, signal, raw = false } = {}) {
    const headers = { Authorization: 'Bearer ' + apiKey };
    if (path.startsWith('/agents')) headers['OpenAI-Beta'] = 'agents=v1';
    let payload;
    if (body !== undefined) {
      if (typeof FormData !== 'undefined' && body instanceof FormData) payload = body;
      else { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    }
    const response = await fetchImpl(BASE + path, { method, headers, body: payload, signal });
    if (!response.ok) {
      const error = new Error('OpenAI provider request failed (' + response.status + ')');
      error.code = 'openai_http_' + response.status;
      error.status = response.status;
      error.requestId = response.headers?.get('x-request-id') || null;
      throw error;
    }
    if (raw) return response;
    if (response.status === 204) return null;
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }
  // This adapter is deliberately separate from the OpenAI Responses adapter.
  // Managed agent sessions are not Responses API calls (nor ACP run rows).
  const agents = '/agents', sessions = agents + '/sessions', containers = '/containers';
  const resource = (root, id) => root + '/' + pathId(id);
  const post = (root, body, options = {}) => request(root, { ...options, method: 'POST', body });
  const del = (root, options = {}) => request(root, { ...options, method: 'DELETE' });
  const get = (root, options = {}) => request(root, options);
  return {
    provider: 'openai',
    createAgent: (body, options) => post(agents, body, options),
    listAgents: (params, options) => get(agents + query(params), options),
    getAgent: (id, options) => get(resource(agents, id), options),
    updateAgent: (id, body, options) => post(resource(agents, id), body, options),
    deleteAgent: (id, options) => del(resource(agents, id), options),
    createSession: (body, options) => {
      if (body?.stream === true) throw new TypeError('use_stream_session_for_streaming_requests');
      return post(sessions, body, options);
    },
    streamSession: (body, options) => post(sessions, { ...body, stream: true }, { ...options, raw: true }),
    listSessions: (params, options) => get(sessions + query(params), options),
    getSession: (id, options) => get(resource(sessions, id), options),
    deleteSession: (id, options) => del(resource(sessions, id), options),
    sendSessionEvents: (id, events, options) => post(resource(sessions, id) + '/events', { events }, options),
    streamSessionEvents: (id, options) => get(resource(sessions, id) + '/events', { ...options, raw: true }),
    listSessionItems: (id, params, options) => get(resource(sessions, id) + '/items' + query(params), options),
    listSessionArtifacts: (id, params, options) => get(resource(sessions, id) + '/artifacts' + query(params), options),
    getSessionArtifactContent: (id, artifactId, options) => get(resource(sessions, id) + '/artifacts/' + pathId(artifactId) + '/content', { ...options, raw: true }),
    createContainer: (body, options) => post(containers, body, options),
    listContainers: (params, options) => get(containers + query(params), options),
    getContainer: (id, options) => get(resource(containers, id), options),
    deleteContainer: (id, options) => del(resource(containers, id), options),
    listContainerFiles: (id, params, options) => get(resource(containers, id) + '/files' + query(params), options),
    createContainerFile: (id, body, options) => post(resource(containers, id) + '/files', body, options),
    getContainerFileContent: (id, fileId, options) => get(resource(containers, id) + '/files/' + pathId(fileId) + '/content', { ...options, raw: true }),
  };
}
