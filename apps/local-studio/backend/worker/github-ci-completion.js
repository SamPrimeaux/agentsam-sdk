// Identity of an authenticated GitHub Actions workflow completion. This is a
// wake-up and correlation contract, NOT authority to merge or release: a
// consumer must retrieve current run/job/PR evidence and re-check the SHA.
const clean = value => typeof value === "string" ? value.trim() : "";
const positiveId = value => Number.isSafeInteger(value) && value > 0 ? String(value) :
  typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value) ? value : null;
const sha = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value) ? value : null;
const conclusions = new Set(["success", "failure", "neutral", "cancelled", "skipped", "timed_out", "action_required", "stale", "startup_failure"]);
const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};

export function githubCICompletion(eventType, payload) {
  if (eventType !== "workflow_run" || payload?.action !== "completed") return null;
  const run = object(payload.workflow_run);
  const repo = object(payload.repository);
  const repositoryId = positiveId(repo.id);
  const runId = positiveId(run.id);
  const workflowId = positiveId(run.workflow_id);
  const runAttempt = positiveId(run.run_attempt);
  const headSha = sha(run.head_sha);
  const repository = clean(repo.full_name);
  const conclusion = clean(run.conclusion);
  const verified = Boolean(repositoryId && runId && workflowId && runAttempt && headSha &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) &&
    run.status === "completed" && conclusions.has(conclusion));
  const completionKey = verified ? ["github", "workflow_run", repositoryId, workflowId, runId, runAttempt, headSha].join(":") : null;
  // PR associations from a webhook are hints, never merge authorization.
  const sourcePRs = Array.isArray(run.pull_requests) ? run.pull_requests : [];
  const pullRequests = sourcePRs.slice(0, 25).map(value => {
    const pr = object(value);
    return { number: positiveId(pr.number), headSha: sha(pr.head?.sha), baseSha: sha(pr.base?.sha) };
  }).filter(pr => pr.number);
  return {
    completionIdentityVerified: verified,
    completionKey,
    repositoryId,
    workflowRunId: runId,
    workflowId,
    runAttempt,
    headSha,
    triggerEvent: clean(run.event) || null,
    runStatus: clean(run.status) || null,
    pullRequests,
    pullRequestsTruncated: sourcePRs.length > 25,
  };
}
