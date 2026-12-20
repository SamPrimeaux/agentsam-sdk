import { randomUUID } from 'node:crypto';
import { appendAgentRunEvent, createLocalQueueControl } from './dependencies.js';

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/**
 * Create a portable root AgentSam run and schedule it as an agent.run job.
 *
 * This is a control-plane operation only. It does not call a model. A runtime
 * consumer later claims the queued job and performs execution.
 */
/** @returns {Promise<import('@inneranimalmedia/agentsam-contracts').AgentRunStartV1>} */
export async function createRootRun(database, {
  runId = null,
  accountId = null,
  conversationId = null,
  objective = '',
  role = 'lead',
  mode = 'agent',
  modelKey = null,
  selectedBy = null,
  routingArmId = null,
  reasoningEffort = null,
  serviceTier = null,
  runtimeRequirements = {},
  metadata = {},
  priority = 'normal',
  sourceClient = 'agentsam-acp',
  surface = 'control-plane',
  queueControl = null,
  clientDriven = false,
} = {}) {
  if (!database || typeof database.prepare !== 'function') {
    throw new TypeError('database with prepare() is required');
  }

  const id = clean(runId) || `arun_${randomUUID()}`;
  const account = clean(accountId) || 'local';
  const now = Math.floor(Date.now() / 1000);
  const resolvedMode = clean(mode) || 'agent';
  const resolvedRole = clean(role) || 'lead';
  const resolvedObjective = clean(objective);
  const requirements = object(runtimeRequirements);
  const meta = object(metadata);

  await database.prepare(`
    INSERT INTO agentsam_agent_run (
      id, account_id, conversation_id, source_client, surface, mode, model_key,
      reasoning_effort, requested_service_tier, selected_by, routing_arm_id, status,
      created_at_unix, updated_at_unix
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    id,
    account,
    clean(conversationId) || null,
    clean(sourceClient) || 'agentsam-acp',
    clean(surface) || 'control-plane',
    resolvedMode,
    clean(modelKey) || null,
    clean(reasoningEffort) || null,
    clean(serviceTier) || null,
    clean(selectedBy) === 'automatic' ? 'thompson' : (['manual', 'fallback', 'thompson'].includes(clean(selectedBy)) ? clean(selectedBy) : null),
    clean(routingArmId) || null,
    clientDriven ? 'running' : 'queued',
    now,
    now,
  ).run();

  await appendAgentRunEvent(database, {
    runId: id,
    eventType: 'run.created',
    phase: 'boot',
    label: 'Agent run created',
    evidence: {
      objective: resolvedObjective || null,
      role: resolvedRole,
      runtime_requirements: requirements,
      ...(clientDriven ? { client_driven: true } : {}),
    },
    dedupeKey: `root:${id}:created`,
    createdAt: now,
  });

  // A client-driven run is a session the caller executes itself (an interactive
  // CLI). It is the spend/lineage root for everything under it, but it is never
  // queued: no runtime consumer may claim and re-execute it.
  if (clientDriven) {
    await database.prepare('UPDATE agentsam_agent_run SET started_at_unix=? WHERE id=?').bind(now, id).run();
    await appendAgentRunEvent(database, {
      runId: id,
      eventType: 'run.started',
      phase: 'execute',
      label: 'Client-driven session started',
      evidence: { role: resolvedRole, client_driven: true },
      dedupeKey: `root:${id}:started`,
      createdAt: now,
    });
    return { schema: 'agentsam.run-start.v1', run_id: id, status: 'running', client_driven: true, queue: null, queue_job: null, published: false };
  }

  await appendAgentRunEvent(database, {
    runId: id,
    eventType: 'run.queued',
    phase: 'boot',
    label: 'Agent run queued',
    evidence: { role: resolvedRole },
    dedupeKey: `root:${id}:queued`,
    createdAt: now,
  });

  const queue = queueControl || createLocalQueueControl(database);
  const queued = await queue.enqueue(
    {
      kind: 'agent.run',
      account_id: account,
      priority,
      payload: {
        run_id: id,
        parent_run_id: null,
        objective: resolvedObjective || null,
        role: resolvedRole,
        runtime_requirements: requirements,
        metadata: meta,
      },
    },
    {
      id: `job_agent_run_${id}`,
      account_id: account,
      source_run_id: id,
      conversation_id: clean(conversationId) || null,
      idempotency_key: `agent-run:${id}`,
      priority,
      metadata: meta,
    },
  );

  return {
    schema: 'agentsam.run-start.v1',
    run_id: id,
    status: 'queued',
    queue: queued.plan?.physical_queue || null,
    queue_job: queued.job,
    published: queued.published,
  };
}
