import { useEffect, useRef, useState } from "react";
import { CloudflareEmailManager, EmailOperationsSurface } from "@inneranimalmedia/agentsam-work/frontend";
import type {
  WorkCloudflareEmailActivityEvent,
  WorkCloudflareEmailDomainDetail,
  WorkCloudflareEmailOverview,
  WorkCloudflareEmailSendingPreview,
  WorkEmailOperationsRange,
  WorkEmailOperationsSnapshot,
} from "@inneranimalmedia/agentsam-work/contracts";
import type { CloudflareEmailPreviewState } from "./cloudflare-email-preview";
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  ExternalLink,
  History,
  Link2,
  LoaderCircle,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Webhook,
  X,
} from "lucide-react";

type AuthMethod = "none" | "basic" | "bearer" | "headers" | "hmac";
type HeaderValue = { name: string; value: string; configured?: boolean };
type WebhookEvent = { value: string; label: string; description?: string; source?: string; default?: boolean };
type WebhookForm = {
  name: string;
  url: string;
  auth: AuthMethod;
  secret: string;
  secretConfigured: boolean;
  headers: HeaderValue[];
  events: string[];
};
type SavedWebhook = {
  id: string;
  name: string;
  url: string;
  auth: AuthMethod;
  secretConfigured: boolean;
  signatureHeader: string;
  headers: HeaderValue[];
  events: string[];
  status: "active" | "disabled" | "retired";
  lastDeliveryStatus: string | null;
  lastDeliveryAt: number | null;
};
type DeliveryHistoryItem = {
  id: string;
  event_type: string;
  status: string;
  attempt_count: number;
  response_status: number | null;
  last_error_code: string | null;
  last_error_message: string | null;
  created_at_unix: number;
  last_attempt_at_unix: number | null;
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
type FieldErrors = Partial<Record<"name" | "url" | "secret" | "headers" | "events", string>>;
type FieldKey = keyof FieldErrors;
type Banner = { tone: "error" | "info"; message: string };

const API = "/api/operations/webhooks";
const AUTH_METHODS: Array<{ value: AuthMethod; label: string; description: string }> = [
  { value: "none", label: "None", description: "No authentication headers are sent" },
  { value: "basic", label: "Basic Auth", description: "Use an Authorization header supplied by the receiving service" },
  { value: "bearer", label: "Bearer Auth", description: "Send a token in the Authorization header" },
  { value: "headers", label: "Static Headers", description: "Send custom name and value pairs with each request" },
  { value: "hmac", label: "HMAC-Signing", description: "Sign each request so the receiver can verify its integrity" },
];


async function cloudflareEmailRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch("/api/mail/cloudflare" + path, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.ok === false) {
    const error = new Error(body?.error || ("Request failed (" + response.status + ")")) as Error & { code?: string; status?: number; missingScopes?: string[] };
    error.code = body?.error || "request_failed";
    error.status = response.status;
    error.missingScopes = Array.isArray(body?.missingScopes) ? body.missingScopes : [];
    throw error;
  }
  return body as T;
}

function emptyForm(): WebhookForm {
  return {
    name: "",
    url: "",
    auth: "none",
    secret: "",
    secretConfigured: false,
    headers: [{ name: "", value: "" }],
    events: [],
  };
}

function authLabel(value: AuthMethod): string {
  return AUTH_METHODS.find((method) => method.value === value)?.label ?? "None";
}

function validateDestination(value: string): string | null {
  if (!value.trim()) return "Enter a destination URL.";
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return "Enter a valid URL starting with https://.";
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:") return "Use HTTPS for webhook destinations.";
  if (url.username || url.password) return "Remove credentials from the URL and configure them under Authentication method.";
  if ((url.port && url.port !== "443") || !host || host === "localhost" || host.endsWith(".localhost")
    || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan")
    || host.endsWith(".test") || host.endsWith(".invalid") || host.endsWith(".example")
    || host.endsWith(".onion") || host.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return "Enter a public HTTPS destination.";
  }
  return null;
}

async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.ok === false) {
    throw new Error(body?.error || `Request failed (${response.status})`);
  }
  return body as T;
}

function formatTime(value: number | null | undefined): string {
  if (!value) return "—";
  return new Date(value * 1000).toLocaleString();
}

