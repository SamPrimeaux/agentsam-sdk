import { dispatchStudioHookEvent } from "./studio-hook-runtime.js";
import { captureOpenAIUsage } from "./openai-usage-capture.js";
import { githubCICompletion } from "./github-ci-completion.js";

// One consumer for every authenticated provider delivery (GitHub, OpenAI, and
// generic inbound providers such as Cloudflare). A receiver verifies the
// signature, resolves the owning account, writes the ledger row, then calls
// consumeProviderWebhookEvent(). The consumer normalizes the delivery into
// analytics-safe metadata and fans it into the account's hooks. The caller
// persists the returned status/metadata on its ledger row.

const clean = value => (value == null ? "" : String(value).trim());
const object = value => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
const unix = value => {
  if (typeof value === "number" && Number.isFinite(value)) return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
  const ms = Date.parse(clean(value));
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
};
const seconds = (from, to) => {
  const a = unix(from), b = unix(to);
  return a != null && b != null && b >= a ? b - a : null;
};
const strip = summary => Object.fromEntries(Object.entries(summary).filter(([, v]) => v != null && v !== ""));

const OPENAI_OUTCOME = {
  completed: "success", succeeded: "success", finished: "success", ready: "success", connected: "success",
  created: "started", in_progress: "in_flight", idle: "in_flight", incoming: "in_flight",
  failed: "failure",
  cancelled: "terminated", canceled: "terminated", expired: "terminated", incomplete: "terminated", suspended: "terminated",
  action_required: "attention", async_action_requested: "attention",
};

function normalizeOpenAI(eventType, payload) {
  const data = object(payload.data);
  const parts = eventType.split(".");
  const suffix = parts[parts.length - 1];
  const outcome = parts[0] === "safety" ? "attention" : OPENAI_OUTCOME[suffix] || "recorded";
  return {
    eventKey: "openai." + eventType,
    summary: strip({
      provider: "openai", eventType, family: parts.slice(0, -1).join(".") || parts[0], outcome,
      objectId: clean(data.id) || null, openaiEventId: clean(payload.id) || null,
      dataKeys: Object.keys(data).slice(0, 20).join(",") || null,
    }),
  };
}

function normalizeGitHub(eventType, payload) {
  const action = clean(payload.action);
  const run = object(payload.workflow_run), job = object(payload.workflow_job);
  const check = object(payload.check_run), suite = object(payload.check_suite), pr = object(payload.pull_request);
  const subject = [run, job, check, suite].find(item => Object.keys(item).length) || {};
  const conclusion = clean(subject.conclusion) || null;
  let outcome = "recorded";
  if (conclusion) outcome = conclusion;
  else if (Object.keys(subject).length) outcome = action === "completed" ? "completed" : "in_flight";
  else if (eventType === "pull_request") outcome = action === "closed" && pr.merged ? "merged" : action || "recorded";
  const durationSeconds = Object.keys(run).length ? seconds(run.run_started_at, run.updated_at)
    : seconds(subject.started_at, subject.completed_at);
  const advisory = object(payload.security_advisory);
  const completion = githubCICompletion(eventType, payload);
  return {
    eventKey: "github." + eventType + (action ? "." + action : ""),
    summary: strip({
      provider: "github", eventType, action, outcome, conclusion,
      repository: clean(payload.repository?.full_name),
      ref: clean(payload.ref || pr.head?.ref || subject.head_branch),
      sender: clean(payload.sender?.login),
      name: clean(subject.name || run.name),
      number: Number.isFinite(Number(pr.number)) ? Number(pr.number) : null,
      commits: Array.isArray(payload.commits) ? payload.commits.length : null,
      forced: typeof payload.forced === "boolean" ? payload.forced : null,
      severity: clean(advisory.severity) || null,
      durationSeconds,
      ...(completion || {}),
    }),
  };
}

const id = value => clean(typeof value === "string" ? value : value?.id) || null;
const amount = value => (Number.isSafeInteger(value) ? value : null);

/**
 * The only parts of a Stripe event that are kept or handed to hooks. Names,
 * emails, addresses and card details in the payload are dropped here.
 */
export function stripeEventDetails(event) {
  const source = object(event?.data?.object);
  return strip({
    objectId: id(source.id),
    objectType: clean(source.object) || null,
    amount: amount(source.amount_total) ?? amount(source.amount_paid) ?? amount(source.amount_due) ?? amount(source.amount),
    amountRefunded: amount(source.amount_refunded),
    currency: clean(source.currency) || null,
    customerId: id(source.customer),
    paymentIntentId: id(source.payment_intent),
    subscriptionId: id(source.subscription),
    clientReferenceId: clean(source.client_reference_id).slice(0, 200) || null,
    status: clean(source.payment_status || source.status) || null,
    connectedAccountId: id(event?.account),
    livemode: typeof event?.livemode === "boolean" ? event.livemode : null,
  });
}

function normalizeStripe(eventType, payload) {
  return {
    eventKey: "stripe." + eventType,
    summary: strip({ provider: "stripe", eventType, outcome: "recorded", ...object(payload.details) }),
  };
}

