function clean(value) {
  return value == null ? '' : String(value).trim();
}

function json(body, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

function errorBody(error, fallback = 'acp_request_failed') {
  return {
    error: {
      code: clean(error?.code) || fallback,
      message: clean(error?.message) || fallback,
    },
  };
}

function statusForError(error) {
  const explicit = Number(error?.status || error?.statusCode);
  if (Number.isInteger(explicit) && explicit >= 400 && explicit <= 599) return explicit;
  const code = clean(error?.code);
  if (code.endsWith('_not_found') || code === 'run_not_found') return 404;
  if (code.includes('required') || code.includes('invalid') || code.startsWith('unknown_')) return 400;
  if (code.includes('terminal') || code.includes('already_')) return 409;
  if (code === 'unauthorized') return 401;
  if (code === 'forbidden') return 403;
  return 500;
}

async function readJson(request) {
  const text = await request.text();
  if (!text) return {};
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      const error = new TypeError('request_body_must_be_object');
      error.code = 'input_invalid';
      throw error;
    }
    return body;
  } catch (error) {
    if (error?.code === 'input_invalid') throw error;
    const wrapped = new TypeError('invalid_json_body');
    wrapped.code = 'input_invalid';
    throw wrapped;
  }
}

function segments(pathname) {
  return pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
}

function requireMethod(request, allowed) {
  if (allowed.includes(request.method)) return;
  const error = new Error('method_not_allowed');
  error.code = 'method_not_allowed';
  error.status = 405;
  error.allowed = allowed;
  throw error;
}

function ensureControl(control) {
  if (!control || typeof control !== 'object') throw new TypeError('control adapter is required');
  for (const method of ['start', 'getRun', 'events', 'tree', 'spawn', 'cancel', 'receipt']) {
    if (typeof control[method] !== 'function') throw new TypeError(`control.${method}() is required`);
  }
  return control;
}

/**
 * Provider-neutral AgentSam Agent Control Plane HTTP contract.
 *
 * The request router contains no Cloudflare/GCP/Docker/VM assumptions. A host
 * supplies a control adapter backed by its chosen persistence/queue/runtime
 * implementation and may supply authorization separately.
 */