function statusLabel(value: string | null | undefined): string {
  if (!value) return "No deliveries";
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function OperationsControlPlanePage() {
  const [section, setSection] = useState<"webhooks" | "email">("webhooks");
  const [screen, setScreen] = useState<"list" | "form">("list");
  const [webhooks, setWebhooks] = useState<SavedWebhook[]>([]);
  const [events, setEvents] = useState<WebhookEvent[]>([]);
  const [form, setForm] = useState<WebhookForm>(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [authMenuOpen, setAuthMenuOpen] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [touched, setTouched] = useState<Partial<Record<FieldKey, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [modal, setModal] = useState<"docs" | "support" | "delete" | "history" | "rotate" | "secret" | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [rotateId, setRotateId] = useState<string | null>(null);
  const [rotatedSecret, setRotatedSecret] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [historyWebhook, setHistoryWebhook] = useState<SavedWebhook | null>(null);
  const [deliveryHistory, setDeliveryHistory] = useState<DeliveryHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const isLocalEmailPreview = import.meta.env.DEV && typeof window !== "undefined"
    && ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname)
    && window.location.port === "8081";
  const emailPreviewState = useRef<CloudflareEmailPreviewState | null>(null);

  async function ensureEmailPreviewState() {
    if (!emailPreviewState.current) {
      const { createCloudflareEmailPreviewState } = await import("./cloudflare-email-preview");
      emailPreviewState.current = createCloudflareEmailPreviewState();
    }
    return emailPreviewState.current;
  }

  function updateEmailPreviewDomain(
    zoneId: string,
    update: (detail: WorkCloudflareEmailDomainDetail) => WorkCloudflareEmailDomainDetail,
  ): WorkCloudflareEmailDomainDetail {
    const current = emailPreviewState.current;
    const previous = current?.details[zoneId];
    if (!current || !previous) throw new Error("domain_not_found");
    const next = update(previous);
    const domains = current.overview.domains.map(domain => domain.zoneId === zoneId
      ? {
          ...domain,
          mxState: next.mx.state,
          mxRecords: [...next.mx.records],
          canReceive: next.routing.enabled && next.routing.status === "ready",
          canSend: next.sending.enabled,
        }
      : domain);
    emailPreviewState.current = {
      ...current,
      overview: { ...current.overview, domains },
      details: { ...current.details, [zoneId]: next },
    };
    return next;
  }

  const selectedAuth = AUTH_METHODS.find((method) => method.value === form.auth) ?? AUTH_METHODS[0];

  async function refreshWebhooks() {
    const [listResult, eventResult] = await Promise.all([
      apiRequest<{ webhooks: SavedWebhook[] }>(API),
      apiRequest<{ events: WebhookEvent[] }>(`${API}/events`).catch(() => ({ events: [] as WebhookEvent[] })),
    ]);
    setWebhooks(listResult.webhooks || []);
    setEvents(eventResult.events || []);
  }

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("section") === "email") {
      setSection("email");
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [listResult, eventResult] = await Promise.all([
          apiRequest<{ webhooks: SavedWebhook[] }>(API),
          apiRequest<{ events: WebhookEvent[] }>(`${API}/events`).catch(() => ({ events: [] as WebhookEvent[] })),
        ]);
        if (!mounted) return;
        setWebhooks(listResult.webhooks || []);
        setEvents(eventResult.events || []);
      } catch (error) {
        if (mounted) setBanner({ tone: "error", message: error instanceof Error ? error.message : "Unable to load webhooks." });
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => { mounted = false; };
  }, []);

  function beginCreate() {
    setEditingId(null);
    setForm({ ...emptyForm(), events: events.filter((event) => event.default).map((event) => event.value) });
    setErrors({});
    setTouched({});
    setSubmitted(false);
    setBanner(null);
    setAuthMenuOpen(false);
    setScreen("form");
  }

  function beginEdit(webhook: SavedWebhook) {
    setEditingId(webhook.id);
    setForm({
      ...emptyForm(),
      name: webhook.name,
      url: webhook.url,
      auth: webhook.auth,
      secretConfigured: webhook.secretConfigured,
      events: webhook.events?.length ? [...webhook.events] : events.filter((event) => event.default).map((event) => event.value),
      headers: webhook.headers.length
        ? webhook.headers.map((header) => ({ ...header, value: "", configured: true }))
        : webhook.auth === "basic" || webhook.auth === "bearer"
          ? [{ name: "Authorization", value: "", configured: true }]
          : [{ name: "", value: "" }],
    });
    setErrors({});
    setTouched({});
    setSubmitted(false);
    setBanner(null);
    setAuthMenuOpen(false);
    setScreen("form");
  }

  function validateForm(candidate: WebhookForm = form): FieldErrors {
    const next: FieldErrors = {};
    const name = candidate.name.trim();
    if (!name) next.name = "Enter a name for this webhook.";
    else if (webhooks.some((webhook) => webhook.name.toLowerCase() === name.toLowerCase() && webhook.id !== editingId)) {
      next.name = "This webhook name is already in use. Choose a different name.";
    }

    const destinationError = validateDestination(candidate.url);
    if (destinationError) next.url = destinationError;
    if (!candidate.events.length) next.events = "Select at least one event.";

    if (candidate.auth === "hmac" && !candidate.secret.trim() && !candidate.secretConfigured) {
      next.secret = "Enter a signing secret.";
    } else if (candidate.auth === "hmac" && candidate.secret.trim().length > 0 && candidate.secret.trim().length < 16) {
      next.secret = "Use a signing secret with at least 16 characters.";
    }

    if (candidate.auth === "basic" || candidate.auth === "bearer") {
      const authorization = candidate.headers.find((header) => header.name.trim().toLowerCase() === "authorization");
      if (!authorization || (!authorization.value.trim() && !authorization.configured)) {
        next.headers = "Enter the Authorization value supplied by your receiving service.";
      }
    }

    if (["headers", "hmac", "basic", "bearer"].includes(candidate.auth)) {
      const entered = candidate.headers.filter((header) => header.name.trim() || header.value.trim() || header.configured);
      if (!next.headers && entered.some((header) => !header.name.trim() || (!header.value.trim() && !header.configured))) {
        next.headers = "Complete both the header name and value for every row.";
      } else if (!next.headers && entered.some((header) => !/^[!#$%&'*+.^_\x60|~0-9A-Za-z-]+$/.test(header.name.trim()))) {
        next.headers = "Enter a valid HTTP header name.";
      } else if (!next.headers && entered.some((header) => ["host", "content-length", "connection", "content-type"].includes(header.name.trim().toLowerCase()))) {
        next.headers = "One or more header names are reserved. Choose different names.";
      } else if (!next.headers && new Set(entered.map((header) => header.name.trim().toLowerCase())).size !== entered.length) {
        next.headers = "Each header must have a unique name.";
      }
    }
    return next;
  }

  function updateForm<K extends keyof WebhookForm>(key: K, value: WebhookForm[K]) {
    let nextForm = { ...form, [key]: value } as WebhookForm;
    if (key === "auth") {
      const method = value as AuthMethod;
      let headers = form.headers.map((header) => ({ ...header }));
      if (method !== form.auth) {
        if (form.auth === "basic" || form.auth === "bearer") {
          headers = headers.filter((header) => header.name.trim().toLowerCase() !== "authorization");
        }
        if (method === "basic" || method === "bearer") {
          headers = [
            { name: "Authorization", value: "" },
            ...headers.filter((header) => (header.name.trim() || header.value.trim() || header.configured) && header.name.trim().toLowerCase() !== "authorization"),
          ];
        } else if ((method === "headers" || method === "hmac") && !headers.length) {
          headers = [{ name: "", value: "" }];
        }
      }
      nextForm = { ...nextForm, auth: method, headers };
    }
    setForm(nextForm);
    if (key === "name" || key === "url" || key === "secret" || key === "headers" || key === "events") {
      setTouched((current) => ({ ...current, [key as FieldKey]: true }));
    }
    const nextErrors = validateForm(nextForm);
    setErrors(nextErrors);
    if (submitted) {
      const count = Object.keys(nextErrors).length;
      if (!count) setBanner(null);
      else setBanner({ tone: "error", message: count + (count === 1 ? " field needs" : " fields need") + " attention before this webhook can be saved." });
    } else if (key === "url" && banner?.tone === "error" && !nextErrors.url) {
      setBanner(null);
    }
  }

  function updateHeader(index: number, patch: Partial<HeaderValue>) {
    updateForm("headers", form.headers.map((header, itemIndex) => itemIndex === index ? { ...header, ...patch } : header));
  }

  function touchField(field: FieldKey) {
    setTouched((current) => ({ ...current, [field]: true }));
    setErrors(validateForm(form));
  }

  function visibleError(field: FieldKey): string | undefined {
    return submitted || touched[field] ? errors[field] : undefined;
  }

  async function persistWebhook(): Promise<SavedWebhook | null> {
    const nextErrors = validateForm();
    setErrors(nextErrors);
    setSubmitted(true);
    setTouched({ name: true, url: true, secret: true, headers: true, events: true });
    const errorCount = Object.keys(nextErrors).length;
    if (errorCount) {
      setBanner({ tone: "error", message: errorCount + (errorCount === 1 ? " field needs" : " fields need") + " attention before this webhook can be saved." });
      return null;
    }
    if (!editingId && webhooks.length >= 10) {
      setBanner({ tone: "error", message: "You can create up to 10 webhooks. Retire an existing webhook to add another." });
      return null;
    }

    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        url: form.url.trim(),
        auth: form.auth,
        events: form.events,
        signingSecret: form.secret,
        signatureHeader: "X-AgentSam-Signature",
        headers: form.headers.map(({ name, value }) => ({ name: name.trim(), value })),
      };
      const result = await apiRequest<{ webhook: SavedWebhook }>(
        editingId ? `${API}/${encodeURIComponent(editingId)}` : API,
        { method: editingId ? "PATCH" : "POST", body: JSON.stringify(payload) },
      );
      const saved = result.webhook;
      setEditingId(saved.id);
      setForm((current) => ({
        ...current,
        secret: "",
        secretConfigured: saved.secretConfigured,
        headers: current.headers.map((header) => ({ ...header, value: "", configured: Boolean(saved.secretConfigured && header.name.trim()) })),
      }));
      await refreshWebhooks();
      setErrors({});
      setSubmitted(false);
      setBanner(null);
      return saved;
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Unable to save webhook." });
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function saveWebhook() {
    const saved = await persistWebhook();
    if (!saved) return;
    setScreen("list");
    setBanner({ tone: "info", message: "Webhook saved." });
    setAuthMenuOpen(false);
  }

  async function testDelivery(webhookId = editingId) {
    let id = webhookId;
    if (!id) {
      const saved = await persistWebhook();
      if (!saved) return;
      id = saved.id;
    }
    setSaving(true);
    try {
      await apiRequest(`${API}/${encodeURIComponent(id)}/test`, { method: "POST", body: "{}" });
      setBanner({ tone: "info", message: "Test delivery queued. Delivery status will update when the receiver responds." });
      await refreshWebhooks();
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Unable to queue test delivery." });
    } finally {
      setSaving(false);
    }
  }

  async function toggleStatus(webhook: SavedWebhook) {
    try {
      await apiRequest(`${API}/${encodeURIComponent(webhook.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ status: webhook.status === "active" ? "disabled" : "active" }),
      });
      await refreshWebhooks();
      setBanner({ tone: "info", message: webhook.status === "active" ? "Webhook paused." : "Webhook enabled." });
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Unable to update webhook." });
    }
  }

  async function openHistory(webhook: SavedWebhook) {
    setHistoryWebhook(webhook);
    setDeliveryHistory([]);
    setHistoryLoading(true);
    setModal("history");
    try {
      const result = await apiRequest<{ deliveries: DeliveryHistoryItem[] }>(`${API}/${encodeURIComponent(webhook.id)}/deliveries`);
      setDeliveryHistory(result.deliveries || []);
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Unable to load delivery history." });
    } finally {
      setHistoryLoading(false);
    }
  }

  async function confirmDelete() {
    if (!deleteId) return;
    try {
      await apiRequest(`${API}/${encodeURIComponent(deleteId)}`, { method: "DELETE", body: JSON.stringify({}) });
      await refreshWebhooks();
      setBanner({ tone: "info", message: "Webhook retired. Delivery history has been preserved." });
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Unable to retire webhook." });
    } finally {
      setDeleteId(null);
      setModal(null);
    }
  }

  function closeModal() {
    setModal(null);
    setRotateId(null);
    setRotatedSecret(null);
  }

  async function confirmRotate() {
    if (!rotateId) return;
    setRotating(true);
    try {
      const result = await apiRequest<{ secret: string }>(`${API}/${encodeURIComponent(rotateId)}/rotate-secret`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      setRotatedSecret(result.secret);
      setModal("secret");
      setBanner({ tone: "info", message: "Signing secret rotated. Copy the new value now; it will not be shown again." });
      await refreshWebhooks().catch(() => undefined);
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Unable to rotate signing secret." });
      setModal(null);
    } finally {
      setRotating(false);
      setRotateId(null);
    }
  }

  async function copyRotatedSecret() {
    if (!rotatedSecret) return;
    try {
      await navigator.clipboard.writeText(rotatedSecret);
      setBanner({ tone: "info", message: "New signing secret copied." });
    } catch {
      setBanner({ tone: "error", message: "Clipboard access is unavailable. Select and copy the secret manually." });
    }
  }

  const inputClass = "h-[34px] w-full rounded-lg border border-border bg-background px-[11px] text-[12px] text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20";
  const fieldClass = (error?: string) => inputClass + (error ? " border-destructive bg-destructive/5 focus-visible:border-destructive focus-visible:ring-destructive/20" : "");
  const errorClass = "mt-1 flex items-start gap-1.5 text-[11px] leading-[1.4] text-destructive";
  const labelClass = "mb-[7px] block text-[12px] font-medium text-foreground";
  const fieldWidth = "w-[338px] max-w-full";
  const nameError = visibleError("name");
  const urlError = visibleError("url");
  const secretError = visibleError("secret");
  const headersError = visibleError("headers");
  const eventsError = visibleError("events");

  async function loadCloudflareOverview() {
    if (isLocalEmailPreview) return (await ensureEmailPreviewState()).overview;
    return cloudflareEmailRequest<WorkCloudflareEmailOverview>("/domains");
  }
  async function loadCloudflareDomain(zoneId: string) {
    if (isLocalEmailPreview) {
      const state = await ensureEmailPreviewState();
      const detail = state.details[zoneId];
      if (!detail) throw new Error("domain_not_found");
      return detail;
    }
    const result = await cloudflareEmailRequest<{ detail: WorkCloudflareEmailDomainDetail }>("/domains/" + encodeURIComponent(zoneId));
    return result.detail;
  }
  async function loadCloudflareDestinations() {
    if (isLocalEmailPreview) return (await ensureEmailPreviewState()).destinations;
    const result = await cloudflareEmailRequest<{ destinations: Array<{ id: string; email: string; verified: boolean; created?: string | null }> }>("/destinations");
    return result.destinations;
  }
  async function loadCloudflareActivity(zoneId: string, range: string) {
    if (isLocalEmailPreview) {
      const [state, preview] = await Promise.all([ensureEmailPreviewState(), import("./cloudflare-email-preview")]);
      return preview.filterCloudflareEmailPreviewActivity(state.activity[zoneId] || [], range);
    }
    const result = await cloudflareEmailRequest<{ events: WorkCloudflareEmailActivityEvent[] }>("/domains/" + encodeURIComponent(zoneId) + "/activity?range=" + encodeURIComponent(range));
    return result.events;
  }
  async function loadEmailOperations(range: WorkEmailOperationsRange): Promise<WorkEmailOperationsSnapshot> {
    const result = await apiRequest<{ snapshot: WorkEmailOperationsSnapshot }>(
      "/api/mail/operations?range=" + encodeURIComponent(range),
    );
    return result.snapshot;
  }

  async function retryEmailQueueJob(jobId: string, idempotencyKey: string) {
    await apiRequest(
      "/api/mail/operations/queue/" + encodeURIComponent(jobId) + "/retry",
      { method: "POST", headers: { "idempotency-key": idempotencyKey }, body: JSON.stringify({}) },
    );
  }

  function connectCloudflareEmail(extraCapability?: string) {
    if (isLocalEmailPreview) return;
    const params = new URLSearchParams({
      capabilities: extraCapability || "cloudflare.email.routing,cloudflare.email.sending",
      return_to: "/admin/operations?section=email",
    });
    window.location.assign("/api/connections/cloudflare/start?" + params.toString());
  }

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto w-full max-w-[1232px] px-6 py-8 max-sm:px-4 max-sm:py-6">
        <nav aria-label="Operations" className="mb-6 flex items-center gap-1 border-b border-border">
          <button type="button" onClick={() => { setSection("webhooks"); setScreen("list"); }} aria-current={section === "webhooks" ? "page" : undefined} className={"border-b-2 px-3 py-2 text-[12px] font-medium transition-colors " + (section === "webhooks" ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>Webhooks</button>
          <button type="button" onClick={() => { setSection("email"); setScreen("list"); }} aria-current={section === "email" ? "page" : undefined} className={"border-b-2 px-3 py-2 text-[12px] font-medium transition-colors " + (section === "email" ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>Email</button>
        </nav>
        {section === "email" ? (
          <EmailOperationsSurface
            preview={isLocalEmailPreview}
            onLoad={loadEmailOperations}
            onRetry={retryEmailQueueJob}
            onOpenWebhooks={() => { setSection("webhooks"); setScreen("list"); setBanner(null); }}
            domains={
              <CloudflareEmailManager
                open
                presentation="page"
                onClose={() => undefined}
                onConnect={() => connectCloudflareEmail()}
                onConnectActivity={() => connectCloudflareEmail("cloudflare.email.routing.activity")}
                onLoadOverview={loadCloudflareOverview}
                onLoadDomain={loadCloudflareDomain}
                onLoadDestinations={loadCloudflareDestinations}
                onLoadActivity={loadCloudflareActivity}
                onSyncDomain={async (zoneId) => {
                  if (isLocalEmailPreview) return (await ensureEmailPreviewState()).details[zoneId];
                  return (await cloudflareEmailRequest<{ detail: WorkCloudflareEmailDomainDetail }>("/domains/" + encodeURIComponent(zoneId) + "/sync", { method: "POST", body: JSON.stringify({}) })).detail;
                }}
                onEnableRouting={async (zoneId) => {
                  if (isLocalEmailPreview) {
                    await ensureEmailPreviewState();
                    return updateEmailPreviewDomain(zoneId, detail => ({
                      ...detail,
                      routing: { ...detail.routing, enabled: true, status: "ready" },
                      mx: { state: "cloudflare", records: ["route1.mx.cloudflare.net", "route2.mx.cloudflare.net", "route3.mx.cloudflare.net"] },
                      routingDnsRecords: [
                        { name: detail.domain.domain, type: "MX", content: "route1.mx.cloudflare.net", priority: 7, ttl: 1 },
                        { name: detail.domain.domain, type: "MX", content: "route2.mx.cloudflare.net", priority: 96, ttl: 1 },
                        { name: detail.domain.domain, type: "MX", content: "route3.mx.cloudflare.net", priority: 25, ttl: 1 },
                        { name: detail.domain.domain, type: "TXT", content: "v=spf1 include:_spf.mx.cloudflare.net ~all", ttl: 1 },
                      ],
                    }));
                  }
                  return (await cloudflareEmailRequest<{ detail: WorkCloudflareEmailDomainDetail }>("/domains/" + encodeURIComponent(zoneId) + "/routing/enable", { method: "POST", body: JSON.stringify({}) })).detail;
                }}
                onUnlockRoutingDns={async (zoneId) => {
                  if (isLocalEmailPreview) {
                    await ensureEmailPreviewState();
                    updateEmailPreviewDomain(zoneId, detail => ({ ...detail, routing: { ...detail.routing, status: "unlocked" } }));
                    return;
                  }
                  await cloudflareEmailRequest("/domains/" + encodeURIComponent(zoneId) + "/routing/unlock", { method: "POST", body: JSON.stringify({}) });
                }}
                onDisableRouting={async (zoneId) => {
                  if (isLocalEmailPreview) {
                    await ensureEmailPreviewState();
                    updateEmailPreviewDomain(zoneId, detail => ({
                      ...detail,
                      routing: { ...detail.routing, enabled: false, status: "disabled" },
                      mx: { state: "none", records: [] },
                      routingDnsRecords: [],
                    }));
                    return;
                  }
                  await cloudflareEmailRequest("/domains/" + encodeURIComponent(zoneId) + "/routing", { method: "DELETE" });
                }}
                onUpdateSubaddressing={async (zoneId, supportSubaddress) => {
                  if (isLocalEmailPreview) {
                    await ensureEmailPreviewState();
                    updateEmailPreviewDomain(zoneId, detail => ({ ...detail, routing: { ...detail.routing, supportSubaddress } }));
                    return;
                  }
                  await cloudflareEmailRequest("/domains/" + encodeURIComponent(zoneId) + "/settings", { method: "PATCH", body: JSON.stringify({ supportSubaddress }) });
                }}
                onPreviewSending={async (zoneId, name) => {
                  if (isLocalEmailPreview) {
                    const [state, preview] = await Promise.all([ensureEmailPreviewState(), import("./cloudflare-email-preview")]);
                    return preview.cloudflareEmailPreviewSendingRecords(name || state.details[zoneId].domain.domain);
                  }
                  return (await cloudflareEmailRequest<{ preview: WorkCloudflareEmailSendingPreview }>("/domains/" + encodeURIComponent(zoneId) + "/sending/preview", { method: "POST", body: JSON.stringify({ ...(name ? { name } : {}) }) })).preview;
                }}
                onEnableSending={async (zoneId, name) => {
                  if (isLocalEmailPreview) {
                    await ensureEmailPreviewState();
                    updateEmailPreviewDomain(zoneId, detail => {
                      const sending = { enabled: true, name: name || detail.domain.domain, dkimSelector: "cf2024-1", returnPathDomain: "bounces." + (name || detail.domain.domain), previewEnabled: true };
                      return { ...detail, sending, sendingDomains: [sending] };
                    });
                    return;
                  }
                  await cloudflareEmailRequest("/domains/" + encodeURIComponent(zoneId) + "/sending", { method: "POST", body: JSON.stringify({ ...(name ? { name } : {}) }) });
                }}
                onCreateDestination={async (email) => {
                  if (isLocalEmailPreview) {
                    const state = await ensureEmailPreviewState();
                    const destination = { id: "destination-" + Date.now(), email, verified: false, created: new Date().toISOString() };
                    const nextDestinations = [...state.destinations, destination];
                    emailPreviewState.current = {
                      ...state,
                      destinations: nextDestinations,
                      details: Object.fromEntries(Object.entries(state.details).map(([id, detail]) => [id, { ...detail, destinations: nextDestinations }])),
                    };
                    return;
                  }
                  await cloudflareEmailRequest("/destinations", { method: "POST", body: JSON.stringify({ email }) });
                }}
                onCreateRule={async (zoneId, input) => {
                  if (isLocalEmailPreview) {
                    await ensureEmailPreviewState();
                    updateEmailPreviewDomain(zoneId, detail => {
                      const address = input.localPart.trim() + "@" + detail.domain.domain;
                      const rule = {
                        id: "rule-" + Date.now(), name: address, enabled: true, source: "api",
                        priority: (detail.rules.length + 1) * 10,
                        matcher: { type: "literal", field: "to", value: address },
                        action: { type: input.action, value: input.action === "forward" ? [input.destination || ""] : [] },
                      };
                      return { ...detail, rules: [...detail.rules, rule] };
                    });
                    return;
                  }
                  await cloudflareEmailRequest("/domains/" + encodeURIComponent(zoneId) + "/rules", { method: "POST", body: JSON.stringify(input) });
                }}
                onSaveRule={async (zoneId, ruleId, input) => {
                  if (isLocalEmailPreview) {
                    await ensureEmailPreviewState();
                    updateEmailPreviewDomain(zoneId, detail => {
                      const address = input.localPart.trim() + "@" + detail.domain.domain;
                      return { ...detail, rules: detail.rules.map(rule => rule.id === ruleId ? {
                        ...rule, name: address, matcher: { type: "literal", field: "to", value: address },
                        action: { type: input.action, value: input.action === "forward" ? [input.destination || ""] : [] },
                      } : rule) };
                    });
                    return;
                  }
                  await cloudflareEmailRequest("/domains/" + encodeURIComponent(zoneId) + "/rules/" + encodeURIComponent(ruleId), { method: "PUT", body: JSON.stringify(input) });
                }}
                onUpdateRule={async (zoneId, ruleId, enabled) => {
                  if (isLocalEmailPreview) {
                    await ensureEmailPreviewState();
                    updateEmailPreviewDomain(zoneId, detail => ({ ...detail, rules: detail.rules.map(rule => rule.id === ruleId ? { ...rule, enabled } : rule) }));
                    return;
                  }
                  await cloudflareEmailRequest("/domains/" + encodeURIComponent(zoneId) + "/rules/" + encodeURIComponent(ruleId), { method: "PUT", body: JSON.stringify({ enabled }) });
                }}
                onDeleteRule={async (zoneId, ruleId) => {
                  if (isLocalEmailPreview) {
                    await ensureEmailPreviewState();
                    updateEmailPreviewDomain(zoneId, detail => ({ ...detail, rules: detail.rules.filter(rule => rule.id !== ruleId) }));
                    return;
                  }
                  await cloudflareEmailRequest("/domains/" + encodeURIComponent(zoneId) + "/rules/" + encodeURIComponent(ruleId), { method: "DELETE" });
                }}
              />
            }
          />
        ) : screen === "list" ? (
          <>
            <header className="flex items-center justify-between gap-5 max-sm:flex-col max-sm:items-start">
              <div className="flex items-center gap-2">
                <Link2 className="size-[25px] shrink-0" strokeWidth={1.8} />
                <h1 className="text-[27px] font-semibold tracking-[-0.8px]">Webhooks</h1>
              </div>
              <div className="flex items-center gap-[7px] max-sm:w-full">
                <button type="button" onClick={() => setModal("docs")} className="inline-flex h-[35px] items-center justify-center gap-[7px] whitespace-nowrap rounded-[7px] border border-border bg-card px-3 text-[12px] font-medium text-foreground hover:bg-muted max-sm:flex-1">
                  <BookOpen className="size-[14px]" /> Webhook documentation
                </button>
                <button type="button" onClick={beginCreate} disabled={webhooks.length >= 10 || loading} className="inline-flex h-[35px] items-center justify-center gap-[7px] whitespace-nowrap rounded-[7px] border border-primary bg-primary px-3 text-[12px] font-medium text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 max-sm:flex-1">
                  <Plus className="size-[16px]" /> Create webhook
                </button>
              </div>
            </header>

            <p className="mt-[7px] text-[13px] text-muted-foreground">
              Send real-time AgentSam events to external tools to trigger downstream workflows.
            </p>

            {banner && (
              <div role={banner.tone === "error" ? "alert" : "status"} aria-live={banner.tone === "error" ? "assertive" : "polite"} className={"mt-4 flex min-h-[42px] items-center gap-2 rounded-[7px] px-[14px] py-[10px] text-[12px] " + (banner.tone === "error" ? "bg-destructive/10 text-destructive" : "bg-muted text-foreground")}>
                {banner.tone === "error" ? <AlertCircle className="size-4 shrink-0" /> : <span className="font-bold">●</span>}
                <span>{banner.message}</span>
                <button type="button" className="ml-auto text-[17px] opacity-70" onClick={() => setBanner(null)} aria-label="Dismiss message"><X className="size-4" /></button>
              </div>
            )}

            {loading ? (
              <section className="mt-5 flex items-center gap-2 rounded-[9px] border border-border bg-card px-5 py-8 text-[12px] text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" /> Loading webhook destinations…
              </section>
            ) : webhooks.length === 0 ? (
              <section className="mt-[15px] rounded-[9px] border border-border bg-card px-5 pb-5 pt-[22px] max-sm:px-4">
                <div className="text-[13px] font-semibold">Automate your response to events</div>
                <p className="mt-[5px] text-[12px] leading-[1.5] text-muted-foreground">
                  Create custom webhook destinations for AgentSam events. Send signed JSON payloads to your existing tools or your own API.
                </p>
                <div className="my-[14px] h-px bg-border" />
                <div className="mb-[17px] flex items-center gap-4 max-sm:items-start max-sm:gap-3">
                  <div className="flex size-[49px] shrink-0 items-center justify-center rounded-full bg-muted text-primary max-sm:size-10">
                    <Webhook className="size-7 max-sm:size-6" strokeWidth={1.4} />
                  </div>
                  <div>
                    <div className="mb-1 text-[14px] font-semibold">Configure your webhook destinations</div>
                    <ul className="list-disc pl-[23px] text-[12px] leading-[1.55] text-muted-foreground">
                      <li>Define a name and public HTTPS destination URL. You can create up to 10 destinations.</li>
                      <li>Choose Basic, Bearer, custom headers, or HMAC signing to match the receiving service.</li>
                    </ul>
                  </div>
                </div>
                <div className="mb-[18px] flex items-center gap-4 max-sm:items-start max-sm:gap-3">
                  <div className="flex size-[49px] shrink-0 items-center justify-center rounded-full bg-muted text-primary max-sm:size-10">
                    <RefreshCw className="size-7 max-sm:size-6" strokeWidth={1.4} />
                  </div>
                  <div>
                    <div className="mb-1 text-[14px] font-semibold">Test and monitor delivery</div>
                    <ul className="list-disc pl-[23px] text-[12px] leading-[1.55] text-muted-foreground">
                      <li>Send a real test event and inspect the receiving service’s HTTP response.</li>
                      <li>Review delivery attempts and preserve the history when a destination is retired.</li>
                    </ul>
                  </div>
                </div>
                <button type="button" onClick={() => setModal("support")} className="inline-flex h-[35px] items-center gap-[7px] rounded-[7px] border border-border bg-background px-3 text-[12px] font-medium hover:bg-muted">
                  Contact support <ExternalLink className="size-[12px]" />
                </button>
              </section>
            ) : (
              <section className="mt-[20px] overflow-hidden rounded-[9px] border border-border bg-card">
                <div className="flex items-center justify-between border-b border-border px-4 py-3">
                  <div>
                    <h2 className="text-[14px] font-semibold">Webhook destinations</h2>
                    <p className="mt-1 text-[11px] text-muted-foreground">{webhooks.length} of 10 configured</p>
                  </div>
                  <button type="button" onClick={beginCreate} disabled={webhooks.length >= 10} className="inline-flex h-[32px] items-center gap-1 rounded-[7px] border border-border bg-background px-3 text-[11px] font-medium hover:bg-muted disabled:opacity-50">
                    <Plus className="size-3.5" /> Add webhook
                  </button>
                </div>
                <div className="divide-y divide-border">
                  {webhooks.map((webhook) => (
                    <div key={webhook.id} className="flex items-center justify-between gap-4 px-4 py-[14px] max-sm:items-start max-sm:flex-col">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-primary"><Link2 className="size-[18px]" /></div>
                        <div className="min-w-0">
                          <div className="text-[12px] font-semibold">{webhook.name}</div>
                          <div className="mt-1 truncate text-[11px] text-muted-foreground">{webhook.url}</div>
                          <div className="mt-1 text-[10px] text-muted-foreground">
                            Last delivery: {statusLabel(webhook.lastDeliveryStatus)}{webhook.lastDeliveryAt ? ` · ${formatTime(webhook.lastDeliveryAt)}` : ""}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2 max-sm:w-full max-sm:justify-end">
                        <span className="rounded-full bg-muted px-2 py-1 text-[10px] font-medium text-foreground">{webhook.status === "active" ? "Enabled" : "Paused"}</span>
                        <span className="text-[11px] text-muted-foreground">{authLabel(webhook.auth)}</span>
                        <button type="button" onClick={() => testDelivery(webhook.id)} className="rounded-[6px] border border-border bg-background px-2.5 py-1.5 text-[11px] hover:bg-muted">Test</button>
                        <button type="button" onClick={() => openHistory(webhook)} className="inline-flex items-center gap-1 rounded-[6px] border border-border bg-background px-2.5 py-1.5 text-[11px] hover:bg-muted"><History className="size-3" /> History</button>
                        <button type="button" onClick={() => toggleStatus(webhook)} className="inline-flex items-center gap-1 rounded-[6px] border border-border bg-background px-2.5 py-1.5 text-[11px] hover:bg-muted">
                          {webhook.status === "active" ? <Pause className="size-3" /> : <Play className="size-3" />}
                          {webhook.status === "active" ? "Pause" : "Enable"}
                        </button>
                        <button type="button" onClick={() => beginEdit(webhook)} className="rounded-[6px] border border-border bg-background px-2.5 py-1.5 text-[11px] hover:bg-muted">Edit</button>
                        <button type="button" onClick={() => { setDeleteId(webhook.id); setModal("delete"); }} className="rounded-[6px] p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive" aria-label={`Retire ${webhook.name}`}><Trash2 className="size-[14px]" /></button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        ) : (
          <>
            {banner && (
              <div role={banner.tone === "error" ? "alert" : "status"} aria-live={banner.tone === "error" ? "assertive" : "polite"} className={"mb-4 flex min-h-[42px] items-center gap-2 rounded-[7px] px-[14px] py-[10px] text-[12px] " + (banner.tone === "error" ? "bg-destructive/10 text-destructive" : "bg-muted text-foreground")}>
                {banner.tone === "error" ? <AlertCircle className="size-4 shrink-0" /> : <span className="font-bold">ⓘ</span>}
                <span>{banner.message}</span>
                <button type="button" className="ml-auto text-[17px] opacity-70" onClick={() => setBanner(null)} aria-label="Dismiss message"><X className="size-4" /></button>
              </div>
            )}

            <button type="button" onClick={() => { setScreen("list"); setBanner(null); setErrors({}); setTouched({}); setSubmitted(false); }} className="mb-[13px] inline-flex items-center gap-1 bg-transparent p-0 text-[12px] text-primary underline underline-offset-2 hover:opacity-80">
              <ArrowLeft className="size-3.5" /> Back to Webhooks
            </button>

            <h1 className="m-0 text-[25px] font-semibold tracking-[-0.6px]">{editingId ? "Edit webhook" : "Create new webhook"}</h1>
            <p className="mt-[7px] text-[13px] text-muted-foreground">
              Send real-time AgentSam events to external tools to trigger downstream workflows.
            </p>

            <form className="mt-[15px] rounded-[8px] border border-border bg-card px-[13px] pb-[13px] pt-[17px]" onSubmit={(event) => { event.preventDefault(); void saveWebhook(); }}>
              <div className={fieldWidth + " mb-[14px]"}>
                <label className={labelClass} htmlFor="webhook-name">Webhook name</label>
                <input id="webhook-name" className={fieldClass(nameError)} placeholder="Send to Slack (Sec-Alerts)" value={form.name} onChange={(event) => updateForm("name", event.target.value)} onBlur={() => touchField("name")} aria-invalid={Boolean(nameError)} aria-describedby={nameError ? "webhook-name-error" : undefined} />
                {nameError && <p id="webhook-name-error" className={errorClass} role="alert"><AlertCircle className="mt-0.5 size-3 shrink-0" /><span>{nameError}</span></p>}
              </div>

              <div className={fieldWidth + " mb-[14px]"}>
                <label className={labelClass} htmlFor="webhook-url">Destination URL</label>
                <input id="webhook-url" type="url" className={fieldClass(urlError)} placeholder="https://hooks.example.com/webhook" value={form.url} onChange={(event) => updateForm("url", event.target.value)} onBlur={() => touchField("url")} aria-invalid={Boolean(urlError)} aria-describedby={urlError ? "webhook-url-error" : undefined} />
                {urlError && <p id="webhook-url-error" className={errorClass} role="alert"><AlertCircle className="mt-0.5 size-3 shrink-0" /><span>{urlError}</span></p>}
              </div>

              <div className={fieldWidth + " mb-[14px]"}>
                <label className={labelClass} htmlFor="webhook-auth-method">Authentication method</label>
                <div className="relative">
                  <button id="webhook-auth-method" type="button" aria-label="Authentication method" aria-haspopup="listbox" aria-expanded={authMenuOpen} onClick={() => setAuthMenuOpen((open) => !open)} className="flex h-[34px] w-full items-center justify-between rounded-[8px] border border-border bg-background px-[11px] text-left text-[12px] text-foreground hover:border-foreground/20 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/20">
                    <span>{selectedAuth.label}</span>
                    <ChevronDown className="size-[14px] text-muted-foreground" />
                  </button>
                  {authMenuOpen && (
                    <div role="listbox" className="absolute left-0 top-[38px] z-30 w-full overflow-hidden rounded-[8px] border border-border bg-card py-1 shadow-lg">
                      {AUTH_METHODS.map((method) => (
                        <button key={method.value} type="button" role="option" aria-selected={form.auth === method.value} onClick={() => { updateForm("auth", method.value); setAuthMenuOpen(false); }} className="flex w-full items-start justify-between gap-3 px-[11px] py-[8px] text-left hover:bg-muted">
                          <span className="min-w-0">
                            <span className="block text-[12px] font-medium text-foreground">{method.label}</span>
                            <span className="mt-[2px] block text-[10px] leading-[1.4] text-muted-foreground">{method.description}</span>
                          </span>
                          {form.auth === method.value && <Check className="mt-1 size-[14px] shrink-0 text-primary" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {form.auth === "hmac" && (
                <div className={fieldWidth + " mb-[14px]"}>
                  <label className={labelClass} htmlFor="webhook-secret">Signing secret</label>
                  <input id="webhook-secret" type="password" className={fieldClass(secretError)} placeholder={form.secretConfigured ? "Leave blank to keep existing secret" : "Signing secret"} value={form.secret} onChange={(event) => updateForm("secret", event.target.value)} onBlur={() => touchField("secret")} aria-invalid={Boolean(secretError)} aria-describedby={secretError ? "webhook-secret-error" : undefined} />
                  {secretError && <p id="webhook-secret-error" className={errorClass} role="alert"><AlertCircle className="mt-0.5 size-3 shrink-0" /><span>{secretError}</span></p>}
                  {form.secretConfigured && <p className="mt-1 text-[10px] text-muted-foreground">A signing secret is already configured. Enter a new value only to replace it.</p>}
                  {editingId && form.secretConfigured && <button type="button" onClick={() => { setRotateId(editingId); setModal("rotate"); }} className="mt-2 rounded-[6px] border border-border bg-background px-2.5 py-1.5 text-[11px] hover:bg-muted">Rotate signing secret</button>}
                </div>
              )}

              {["basic", "bearer", "headers", "hmac"].includes(form.auth) && (
                <div className="mb-[14px]">
                  <div className="mb-2 flex items-center gap-2 text-[12px] font-medium text-foreground">
                    Headers <span className="text-[10px] font-normal text-muted-foreground">{form.auth === "basic" || form.auth === "bearer" ? "(Required)" : "(Optional)"}</span>
                  </div>
                  <div className="w-[430px] max-w-full">
                    <div className="mb-[6px] grid grid-cols-[1fr_1fr_58px] gap-[7px] text-[11px] font-medium text-muted-foreground">
                      <span>Name</span><span>Value</span><span />
                    </div>
                    <div className="space-y-[7px]">
                      {form.headers.map((header, index) => {
                        const isAuthorization = header.name.trim().toLowerCase() === "authorization";
                        const valuePlaceholder = header.configured
                          ? "Leave blank to keep existing"
                          : form.auth === "basic" && isAuthorization ? "Basic"
                            : form.auth === "bearer" && isAuthorization ? "Bearer" : "Value";
                        return (
                          <div key={index} className="grid grid-cols-[1fr_1fr_58px] items-center gap-[7px]">
                            <input aria-label="Header name" className={fieldClass(headersError) + " h-[33px]"} placeholder="Name" value={header.name} onChange={(event) => updateHeader(index,{name:event.target.value})} onBlur={() => touchField("headers")} aria-invalid={Boolean(headersError)} />
                            <input aria-label="Header value" title={isAuthorization ? "Paste the Authorization value supplied by the service you are connecting." : "This value is stored securely and is never shown again."} type="password" className={fieldClass(headersError) + " h-[33px]"} placeholder={valuePlaceholder} value={header.value} onChange={(event) => updateHeader(index,{value:event.target.value,configured:false})} onBlur={() => touchField("headers")} aria-invalid={Boolean(headersError)} />
                            <button type="button" onClick={() => updateForm("headers",form.headers.filter((_,itemIndex)=>itemIndex!==index).length?form.headers.filter((_,itemIndex)=>itemIndex!==index):[{name:"",value:""}])} className="h-[30px] rounded-md px-1 text-left text-[11px] text-muted-foreground hover:bg-muted" aria-label="Remove header">Remove</button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <button type="button" onClick={() => updateForm("headers",[...form.headers,{name:"",value:""}])} className="mt-2 inline-flex items-center gap-1 px-1 text-[12px] text-foreground hover:underline">
                    <Plus className="size-[13px]" /> Add header
                  </button>
                  {headersError && <p className={errorClass} role="alert"><AlertCircle className="mt-0.5 size-3 shrink-0" /><span>{headersError}</span></p>}
                </div>
              )}

              {form.auth === "hmac" && <p className="-mt-1 mb-3 max-w-[520px] text-[10px] leading-[1.5] text-muted-foreground">AgentSam signs each request with HMAC-SHA256. Your receiving service can verify the signature before processing the event.</p>}

              <div className="mb-[14px]">
                <div className="mb-2 flex items-center gap-2 text-[12px] font-medium text-foreground">Events</div>
                <div className="grid max-w-[590px] grid-cols-2 gap-x-5 gap-y-2 max-sm:grid-cols-1">
                  {events.map((event) => (
                    <label key={event.value} className="flex items-center gap-2 text-[11px] text-foreground">
                      <input type="checkbox" checked={form.events.includes(event.value)} onChange={(change) => updateForm("events",change.target.checked?[...form.events,event.value]:form.events.filter(value=>value!==event.value))} className="size-3.5 accent-primary" />
                      {event.label}
                    </label>
                  ))}
                  {events.length === 0 && <p className="col-span-full text-[11px] text-destructive">The event catalog is unavailable. Refresh the page before configuring a destination.</p>}
                </div>
                {eventsError && <p className={errorClass} role="alert"><AlertCircle className="mt-0.5 size-3 shrink-0" /><span>{eventsError}</span></p>}
                <p className="mt-1 text-[10px] text-muted-foreground">Only selected event types are sent to this destination.</p>
              </div>

              <button type="button" onClick={() => void testDelivery()} disabled={!form.url.trim() || saving} className="inline-flex h-[27px] items-center gap-1.5 rounded-[5px] border border-border bg-muted/40 px-2 text-[11px] text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50">
                {saving ? <LoaderCircle className="size-3 animate-spin" /> : <RefreshCw className="size-3" />} Test delivery
              </button>
            </form>

            <div className="mt-3 flex items-center justify-end gap-2">
              <button type="button" onClick={() => { setScreen("list"); setBanner(null); setErrors({}); setTouched({}); setSubmitted(false); setAuthMenuOpen(false); }} className="h-[35px] rounded-[7px] px-3 text-[12px] text-muted-foreground hover:bg-muted">Cancel</button>
              <button type="button" onClick={() => void saveWebhook()} disabled={saving} className="inline-flex h-[35px] items-center gap-1.5 rounded-[7px] border border-primary bg-primary px-4 text-[12px] font-medium text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50">
                {saving && <LoaderCircle className="size-3 animate-spin" />} Save
              </button>
            </div>
          </>
        )}
      </div>

      {modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/40 p-5" onMouseDown={(event) => { if (event.target === event.currentTarget) closeModal(); }}>
          <div role="dialog" aria-modal="true" className="max-h-[80vh] w-full max-w-[560px] overflow-auto rounded-[9px] border border-border bg-card p-5 shadow-xl">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[16px] font-semibold text-foreground">
                {modal === "docs" ? "Webhook documentation" : modal === "support" ? "Contact support" : modal === "history" ? `Delivery history · ${historyWebhook?.name || "Webhook"}` : modal === "rotate" ? "Rotate signing secret" : modal === "secret" ? "New signing secret" : "Retire webhook"}
              </h2>
              <button type="button" onClick={closeModal} className="rounded-md p-1 text-muted-foreground hover:bg-muted" aria-label="Close"><X className="size-4" /></button>
            </div>
            {modal === "docs" && (
              <p className="mt-3 text-[12px] leading-[1.65] text-muted-foreground">
                Add a public HTTPS destination, choose how AgentSam authenticates requests, and select the events it should receive. AgentSam sends JSON payloads with an event ID and idempotency key. Use HMAC signing when the receiver needs to verify payload integrity.
              </p>
            )}
            {modal === "support" && (
              <p className="mt-3 text-[12px] leading-[1.65] text-muted-foreground">
                For help configuring webhook destinations or authentication, contact your AgentSam support team.
              </p>
            )}
            {modal === "delete" && (
              <p className="mt-3 text-[12px] leading-[1.65] text-muted-foreground">
                Retire this webhook? New events will stop being sent. Existing delivery history will be preserved.
              </p>
            )}
            {modal === "rotate" && (
              <p className="mt-3 text-[12px] leading-[1.65] text-muted-foreground">
                Generate a new HMAC signing secret. The previous secret will stop working immediately, so update the receiving service with the new value before its next delivery.
              </p>
            )}
            {modal === "secret" && rotatedSecret && (
              <div className="mt-3 space-y-3">
                <p className="text-[12px] leading-[1.65] text-muted-foreground">Copy this value now. AgentSam will not display it again after you close this window.</p>
                <div className="flex gap-2">
                  <input aria-label="New signing secret" readOnly value={rotatedSecret} onFocus={(event) => event.currentTarget.select()} className="min-w-0 flex-1 rounded-[7px] border border-border bg-background px-3 py-2 font-mono text-[11px] text-foreground" />
                  <button type="button" onClick={() => void copyRotatedSecret()} className="h-[36px] rounded-[7px] border border-border bg-background px-3 text-[11px] font-medium hover:bg-muted">Copy</button>
                </div>
              </div>
            )}
            {modal === "history" && (
              <div className="mt-4">
                {historyLoading ? (
                  <div className="flex items-center gap-2 py-5 text-[12px] text-muted-foreground"><LoaderCircle className="size-4 animate-spin" /> Loading delivery history…</div>
                ) : deliveryHistory.length === 0 ? (
                  <p className="py-5 text-[12px] text-muted-foreground">No delivery attempts recorded yet.</p>
                ) : (
                  <div className="overflow-hidden rounded-md border border-border">
                    <div className="grid grid-cols-[1.2fr_0.8fr_0.6fr] gap-3 border-b border-border bg-muted/40 px-3 py-2 text-[10px] font-medium text-muted-foreground">
                      <span>Event</span><span>Status</span><span>HTTP</span>
                    </div>
                    {deliveryHistory.map((item) => (
                      <div key={item.attempt_id || item.id} className="border-b border-border px-3 py-3 last:border-0">
                        <div className="grid grid-cols-[1.2fr_0.8fr_0.6fr] gap-3 text-[11px]">
                          <span className="break-all text-foreground">{item.event_type}</span>
                          <span className="text-muted-foreground">{statusLabel(item.attempt_status || item.status)}</span>
                          <span className="text-muted-foreground">{item.attempt_response_status || item.response_status || "—"}</span>
                        </div>
                        <div className="mt-1 text-[10px] text-muted-foreground">
                          {formatTime(item.started_at_unix || item.created_at_unix)} · Attempt {item.attempt_number || item.attempt_count || 0}
                        </div>
                        {(item.error_message || item.last_error_message) && (
                          <p className="mt-1 break-words text-[10px] text-destructive">{item.error_message || item.last_error_message}</p>
                        )}
                        {item.response_preview && <pre className="mt-2 max-h-20 overflow-auto whitespace-pre-wrap rounded bg-muted/50 p-2 text-[10px] text-muted-foreground">{item.response_preview}</pre>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={closeModal} className="h-[34px] rounded-[7px] border border-border bg-background px-3 text-[12px] hover:bg-muted">{modal === "secret" ? "Done" : "Close"}</button>
              {modal === "delete" && <button type="button" onClick={() => void confirmDelete()} className="h-[34px] rounded-[7px] border border-destructive bg-destructive px-3 text-[12px] font-medium text-destructive-foreground hover:opacity-90">Retire webhook</button>}
              {modal === "rotate" && <button type="button" onClick={() => void confirmRotate()} disabled={rotating} className="h-[34px] rounded-[7px] border border-primary bg-primary px-3 text-[12px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50">{rotating ? "Rotating…" : "Rotate signing secret"}</button>}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
