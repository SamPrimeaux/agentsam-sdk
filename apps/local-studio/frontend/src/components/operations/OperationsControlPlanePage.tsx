import { useEffect, useRef, useState } from "react";
import { StripeBillingWebhookCard } from "./StripeBillingWebhookCard";
import { MerchantStripeWebhookCard } from "./MerchantStripeWebhookCard";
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
  LatestOperationsRead, deliveryStatusLabel, groupDeliveryHistory, operationErrorMessage,
  readTestDeliveryReceipt, requireOperationsArray, statusTone,
  type DeliveryHistoryItem, type TestDeliveryReceipt,
} from "./webhook-operations-view";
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
  direction: "inbound" | "outbound"; provider: string; signatureHeader: string; inboundEvents: string;
  name: string;
  url: string;
  auth: AuthMethod;
  secret: string;
  secretConfigured: boolean;
  headers: HeaderValue[];
  events: string[];
};
type SavedWebhook = {
  direction?: "inbound" | "outbound"; provider?: string; signatureAlgorithm?: string; lastVerifiedAt?: number | null; stripeManaged?: boolean;
  id: string;
  name: string;
  url: string;
  auth: AuthMethod;
  secretConfigured: boolean;
  signatureHeader: string;
  headers: HeaderValue[];
  events: string[];
  status: "active" | "disabled" | "retired" | "pending" | "failed";
  lastDeliveryStatus: string | null;
  lastDeliveryAt: number | null;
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
    direction: "outbound", provider: "openai", signatureHeader: "", inboundEvents: "",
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
  let response: Response;
  try {
    response = await fetch(path, {
      credentials: "same-origin",
      ...init,
      headers: {
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers || {}),
      },
    });
  } catch (error) {
    if (init.signal?.aborted && init.method && init.method !== "GET") {
      throw new Error("The operation outcome is not confirmed. Review the latest records before repeating this change.");
    }
    if (init.signal?.aborted) throw error;
    throw new Error("Unable to reach the operations service. Check your connection and refresh before repeating a change.");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.ok === false) {
    throw new Error(operationErrorMessage(response.ok ? 400 : response.status, body?.error));
  }
  if (!body || typeof body !== "object") throw new Error("The operations service returned an unexpected response. Check history before repeating a change.");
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

export type OperationsSection = "webhooks" | "email";