function normalizeGeneric(provider, eventType, payload) {
  return {
    eventKey: provider + "." + eventType,
    summary: strip({
      provider, eventType, outcome: "recorded",
      objectId: clean(payload.id || payload.data?.id) || null,
      alertType: clean(payload.alert_type) || null,
    }),
  };
}

/**
 * Webhook events have no signed-in human, so a hook-started workflow runs as the
 * principal that created the hook (a user, machine or agent identity). Membership
 * and run-role are still enforced by startWorkflowFromHook against that principal.
 */
export function workflowHookAdapter(env, accountId, start = null, loadGraph = null) {
  return async (args) => {
    const owner = await env.DB.prepare("SELECT user_id FROM agentsam_hook WHERE id=? AND account_id=? LIMIT 1")
      .bind(args.hook.id, accountId).first();
    const actor = clean(owner?.user_id);
    if (!actor) throw new Error("hook_owner_unresolved");
    const invocation = { ...(args.invocation || {}), metadata: { ...(args.invocation?.metadata || {}), actor_user_id: actor } };
    // Loaded on demand so receivers that never start workflows don't pull in the workflow runtime.
    const run = start || (await import("./work-workflow-runtime.js")).startWorkflowFromHook;
    const load = loadGraph || (await import("./work-workflows.js")).loadAccountWorkflow;
    return run(env, { ...args, invocation }, load);
  };
}

export function normalizeProviderWebhookEvent({ provider, eventType, payload }) {
  const body = object(payload);
  const kind = clean(eventType);
  if (provider === "openai") return normalizeOpenAI(kind, body);
  if (provider === "github") return normalizeGitHub(kind, body);
  if (provider === "stripe") return normalizeStripe(kind, body);
  return normalizeGeneric(clean(provider) || "provider", kind, body);
}

/**
 * Consume one authenticated, ledgered delivery. Never throws. Hook failures are
 * evidenced in agentsam_hook_execution and must not fail the provider delivery.
 * Returns the fields the receiver stores on its ledger row.
 */
export async function consumeProviderWebhookEvent(env, {
  accountId, webhookId = null, provider, eventType, deliveryId, ledgerId = null, payload, occurredAtUnix = null, attempt = 1,
}) {
  let normalized;
  try { normalized = normalizeProviderWebhookEvent({ provider, eventType, payload }); }
  catch { return { status: "failed", errorCode: "webhook_normalization_failed", errorMessage: "The delivery could not be normalized.", metadata: { consumer: "provider-webhook-analytics" } }; }

  // A verified Actions attempt has a semantic identity beyond the transport
  // delivery ID. Separate deliveries for the same completion must not wake
  // an account hook twice. Other providers and incomplete payloads keep the
  // existing delivery-key behavior.
  const completionKey = normalized.summary.completionIdentityVerified === true
    ? normalized.summary.completionKey : null;
  const eventId = completionKey || clean(provider) + ":" + (clean(deliveryId) || clean(ledgerId));
  let dispatch = { dispatched: 0, duplicates: 0, errors: 0 };
  let dispatchError = null;
  try {
    const result = await dispatchStudioHookEvent(env, {
      id: eventId,
      eventKey: normalized.eventKey,
      occurredAt: (occurredAtUnix || Math.floor(Date.now() / 1000)) * 1000,
      source: { kind: "webhook", ref: clean(webhookId) || clean(provider) },
      accountId,
      correlationId: completionKey || normalized.summary.objectId || clean(deliveryId) || undefined,
      metadata: { trigger: normalized.eventKey, idempotencyKey: (completionKey || clean(provider) + ":" + clean(deliveryId)) + (attempt > 1 ? ":attempt" + attempt : "") },
      payload: normalized.summary,
    }, {
      log_only: async ({ hook }) => ({ metadata: { recorded: true, hook_id: hook.id } }),
      workflow: workflowHookAdapter(env, accountId),
    });
    dispatch = {
      dispatched: Number(result?.dispatched) || 0,
      duplicates: Array.isArray(result?.duplicates) ? result.duplicates.length : 0,
      errors: Array.isArray(result?.errors) ? result.errors.length : 0,
    };
  } catch { dispatchError = "hook_dispatch_threw"; }

  let usageCapture = null;
  if (clean(provider) === "openai" && normalized.eventKey === "openai.response.completed") {
    usageCapture = await captureOpenAIUsage(env, { accountId, responseId: normalized.summary.objectId, ledgerId });
  }

  // Stripe redelivers anything we do not acknowledge, and a workflow is started
  // at most once per event, so a start that failed is safe to ask for again.
  const retry = clean(provider) === "stripe" && (dispatchError || dispatch.errors > 0);

  return {
    status: retry ? "failed" : "processed",
    errorCode: retry ? "hook_dispatch_failed" : null,
    errorMessage: retry ? "A hook did not start; waiting for the provider to redeliver." : null,
    metadata: {
      consumer: "provider-webhook-analytics",
      event_key: normalized.eventKey,
      analytics: normalized.summary,
      dispatch: { ...dispatch, ...(dispatchError ? { error: dispatchError } : {}) },
      ...(usageCapture ? { usage_capture: usageCapture } : {}),
    },
  };
}
