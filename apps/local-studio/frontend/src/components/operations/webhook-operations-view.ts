/** View adapter for the existing account-scoped operations API. No client-side delivery authority. */
export type DeliveryHistoryItem = {
  id: string;
  event_type: string;
  status: string;
  attempt_count: number;
  response_status: number | null;
  last_error_code: string | null;
  last_error_message: string | null;
  created_at_unix: number;
  last_attempt_at_unix: number | null;
  next_attempt_at_unix?: number | null;
  delivery_completed_at_unix?: number | null;
  attempt_id: string | null;
  attempt_number: number | null;
  attempt_status: string | null;
  attempt_response_status: number | null;
  response_preview: string | null;
  error_code: string | null;
  error_message: string | null;
  started_at_unix: number | null;
  completed_at_unix: number | null;
};

export type TestDeliveryReceipt = { id: string; status: "queued" | "existing" };

export function readTestDeliveryReceipt(value: unknown): TestDeliveryReceipt {
  const receipt = value && typeof value === "object" && "delivery" in value
    ? value.delivery as Partial<TestDeliveryReceipt> | null : null;
  if (!receipt || typeof receipt.id !== "string" || !receipt.id
    || (receipt.status !== "queued" && receipt.status !== "existing")) {
    throw new Error("The test response did not contain a delivery receipt. Check delivery history before sending another test.");
  }
  return { id: receipt.id, status: receipt.status };
}

/** Delivery state and attempt state are distinct, particularly during automatic retries. */
export function deliveryStatusLabel(status: string, attemptCount: number): string {
  switch (status) {
    case "delivered": return "Delivered";
    case "queued": return attemptCount > 0 ? "Retry scheduled" : "Queued";
    case "processing": return "In progress";
    case "failed": return "Failed";
    case "unknown": return "Outcome unknown";
    case "cancelled": return "Cancelled";
    default: return status ? status.replaceAll("_", " ") : "Unknown";
  }
}

export function statusTone(status: string): "success" | "error" | "neutral" | "warning" {
  if (status === "delivered" || status === "succeeded" || status === "processed") return "success";
  if (status === "failed") return "error";
  if (status === "queued" || status === "processing" || status === "unknown") return "warning";
  return "neutral";
}

export function groupDeliveryHistory(rows: DeliveryHistoryItem[]) {
  const grouped = new Map<string, { delivery: DeliveryHistoryItem; attempts: DeliveryHistoryItem[] }>();
  for (const row of rows) {
    let group = grouped.get(row.id);
    if (!group) {
      group = { delivery: row, attempts: [] };
      grouped.set(row.id, group);
    }
    if (row.attempt_id && !group.attempts.some((attempt) => attempt.attempt_id === row.attempt_id)) {
      group.attempts.push(row);
    }
  }
  return Array.from(grouped.values()).map(group => ({
    ...group,
    attempts: group.attempts.sort((a, b) => (b.attempt_number ?? 0) - (a.attempt_number ?? 0)),
  }));
}

export function operationErrorMessage(status: number, code?: unknown): string {
  if (status === 401) return "Your session has expired. Sign in again, then refresh.";
  if (status === 403) return code === "account_admin_required"
    ? "Only account owners and admins can change webhook destinations."
    : "You do not have access to this account's operations.";
  if (status === 429) return "Too many requests. Wait a moment, then try again.";
  switch (code) {
    case "webhook_not_active": return "Enable this webhook before sending a test.";
    case "webhook_not_found": return "This webhook is no longer available. Refresh the list.";
    case "webhook_queue_enqueue_failed":
    case "webhook_delivery_persist_failed":
      return "The test could not be queued. Review delivery history before sending another test.";
    case "database_unavailable": return "Operations storage is temporarily unavailable. Try refreshing.";
    case "webhook_limit_reached": return "You can create up to 10 webhooks. Retire an existing destination first.";
    case "webhook_event_not_supported": return "One or more selected events are not supported. Refresh the event catalog.";
    case "webhook_secret_invalid": return "Enter a valid signing secret from your provider.";
    case "webhook_provider_rotation_required": return "Rotate the secret in your provider, then paste the replacement in Edit.";
    case "webhook_update_conflict": return "This endpoint changed. Refresh and retry the edit.";
    case "webhook_secret_unavailable": return "The configured signing secret is unavailable. Review the webhook authentication settings.";
    case "destination_https_required": return "Use a public HTTPS destination.";
  }
  if (status >= 500) return "The operations service did not complete this request. Try refreshing.";
  return "The operations service rejected this request" + (typeof code === "string" && /^[a-z0-9_]{1,80}$/.test(code) ? " (" + code.replaceAll("_", " ") + ")." : ".");
}

/** A read must never update a later selection, even when transport ignores abort. */
export class LatestOperationsRead {
  private generation = 0;
  private controller: AbortController | null = null;

  cancel() {
    this.generation += 1;
    this.controller?.abort();
    this.controller = null;
  }

  async run<T>(
    read: (signal: AbortSignal) => Promise<T>,
    handlers: { success: (result: T) => void; failure: (error: Error) => void; finished?: () => void },
    timeoutMs = 15_000,
  ): Promise<void> {
    this.cancel();
    const generation = this.generation;
    const controller = new AbortController();
    this.controller = controller;
    let timedOut = false;
    const abort = new Promise<never>((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(new Error(
        timedOut ? "The request timed out. Refresh to try again." : "Request cancelled.",
      )), { once: true });
    });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    try {
      const result = await Promise.race([Promise.resolve().then(() => read(controller.signal)), abort]);
      if (generation === this.generation) handlers.success(result);
    } catch (error) {
      if (generation === this.generation) handlers.failure(error instanceof Error ? error : new Error("Unable to load operations. Try refreshing."));
    } finally {
      clearTimeout(timer);
      if (generation === this.generation) {
        this.controller = null;
        handlers.finished?.();
      }
    }
  }
}

export function requireOperationsArray<T>(body: unknown, field: string): T[] {
  if (!body || typeof body !== "object" || !Array.isArray((body as Record<string, unknown>)[field])) {
    throw new Error("The operations service returned an unexpected response. Try refreshing.");
  }
  return (body as Record<string, unknown>)[field] as T[];
}