export function OperationsControlPlanePage({ section: controlledSection, onSectionChange, returnTo = "/admin/operations?section=email" }: {
  section?: OperationsSection;
  onSectionChange?: (section: OperationsSection) => void;
  returnTo?: string;
} = {}) {
  const [localSection, setLocalSection] = useState<OperationsSection>(() =>
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("section") === "email" ? "email" : "webhooks",
  );
  const section = controlledSection ?? localSection;
  function setSection(next: OperationsSection) {
    if (controlledSection === undefined) setLocalSection(next);
    onSectionChange?.(next);
  }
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
  const [secretHeader, setSecretHeader] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [historyWebhook, setHistoryWebhook] = useState<Pick<SavedWebhook, "id" | "name"> | null>(null);
  const [historyReceipt, setHistoryReceipt] = useState<TestDeliveryReceipt | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [eventsLoadError, setEventsLoadError] = useState<string | null>(null);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [listLoaded, setListLoaded] = useState(false);
  const [listRead] = useState(() => new LatestOperationsRead());
  const [eventsRead] = useState(() => new LatestOperationsRead());
  const [historyRead] = useState(() => new LatestOperationsRead());
  const mutationBusy = useRef(false);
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
    setLoading(true);
    setEventsLoading(true);
    setListError(null);
    setEventsLoadError(null);
    await Promise.all([
      listRead.run(async signal => {
        const result = await apiRequest<unknown>(API, { signal });
        return requireOperationsArray<SavedWebhook>(result, "webhooks");
      }, {
        success: result => { setWebhooks(result); setListLoaded(true); },
        failure: error => setListError(error.message),
        finished: () => setLoading(false),
      }),
      eventsRead.run(async signal => {
        const result = await apiRequest<unknown>(API + "/events", { signal });
        return requireOperationsArray<WebhookEvent>(result, "events");
      }, {
        success: setEvents,
        failure: error => setEventsLoadError(error.message),
        finished: () => setEventsLoading(false),
      }),
    ]);
  }

  useEffect(() => {
    if (section === "webhooks") void refreshWebhooks();
    else {
      setHistoryLoading(false);
      setModal(null);
      setHistoryReceipt(null);
    }
    return () => { listRead.cancel(); eventsRead.cancel(); historyRead.cancel(); };
  }, [section]);

  function beginMutation() {
    if (mutationBusy.current) return false;
    mutationBusy.current = true;
    setSaving(true);
    return true;
  }

  function endMutation() {
    mutationBusy.current = false;
    setSaving(false);
  }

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
      direction: webhook.direction || "outbound", provider: webhook.provider || "custom", signatureHeader: webhook.signatureHeader, inboundEvents: (webhook.events || []).join(", "),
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

    if (candidate.direction === "inbound") {
      if (candidate.inboundEvents.split(",").map(v=>v.trim()).filter(Boolean).some(v=>! /^[a-zA-Z0-9_.:-]{1,100}$/.test(v))) next.events = "Enter comma-separated provider event types.";
      if (candidate.provider === "stripe" && candidate.secret && !/^whsec_[A-Za-z0-9]{16,256}$/.test(candidate.secret.trim())) next.secret = "Enter the Stripe signing secret starting with whsec_.";
      if (candidate.provider === "openai" && candidate.secret && !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(candidate.secret.trim())) next.secret = "Enter the OpenAI signing secret starting with whsec_.";
      return next;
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

    if (!beginMutation()) return null;
    try {
      const payload = form.direction === "inbound" ? { direction: "inbound", provider: form.provider, name: form.name.trim(), auth: form.auth, signatureHeader: form.signatureHeader || undefined, signingSecret: form.secret || undefined, events: form.inboundEvents.split(",").map(value => value.trim()).filter(Boolean) } : {
        name: form.name.trim(),
        url: form.url.trim(),
        auth: form.auth,
        events: form.events,
        signingSecret: form.secret,
        signatureHeader: "X-AgentSam-Signature",
        headers: form.headers.map(({ name, value }) => ({ name: name.trim(), value })),
      };
      const result = await apiRequest<{ webhook: SavedWebhook; secret?: string; headerName?: string; headerValue?: string }>(
        editingId ? `${API}/${encodeURIComponent(editingId)}` : API,
        { method: editingId ? "PATCH" : "POST", body: JSON.stringify(payload) },
      );
      const saved = result.webhook;
      if (result.secret) { setSecretHeader(result.headerName || null); setRotatedSecret(result.headerValue || result.secret); setModal("secret"); }
      setEditingId(saved.id);
      setForm((current) => ({
        ...current,
        secret: "",
        url: saved.url,
        secretConfigured: saved.secretConfigured,
        headers: current.headers.map((header) => ({ ...header, value: "", configured: Boolean(saved.secretConfigured && header.name.trim()) })),
      }));
      void refreshWebhooks();
      setErrors({});
      setSubmitted(false);
      setBanner(null);
      return saved;
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Unable to save webhook." });
      return null;
    } finally {
      endMutation();
    }
  }

  async function saveWebhook() {
    const saved = await persistWebhook();
    if (!saved) return;
    setScreen("list");
    setBanner({ tone: "info", message: saved.direction === "inbound" && !saved.secretConfigured ? "Receiver created. Copy the URL into your provider, then Edit to enter its signing secret." : "Webhook saved." });
    setAuthMenuOpen(false);
  }

  async function testDelivery(webhookId = editingId) {
    if (mutationBusy.current) return;
    let id = webhookId;
    let target: Pick<SavedWebhook, "id" | "name"> | undefined = webhooks.find(item => item.id === id);
    if (!id) {
      const saved = await persistWebhook();
      if (!saved) return;
      id = saved.id;
      target = saved;
    }
    if (!beginMutation()) return;
    try {
      const result = await apiRequest<unknown>(API + "/" + encodeURIComponent(id) + "/test", { method: "POST", body: "{}", signal: AbortSignal.timeout(20_000) });
      const receipt = readTestDeliveryReceipt(result);
      setBanner({ tone: "info", message: "Test accepted by the delivery queue. Check history for the receiver outcome." });
      void refreshWebhooks();
      void openHistory(target ?? { id, name: form.name.trim() || "Webhook" }, receipt);
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Unable to queue test delivery. Review delivery history." });
      void refreshWebhooks();
    } finally {
      endMutation();
    }
  }

  async function toggleStatus(webhook: SavedWebhook) {
    if (!beginMutation()) return;
    try {
      await apiRequest(API + "/" + encodeURIComponent(webhook.id), {
        method: "PATCH",
        body: JSON.stringify({ status: ["active", "pending"].includes(webhook.status) ? "disabled" : "active" }),
      });
      void refreshWebhooks();
      setBanner({ tone: "info", message: ["active", "pending"].includes(webhook.status) ? "Webhook paused." : "Webhook enabled." });
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Unable to update webhook." });
    } finally {
      endMutation();
    }
  }

  async function refreshHistory(webhook: Pick<SavedWebhook, "id" | "name">) {
    setHistoryLoading(true);
    setHistoryError(null);
    await historyRead.run(async signal => {
      const result = await apiRequest<unknown>(API + "/" + encodeURIComponent(webhook.id) + "/deliveries", { signal });
      return requireOperationsArray<DeliveryHistoryItem>(result, "deliveries");
    }, {
      success: setDeliveryHistory,
      failure: error => setHistoryError(error.message),
      finished: () => setHistoryLoading(false),
    });
  }

  async function openHistory(webhook: Pick<SavedWebhook, "id" | "name">, receipt: TestDeliveryReceipt | null = null) {
    setHistoryWebhook(webhook);
    setHistoryReceipt(receipt);
    setDeliveryHistory([]);
    setHistoryError(null);
    setModal("history");
    await refreshHistory(webhook);
  }

  async function confirmDelete() {
    if (!deleteId || !beginMutation()) return;
    try {
      await apiRequest(`${API}/${encodeURIComponent(deleteId)}`, { method: "DELETE", body: JSON.stringify({}) });
      await refreshWebhooks();
      setBanner({ tone: "info", message: "Webhook retired. Delivery history has been preserved." });
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Unable to retire webhook." });
    } finally {
      endMutation();
      setDeleteId(null);
      setModal(null);
    }
  }

  function closeModal() {
    if (saving || rotating) return;
    historyRead.cancel();
    setHistoryLoading(false);
    setHistoryReceipt(null);
    setHistoryError(null);
    setModal(null);
    setRotateId(null);
    setRotatedSecret(null);
    setSecretHeader(null);
  }

  async function confirmRotate() {
    if (!rotateId || !beginMutation()) return;
    setRotating(true);
    try {
      const result = await apiRequest<{ secret: string; headerName?: string; headerValue?: string }>(`${API}/${encodeURIComponent(rotateId)}/rotate-secret`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      setSecretHeader(result.headerName || null); setRotatedSecret(result.headerValue || result.secret);
      setModal("secret");
      setBanner({ tone: "info", message: "Signing secret rotated. Copy the new value now; it will not be shown again." });
      void refreshWebhooks();
    } catch (error) {
      setBanner({ tone: "error", message: error instanceof Error ? error.message : "Unable to rotate signing secret." });
      setModal(null);
    } finally {
      endMutation();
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
      return_to: returnTo,
    });
    window.location.assign("/api/connections/cloudflare/start?" + params.toString());
  }

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto w-full max-w-[1232px] px-6 py-8 max-sm:px-4 max-sm:py-6">
        <nav aria-label="Operations" className="mb-6 flex items-center gap-1 border-b border-border">
          <button type="button" disabled={saving || rotating} onClick={() => { setSection("webhooks"); setScreen("list"); }} aria-current={section === "webhooks" ? "page" : undefined} className={"border-b-2 px-3 py-2 text-[12px] font-medium transition-colors " + (section === "webhooks" ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>Webhooks</button>
          <button type="button" disabled={saving || rotating} onClick={() => { setSection("email"); setScreen("list"); }} aria-current={section === "email" ? "page" : undefined} className={"border-b-2 px-3 py-2 text-[12px] font-medium transition-colors " + (section === "email" ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>Email</button>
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
              <div className="flex flex-wrap items-center gap-[7px] max-sm:w-full">
                <button type="button" onClick={() => setModal("docs")} className="inline-flex h-[35px] items-center justify-center gap-[7px] whitespace-nowrap rounded-[7px] border border-border bg-card px-3 text-[12px] font-medium text-foreground hover:bg-muted max-sm:flex-1">
                  <BookOpen className="size-[14px]" /> Webhook documentation
                </button>
                <button type="button" onClick={() => void refreshWebhooks()} disabled={loading || eventsLoading} className="inline-flex h-[35px] items-center justify-center gap-1 rounded-[7px] border border-border bg-card px-3 text-[12px] font-medium hover:bg-muted disabled:opacity-50">
                  <RefreshCw className={"size-[14px]" + (loading || eventsLoading ? " animate-spin" : "")} /> Refresh
                </button>
                <button type="button" onClick={beginCreate} disabled={webhooks.length >= 10 || loading || eventsLoading || !!listError || !!eventsLoadError || saving} className="inline-flex h-[35px] items-center justify-center gap-[7px] whitespace-nowrap rounded-[7px] border border-primary bg-primary px-3 text-[12px] font-medium text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 max-sm:flex-1">
                  <Plus className="size-[16px]" /> Create webhook
                </button>
              </div>
            </header>

            <p className="mt-[7px] text-[13px] text-muted-foreground">
              Send AgentSam events or receive authenticated events from external providers.
            </p>
            <StripeBillingWebhookCard />

            {banner && (
              <div role={banner.tone === "error" ? "alert" : "status"} aria-live={banner.tone === "error" ? "assertive" : "polite"} className={"mt-4 flex min-h-[42px] items-center gap-2 rounded-[7px] px-[14px] py-[10px] text-[12px] " + (banner.tone === "error" ? "bg-destructive/10 text-destructive" : "bg-muted text-foreground")}>
                {banner.tone === "error" ? <AlertCircle className="size-4 shrink-0" /> : <span className="font-bold">●</span>}
                <span>{banner.message}</span>
                <button type="button" className="ml-auto text-[17px] opacity-70" onClick={() => setBanner(null)} aria-label="Dismiss message"><X className="size-4" /></button>
              </div>
            )}

            {(listError || eventsLoadError) && (
              <section role="alert" className="mt-4 rounded-[9px] border border-destructive/40 px-4 py-3 text-[12px]">
                {listError && <p>{listError}{listLoaded ? " Showing the last loaded destinations." : ""}</p>}
                {eventsLoadError && <p>Event catalog: {eventsLoadError}</p>}
                <button type="button" onClick={() => void refreshWebhooks()} disabled={loading || eventsLoading} className="mt-2 rounded-md border border-border px-3 py-1.5 font-medium hover:bg-muted disabled:opacity-50">Try again</button>
              </section>
            )}
            {loading && !listLoaded ? (
              <section role="status" className="mt-5 flex items-center gap-2 rounded-[9px] border border-border bg-card px-5 py-8 text-[12px] text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" /> Loading webhook destinations…
              </section>
            ) : !listLoaded ? null : webhooks.length === 0 ? (
              <section className="mt-[15px] rounded-[9px] border border-border bg-card px-5 pb-5 pt-[22px] max-sm:px-4">
                <div className="text-[13px] font-semibold">Automate your response to events</div>
                <p className="mt-[5px] text-[12px] leading-[1.5] text-muted-foreground">
                  Send signed JSON payloads to other tools, or create unique inbound receivers for provider events.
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
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
                  <div className="min-w-0">
                    <h2 className="text-[14px] font-semibold">Webhook endpoints</h2>
                    <p className="mt-1 text-[11px] text-muted-foreground">{webhooks.length} of 10 configured</p>
                  </div>
                  <button type="button" onClick={beginCreate} disabled={webhooks.length >= 10 || loading || eventsLoading || !!listError || !!eventsLoadError || saving} className="inline-flex h-[32px] items-center gap-1 rounded-[7px] border border-border bg-background px-3 text-[11px] font-medium hover:bg-muted disabled:opacity-50">
                    <Plus className="size-3.5" /> Add webhook
                  </button>
                </div>
                <div className="divide-y divide-border">
                  {webhooks.map((webhook) => (
                    <div key={webhook.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-[14px]">
                      <div className="flex min-w-[min(100%,16rem)] flex-[1_1_16rem] items-start gap-3">
                        <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-primary"><Link2 className="size-[18px]" /></div>
                        <div className="min-w-0 flex-1">
                          <div className="break-words text-[12px] font-semibold">{webhook.name} <span className="text-[10px] font-normal text-muted-foreground">· {webhook.direction === "inbound" ? `Inbound / ${webhook.provider}` : "Outbound"}</span></div>
                          <div className="mt-1 truncate text-[11px] text-muted-foreground" title={webhook.url}>{webhook.url}</div>
                          <div className="mt-1 text-[10px] text-muted-foreground">
                            {webhook.direction === "inbound" ? (webhook.lastVerifiedAt ? `Last verified: ${formatTime(webhook.lastVerifiedAt)}` : "Awaiting verified delivery") : <>Last delivery: {statusLabel(webhook.lastDeliveryStatus)}{webhook.lastDeliveryAt ? ` · ${formatTime(webhook.lastDeliveryAt)}` : ""}</>}
                          </div>
                        </div>
                      </div>
                      <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
                        <span className="rounded-full bg-muted px-2 py-1 text-[10px] font-medium text-foreground">{webhook.status === "active" ? "Enabled" : webhook.status === "pending" ? "Awaiting verification" : webhook.status === "disabled" ? "Paused" : webhook.status}</span>
                        <span className="text-[11px] text-muted-foreground">{authLabel(webhook.auth)}</span>
                        {webhook.direction !== "inbound" && <button type="button" onClick={() => void testDelivery(webhook.id)} disabled={saving || !!listError || webhook.status !== "active"} className="rounded-[6px] border border-border bg-background px-2.5 py-1.5 text-[11px] hover:bg-muted disabled:opacity-50">Test</button>}
                        <button type="button" onClick={() => openHistory(webhook)} className="inline-flex items-center gap-1 rounded-[6px] border border-border bg-background px-2.5 py-1.5 text-[11px] hover:bg-muted"><History className="size-3" /> History</button>
                        {!webhook.stripeManaged && <>
                        <button type="button" onClick={() => void toggleStatus(webhook)} disabled={saving || !!listError} className="inline-flex items-center gap-1 rounded-[6px] border border-border bg-background px-2.5 py-1.5 text-[11px] hover:bg-muted">
                          {["active", "pending"].includes(webhook.status) ? <Pause className="size-3" /> : <Play className="size-3" />}
                          {["active", "pending"].includes(webhook.status) ? "Pause" : "Enable"}
                        </button>
                        <button type="button" onClick={() => beginEdit(webhook)} disabled={saving || !!listError || !!eventsLoadError || eventsLoading} className="rounded-[6px] border border-border bg-background px-2.5 py-1.5 text-[11px] hover:bg-muted">Edit</button>
                        <button type="button" onClick={() => { setDeleteId(webhook.id); setModal("delete"); }} disabled={saving || !!listError} className="rounded-[6px] p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive" aria-label={`Retire ${webhook.name}`}><Trash2 className="size-[14px]" /></button>
                        </>}
                      </div>
                      {webhook.direction === "inbound" && webhook.provider === "stripe" && <div className="basis-full"><MerchantStripeWebhookCard webhookId={webhook.id} onChanged={() => void refreshWebhooks()} /></div>}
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

            <button type="button" disabled={saving} onClick={() => { setScreen("list"); setBanner(null); setErrors({}); setTouched({}); setSubmitted(false); }} className="mb-[13px] inline-flex items-center gap-1 bg-transparent p-0 text-[12px] text-primary underline underline-offset-2 hover:opacity-80">
              <ArrowLeft className="size-3.5" /> Back to Webhooks
            </button>

            <h1 className="m-0 text-[25px] font-semibold tracking-[-0.6px]">{editingId ? "Edit webhook" : "Create new webhook"}</h1>
            <p className="mt-[7px] text-[13px] text-muted-foreground">
              Configure a destination or a provider receiver.
            </p>

            <form className="mt-[15px] rounded-[8px] border border-border bg-card px-[13px] pb-[13px] pt-[17px]" onSubmit={(event) => { event.preventDefault(); void saveWebhook(); }}>
              <div className={fieldWidth + " mb-[14px]"}><label className={labelClass} htmlFor="webhook-direction">Direction</label><select id="webhook-direction" className={fieldClass(undefined)} value={form.direction} disabled={!!editingId} onChange={event=>setForm(current=>({...current,direction:event.target.value as WebhookForm["direction"],auth:event.target.value==="inbound"?"hmac":"none",provider:"openai",secret:"",signatureHeader:""}))}><option value="outbound">Outbound — send events</option><option value="inbound">Inbound — receive events</option></select></div>
              <div className={fieldWidth + " mb-[14px]"}>
                <label className={labelClass} htmlFor="webhook-name">Webhook name</label>
                <input id="webhook-name" className={fieldClass(nameError)} placeholder="Send to Slack (Sec-Alerts)" value={form.name} onChange={(event) => updateForm("name", event.target.value)} onBlur={() => touchField("name")} aria-invalid={Boolean(nameError)} aria-describedby={nameError ? "webhook-name-error" : undefined} />
                {nameError && <p id="webhook-name-error" className={errorClass} role="alert"><AlertCircle className="mt-0.5 size-3 shrink-0" /><span>{nameError}</span></p>}
              </div>

              {form.direction === "inbound" ? <>
                <div className={fieldWidth + " mb-[14px]"}><label className={labelClass} htmlFor="webhook-provider">Provider</label><select id="webhook-provider" className={fieldClass(undefined)} disabled={!!editingId} value={form.provider} onChange={event=>setForm(current=>({...current,provider:event.target.value,auth:event.target.value==="cloudflare"?"headers":"hmac",signatureHeader:"",secret:""}))}><option value="openai">OpenAI — Standard Webhooks</option><option value="stripe">Stripe — payments and billing</option><option value="cloudflare">Cloudflare — static header</option><option value="custom">Custom — AgentSam signing or static auth</option></select></div>
                {form.url ? <div className={fieldWidth+" mb-[14px]"}><label className={labelClass} htmlFor="receiver-url">Receiver URL</label><input id="receiver-url" readOnly value={form.url} className={fieldClass(undefined)} onFocus={event=>event.currentTarget.select()}/><button type="button" className="text-xs" onClick={()=>void navigator.clipboard.writeText(form.url).catch(()=>setBanner({tone:"error",message:"Select and copy the URL manually."}))}>Copy URL</button></div> : <p className="mb-3 text-xs text-muted-foreground">Save to generate a unique HTTPS receiver URL.</p>}
                {form.provider==="openai"||form.provider==="stripe" ? <div className={fieldWidth+" mb-[14px]"}><label className={labelClass} htmlFor="provider-secret">{form.provider==="stripe"?"Stripe":"OpenAI"} signing secret</label><input id="provider-secret" type="password" autoComplete="off" className={fieldClass(secretError)} value={form.secret} onChange={event=>updateForm("secret",event.target.value)} placeholder={form.secretConfigured?"Leave blank to keep current secret":"whsec_… (after creating endpoint)"}/>{secretError && <p role="alert" className={errorClass}>{secretError}</p>}<p className="mt-1 text-xs text-muted-foreground">Paste the secret issued by {form.provider==="stripe"?"Stripe":"OpenAI"} after registering this receiver URL. Stored in Vault; never displayed again.</p></div> : <>
                <div className={fieldWidth+" mb-[14px]"}><label className={labelClass} htmlFor="inbound-auth">Authentication method</label><select id="inbound-auth" className={fieldClass(undefined)} disabled={!!editingId||form.provider==="cloudflare"} value={form.auth} onChange={event=>updateForm("auth",event.target.value as AuthMethod)}><option value="hmac">HMAC-SHA256 (AgentSam)</option><option value="headers">Static header</option><option value="bearer">Bearer</option><option value="basic">Basic</option></select></div>
                {form.auth==="headers"&&<div className={fieldWidth+" mb-[14px]"}><label className={labelClass} htmlFor="inbound-header">Header name</label><input id="inbound-header" disabled={!!editingId} value={form.signatureHeader} onChange={event=>updateForm("signatureHeader",event.target.value)} placeholder={form.provider==="cloudflare"?"cf-webhook-auth":"Authorization"} className={fieldClass(undefined)}/></div>}
                {!editingId && <div className={fieldWidth+" mb-[14px]"}><label className={labelClass} htmlFor="inbound-secret">Shared secret (optional)</label><input id="inbound-secret" type="password" autoComplete="off" value={form.secret} onChange={event=>updateForm("secret",event.target.value)} className={fieldClass(secretError)} placeholder="Leave blank to generate"/></div>}
                {editingId && form.secretConfigured && <button type="button" onClick={()=>{setRotateId(editingId);setModal("rotate");}} className="mb-3 rounded-md border border-border px-3 py-1.5 text-xs">Rotate secret</button>}
                </>}
                <div className={fieldWidth+" mb-[14px]"}><label className={labelClass} htmlFor="inbound-events">Allowed event types (optional)</label><input id="inbound-events" className={fieldClass(eventsError)} value={form.inboundEvents} onChange={event=>updateForm("inboundEvents",event.target.value)} placeholder={form.provider==="stripe"?"checkout.session.completed, invoice.paid":form.provider==="openai"?"safety.warning_issued, safety.deactivation_issued":"event.created, event.updated"}/>{eventsError&&<p className={errorClass} role="alert">{eventsError}</p>}<p className="mt-1 text-xs text-muted-foreground">Separate event names with commas. Empty accepts all verified events.</p></div>
                <p className="text-xs text-muted-foreground">Use the provider’s test delivery to verify the receiver. See History for its recorded outcome.</p>
              </> : <>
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
                  {events.length === 0 && <p className="col-span-full text-[11px] text-destructive">The event catalog is unavailable. Refresh destinations before configuring a webhook.</p>}
                </div>
                {eventsError && <p className={errorClass} role="alert"><AlertCircle className="mt-0.5 size-3 shrink-0" /><span>{eventsError}</span></p>}
                <p className="mt-1 text-[10px] text-muted-foreground">Only selected event types are sent to this destination.</p>
              </div>

              <button type="button" onClick={() => void testDelivery()} disabled={!form.url.trim() || saving || !!eventsLoadError || eventsLoading} className="inline-flex h-[27px] items-center gap-1.5 rounded-[5px] border border-border bg-muted/40 px-2 text-[11px] text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50">
                {saving ? <LoaderCircle className="size-3 animate-spin" /> : <RefreshCw className="size-3" />} Test delivery
              </button>
              </>}
            </form>

            <div className="mt-3 flex items-center justify-end gap-2">
              <button type="button" disabled={saving} onClick={() => { setScreen("list"); setBanner(null); setErrors({}); setTouched({}); setSubmitted(false); setAuthMenuOpen(false); }} className="h-[35px] rounded-[7px] px-3 text-[12px] text-muted-foreground hover:bg-muted">Cancel</button>
              <button type="button" onClick={() => void saveWebhook()} disabled={saving || !!eventsLoadError || eventsLoading} className="inline-flex h-[35px] items-center gap-1.5 rounded-[7px] border border-primary bg-primary px-4 text-[12px] font-medium text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50">
                {saving && <LoaderCircle className="size-3 animate-spin" />} Save
              </button>
            </div>
          </>
        )}
      </div>

      {modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/40 p-5" onMouseDown={(event) => { if (event.target === event.currentTarget) closeModal(); }}>
          <div role="dialog" aria-modal="true" className={"max-h-[85vh] w-full overflow-auto rounded-[9px] border border-border bg-card p-5 shadow-xl " + (modal === "history" ? "max-w-[920px]" : "max-w-[560px]")}>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[16px] font-semibold text-foreground">
                {modal === "docs" ? "Webhook documentation" : modal === "support" ? "Contact support" : modal === "history" ? `Delivery history · ${historyWebhook?.name || "Webhook"}` : modal === "rotate" ? "Rotate signing secret" : modal === "secret" ? "New signing secret" : "Retire webhook"}
              </h2>
              <button type="button" onClick={closeModal} className="rounded-md p-1 text-muted-foreground hover:bg-muted" aria-label="Close"><X className="size-4" /></button>
            </div>
            {modal === "docs" && (
              <p className="mt-3 text-[12px] leading-[1.65] text-muted-foreground">
                Outbound: add an HTTPS destination and select events and authentication. Inbound: create a receiver, copy its URL to your provider, configure its signing secret, then send a provider test. OpenAI uses Standard Webhooks; custom HMAC uses AgentSam signing. History records verified events and actual delivery outcomes.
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
                {secretHeader && <p className="text-xs">Header name: <strong>{secretHeader}</strong></p>}
                <p className="text-[12px] leading-[1.65] text-muted-foreground">Copy this value now. AgentSam will not display it again after you close this window.</p>
                <div className="flex gap-2">
                  <input aria-label="New signing secret" readOnly value={rotatedSecret} onFocus={(event) => event.currentTarget.select()} className="min-w-0 flex-1 rounded-[7px] border border-border bg-background px-3 py-2 font-mono text-[11px] text-foreground" />
                  <button type="button" onClick={() => void copyRotatedSecret()} className="h-[36px] rounded-[7px] border border-border bg-background px-3 text-[11px] font-medium hover:bg-muted">Copy</button>
                </div>
              </div>
            )}
            {modal === "history" && (
              <div className="mt-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[12px] text-muted-foreground">Latest recorded deliveries and attempts. Queue acceptance does not confirm receipt.</p>
                  <button type="button" disabled={historyLoading || !historyWebhook} onClick={() => { if (historyWebhook) void refreshHistory(historyWebhook); }} className="inline-flex items-center gap-1 rounded-md border border-border px-3 py-1.5 text-[12px] hover:bg-muted disabled:opacity-50">
                    <RefreshCw className={"size-3.5" + (historyLoading ? " animate-spin" : "")} /> Refresh history
                  </button>
                </div>
                {historyReceipt && (
                  <section role="status" className="mb-3 rounded-lg border border-border bg-muted/40 p-3 text-[12px]">
                    <p className="font-medium">Test delivery receipt</p>
                    <p className="mt-1 break-all font-mono text-[11px] text-muted-foreground">{historyReceipt.id}</p>
                    <p className="mt-1 text-muted-foreground">{historyReceipt.status === "queued" ? "Accepted by queue." : "Existing delivery."} Check its recorded outcome below.</p>
                  </section>
                )}
                {historyError && <div role="alert" className="mb-3 rounded-md border border-destructive/40 p-3 text-[12px] text-destructive">{historyError}{deliveryHistory.length > 0 ? " Showing the last loaded results." : ""}</div>}
                {historyLoading && !deliveryHistory.length ? (
                  <div role="status" className="flex items-center gap-2 py-5 text-[12px] text-muted-foreground"><LoaderCircle className="size-4 animate-spin" /> Loading delivery history…</div>
                ) : historyError && !deliveryHistory.length ? null : deliveryHistory.length === 0 ? (
                  <p className="py-5 text-[12px] text-muted-foreground">No deliveries recorded yet. {historyReceipt ? "Refresh history to check the test." : ""}</p>
                ) : (
                  <div className="overflow-x-auto rounded-md border border-border">
                    <table className="w-full min-w-[530px] border-collapse text-left text-[12px]" aria-label="Webhook delivery history">
                      <thead className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                        <tr><th scope="col" className="px-3 py-2 font-medium">Event / delivery</th><th scope="col" className="px-3 py-2 font-medium">Status</th><th scope="col" className="px-3 py-2 font-medium">HTTP</th><th scope="col" className="px-3 py-2 font-medium">Attempts / time</th></tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {groupDeliveryHistory(deliveryHistory).map(({ delivery, attempts }) => (
                          <tr key={delivery.id} className={historyReceipt?.id === delivery.id ? "bg-primary/5" : undefined}>
                            <td className="min-w-[150px] align-top px-3 py-3">
                              <div className="font-medium">{delivery.event_type}</div>
                              <p className="mt-1 break-all font-mono text-[10px] text-muted-foreground">{delivery.id}</p>
                              {attempts.length > 0 && <details className="mt-2 text-[11px]">
                                <summary className="cursor-pointer text-primary">Inspect {attempts.length} recorded attempt{attempts.length === 1 ? "" : "s"}</summary>
                                {attempts.map(attempt => <div key={attempt.attempt_id} className="mt-2 rounded-md bg-muted/40 p-2">
                                  <p className="font-medium">Attempt {attempt.attempt_number ?? "—"} · {statusLabel(attempt.attempt_status)} · HTTP {attempt.attempt_response_status ?? "—"}</p>
                                  <p className="mt-1 text-muted-foreground">{formatTime(attempt.started_at_unix)}</p>
                                  {(attempt.error_code || attempt.error_message) && <p className="mt-1 break-words text-destructive">{attempt.error_code || attempt.error_message}</p>}
                                  {attempt.response_preview && <pre className="mt-2 max-h-24 overflow-auto whitespace-pre-wrap break-all rounded bg-background p-2 text-[10px] text-muted-foreground">{attempt.response_preview}</pre>}
                                </div>)}
                              </details>}
                            </td>
                            <td className="align-top px-3 py-3">
                              <span className={"inline-flex rounded-full border px-2 py-1 text-[11px] font-medium " + (statusTone(delivery.status) === "error" ? "border-destructive/30 bg-destructive/10 text-destructive" : statusTone(delivery.status) === "success" ? "border-emerald-500/30 bg-emerald-500/10 text-foreground" : statusTone(delivery.status) === "warning" ? "border-amber-500/30 bg-amber-500/10 text-foreground" : "border-border text-muted-foreground")}>{deliveryStatusLabel(delivery.status, delivery.attempt_count)}</span>
                              {(delivery.last_error_code || delivery.last_error_message) && <p className="mt-2 max-w-[140px] break-words text-[10px] text-muted-foreground">{delivery.last_error_code || delivery.last_error_message}</p>}
                            </td>
                            <td className="align-top px-3 py-3 tabular-nums">{delivery.response_status ?? "—"}</td>
                            <td className="align-top px-3 py-3">
                              <div>{delivery.attempt_count} attempt{delivery.attempt_count === 1 ? "" : "s"}</div>
                              <p className="mt-1 text-[10px] text-muted-foreground">{formatTime(delivery.last_attempt_at_unix ?? delivery.created_at_unix)}</p>
                              {delivery.status === "queued" && delivery.attempt_count > 0 && delivery.next_attempt_at_unix && <p className="mt-1 text-[10px] text-muted-foreground">Next attempt: {formatTime(delivery.next_attempt_at_unix)}</p>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={closeModal} className="h-[34px] rounded-[7px] border border-border bg-background px-3 text-[12px] hover:bg-muted">{modal === "secret" ? "Done" : "Close"}</button>
              {modal === "delete" && <button type="button" onClick={() => void confirmDelete()} disabled={saving} className="h-[34px] rounded-[7px] border border-destructive bg-destructive px-3 text-[12px] font-medium text-destructive-foreground hover:opacity-90">Retire webhook</button>}
              {modal === "rotate" && <button type="button" onClick={() => void confirmRotate()} disabled={rotating} className="h-[34px] rounded-[7px] border border-primary bg-primary px-3 text-[12px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50">{rotating ? "Rotating…" : "Rotate signing secret"}</button>}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