export function createAgentControlHttpHandler({
  control,
  authorize = null,
  service = 'agentsam-control-plane',
} = {}) {
  const adapter = ensureControl(control);

  return async function handleAgentControlRequest(request, context = {}) {
    try {
      if (!(request instanceof Request)) throw new TypeError('Request is required');

      if (typeof authorize === 'function') {
        const auth = await authorize(request, context);
        if (auth === false || auth?.ok === false) {
          const error = new Error(auth?.message || 'unauthorized');
          error.code = auth?.code || 'unauthorized';
          error.status = auth?.status || 401;
          throw error;
        }
      }

      const url = new URL(request.url);
      const parts = segments(url.pathname);

      if (url.pathname === '/health' || url.pathname === '/v1/health') {
        requireMethod(request, ['GET']);
        return json({
          ok: true,
          service,
          protocol: 'agentsam.control.v1',
        });
      }

      if (parts[0] === 'v1' && parts[1] === 'approvals') {
        if (parts.length === 2) {
          if (request.method === 'POST') {
            if (typeof adapter.requestApproval !== 'function') return json(errorBody(Object.assign(new Error('approval_requests_not_supported'), { code: 'approval_requests_not_supported' })), 501);
            return json(await adapter.requestApproval(await readJson(request)), 202);
          }
          requireMethod(request, ['GET']);
          if (typeof adapter.listApprovals !== 'function') return json(errorBody(Object.assign(new Error('approval_listing_not_supported'), { code: 'approval_listing_not_supported' })), 501);
          return json(await adapter.listApprovals({
            run_id: url.searchParams.get('run_id') || null,
            status: url.searchParams.get('status') || 'pending',
            limit: Number(url.searchParams.get('limit') || 100),
          }));
        }
        const approvalId = clean(parts[2]);
        if (!approvalId) throw Object.assign(new Error('approval_id_required'), { code: 'approval_id_required' });
        if (parts.length === 3) {
          requireMethod(request, ['GET']);
          if (typeof adapter.getApproval !== 'function') return json(errorBody(Object.assign(new Error('approval_lookup_not_supported'), { code: 'approval_lookup_not_supported' })), 501);
          const approval = await adapter.getApproval(approvalId);
          if (!approval) throw Object.assign(new Error('approval_not_found:' + approvalId), { code: 'approval_not_found' });
          return json(approval);
        }
        if (parts.length === 4 && parts[3] === 'decision') {
          requireMethod(request, ['POST']);
          if (typeof adapter.decideApproval !== 'function') return json(errorBody(Object.assign(new Error('approval_decisions_not_supported'), { code: 'approval_decisions_not_supported' })), 501);
          const result = await adapter.decideApproval(approvalId, await readJson(request));
          if (!result) throw Object.assign(new Error('approval_not_found:' + approvalId), { code: 'approval_not_found' });
          return json(result, 202);
        }
        return json(errorBody(Object.assign(new Error('route_not_found'), { code: 'route_not_found' })), 404);
      }

      if (parts[0] !== 'v1' || parts[1] !== 'runs') {
        return json(errorBody(Object.assign(new Error('route_not_found'), { code: 'route_not_found' })), 404);
      }

      // GET /v1/runs lists a bounded, explicitly scoped account history.
      // POST retains the existing run creation contract.
      if (parts.length === 2) {
        requireMethod(request, ['GET', 'POST']);
        if (request.method === 'POST') return json(await adapter.start(await readJson(request)), 202);
        if (typeof adapter.listRuns !== 'function') return json(errorBody(Object.assign(new Error('run_listing_not_supported'), { code: 'run_listing_not_supported' })), 501);
        const q = url.searchParams;
        if (q.get('view') === 'recent' && typeof adapter.recentRuns === 'function') {
          return json(await adapter.recentRuns({ limit: q.has('limit') ? Number(q.get('limit')) : 20 }));
        }
        return json(await adapter.listRuns({
          sourceClient: q.get('sourceClient'), surface: q.get('surface'), idPrefix: q.get('idPrefix'),
          contextId: q.get('contextId'), status: q.get('status'),
          statusTimestampAfter: q.has('statusTimestampAfter') ? Number(q.get('statusTimestampAfter')) : null,
          limit: q.has('limit') ? Number(q.get('limit')) : 50, cursor: q.get('cursor'),
        }));
      }

      const runId = clean(parts[2]);
      if (!runId) {
        const error = new Error('run_id_required');
        error.code = 'run_id_required';
        throw error;
      }

      // GET /v1/runs/:id
      if (parts.length === 3) {
        requireMethod(request, ['GET']);
        const run = await adapter.getRun(runId);
        if (!run) {
          const error = new Error(`run_not_found:${runId}`);
          error.code = 'run_not_found';
          throw error;
        }
        return json(run);
      }

      const action = parts[3];
      if (parts.length !== 4) {
        return json(errorBody(Object.assign(new Error('route_not_found'), { code: 'route_not_found' })), 404);
      }

      if (action === 'events') {
        requireMethod(request, ['GET']);
        const after = Number(url.searchParams.get('after') ?? -1);
        const limit = Number(url.searchParams.get('limit') ?? 200);
        return json(await adapter.events(runId, {
          after: Number.isFinite(after) ? after : -1,
          limit: Number.isFinite(limit) ? limit : 200,
        }));
      }

      if (action === 'tree') {
        requireMethod(request, ['GET']);
        const tree = await adapter.tree(runId);
        if (!tree) {
          const error = new Error(`run_not_found:${runId}`);
          error.code = 'run_not_found';
          throw error;
        }
        return json(tree);
      }

      if (action === 'spawn') {
        requireMethod(request, ['POST']);
        return json(await adapter.spawn(runId, await readJson(request)), 202);
      }

      if (action === 'complete') {
        requireMethod(request, ['POST']);
        if (typeof adapter.complete !== 'function') return json(errorBody(Object.assign(new Error('run_complete_not_supported'), { code: 'run_complete_not_supported' })), 501);
        const run = await adapter.complete(runId, await readJson(request));
        if (!run) throw Object.assign(new Error(`run_not_found:${runId}`), { code: 'run_not_found' });
        return json(run);
      }

      if (action === 'cancel') {
        requireMethod(request, ['POST']);
        const run = await adapter.cancel(runId);
        if (!run) {
          const error = new Error(`run_not_found:${runId}`);
          error.code = 'run_not_found';
          throw error;
        }
        return json(run, 202);
      }

      if (action === 'timeout') {
        requireMethod(request, ['POST']);
        if (typeof adapter.timeout !== 'function') {
          return json(errorBody(Object.assign(new Error('timeout_not_supported'), { code: 'timeout_not_supported' })), 501);
        }
        const run = await adapter.timeout(runId, await readJson(request));
        if (!run) {
          const error = new Error(`run_not_found:${runId}`);
          error.code = 'run_not_found';
          throw error;
        }
        return json(run, 202);
      }

      if (action === 'receipt') {
        requireMethod(request, ['GET']);
        const receipt = await adapter.receipt(runId);
        if (!receipt) {
          const error = new Error(`run_not_found:${runId}`);
          error.code = 'run_not_found';
          throw error;
        }
        return json(receipt);
      }

      return json(errorBody(Object.assign(new Error('route_not_found'), { code: 'route_not_found' })), 404);
    } catch (error) {
      const status = statusForError(error);
      const headers = status === 405 && Array.isArray(error?.allowed)
        ? { allow: error.allowed.join(', ') }
        : {};
      return json(errorBody(error), status, headers);
    }
  };
}
