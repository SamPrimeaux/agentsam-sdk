import type { WorkflowActionCatalog, WorkflowGraph, WorkflowRunSummary, WorkflowStudioHost } from "@inneranimalmedia/agentsam-workbench/workflows";
import { WORK_PROJECT_LIFECYCLE, WORK_PROJECT_TYPES, type WorkProjectLifecycle } from "./project-types";
export * from "./project-types";

export type WorkSurfaceId =
  | "calendar"
  | "tickets"
  | "mail"
  | "artifacts"
  | "artifact-tickets"
  | "projects"
  | "project-detail"
  | "workflows";

export type WorkNavId =
  | "calendar"
  | "tickets"
  | "mail"
  | "projects"
  | "artifacts"
  | "workflows"
  | "r2"
  | "google-drive"
  | "shared-drives"
  | "local-folder"
  | "shared-with-me"
  | "recent"
  | "starred"
  | "trash";

export type WorkNavItem = {
  id: WorkNavId;
  label: string;
  href: string;
  group?: "work" | "files";
};

export type WorkThemeTokens = {
  canvas: string;
  panel: string;
  panelSubtle: string;
  text: string;
  muted: string;
  border: string;
  accent: string;
  accentSoft: string;
  navActive: string;
  danger: string;
  success: string;
  warning: string;
  radius: string;
};

export const WORK_THEME_CSS_VARS: Record<keyof WorkThemeTokens, string> = {
  canvas: "--agentsam-work-canvas",
  panel: "--agentsam-work-panel",
  panelSubtle: "--agentsam-work-panel-subtle",
  text: "--agentsam-work-text",
  muted: "--agentsam-work-muted",
  border: "--agentsam-work-border",
  accent: "--agentsam-work-accent",
  accentSoft: "--agentsam-work-accent-soft",
  navActive: "--agentsam-work-nav-active",
  danger: "--agentsam-work-danger",
  success: "--agentsam-work-success",
  warning: "--agentsam-work-warning",
  radius: "--agentsam-work-radius",
};

export type WorkTicketStatus =
  | "backlog"
  | "active"
  | "blocked"
  | "in_review"
  | "shipped"
  | "abandoned";

/** Free-form ticket lane (platform, collaborate, dashboard, worker, ...). */
export type WorkTicketSurface = string;

export type WorkTicket = {
  id: string;
  title: string;
  description?: string | null;
  status: WorkTicketStatus;
  priority?: string | null;
  project?: string | null;
  clientId?: string | null;
  tags: string[];
  blockedBy: string[];
  blocks: string[];
  surface: WorkTicketSurface;
  statusReason?: string | null;
  parentId?: string | null;
  /** ISO-8601 timestamps. */
  startAt?: string | null;
  dueAt?: string | null;
  closedAt?: string | null;
  estimatedMinutes?: number | null;
  percentComplete?: number;
  ownerKind?: string;
  ownerRef?: string | null;
  createdAt?: number;
  /** Epoch seconds. */
  updatedAt: number;
};

export type WorkTicketInput = Partial<Omit<WorkTicket, "id" | "updatedAt" | "createdAt" | "closedAt">>;

export type WorkArtifactCreateKind = "docs" | "slides" | "sheets" | "design" | "data" | "whiteboard";

export type WorkArtifact = {
  id: string;
  name: string;
  kind: "image" | "video" | "audio" | "model" | "document" | "code" | "archive" | "other" | "design" | "website" | "product" | "presentation" | "spreadsheet" | "note" | "folder";
  source: "artifacts" | "r2" | "google-drive" | "shared-drives" | "local" | "cf_images" | "stream";
  /** Only an explicit, account-owned project association; never guessed from filenames. */
  projectId?: string | null;
  /** Storage view flags are provider-derived; absent flags must not imply availability. */
  updatedAt?: number | null;
  starred?: boolean;
  shared?: boolean;
  deleted?: boolean;
  preview?: string | null;
  /** Authorized open target (or verified public URL); never an unscoped R2 key. */
  open?: string | null;
  resourceType?: string | null;
  /** Provider-native artifact type used to reopen specialist editors without guessing from filenames. */
  artifactType?: string | null;
  sourceLabel?: string | null;
  mime?: string | null;
  sizeLabel?: string | null;
  updatedLabel?: string | null;
  /** Provider-stable identity — never conflate assets by filename alone. */
  providerId?: string | null;
  durationMs?: number | null;
  r2Bucket?: string | null;
  r2Key?: string | null;
  cloudflareImageId?: string | null;
  cloudflareStreamUid?: string | null;
};

export type WorkProjectStatus = WorkProjectLifecycle;
export const WORK_PROJECT_STATUSES: WorkProjectStatus[] = [...WORK_PROJECT_LIFECYCLE];

export type WorkProjectContextFile = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "file" | "image";
  accountId: string;
  source: { type: "remote"; attachmentId: string };
  lifetime: "project";
};

/** A provider-owned resource (worker, D1, R2, repo…) linked to a project by its real id. */
export type WorkProjectResource = { provider: string; resourceType: string; resourceId: string };

export type WorkProject = {
  id: string;
  name: string;
  /** Canonical account owner; null means ownership is not yet verified. */
  accountId?: string | null;
  /** Explicitly selected, account-owned remote attachments that belong to this project. */
  contextFiles?: WorkProjectContextFile[];
  description?: string;
  projectType?: string;
  /** Type-defined phase id from the project-type manifest. */
  phase?: string;
  status: WorkProjectStatus;
  progress: number;
  coverImageUrl?: string | null;
  initials: string;
  /** Optional per-project tint; never baked in. Unset means the host theme accent applies. */
  accent?: string;
  githubRepo?: string | null;
  branch?: string | null;
  objective?: string | null;
  clientName?: string | null;
  domain?: string | null;
  launchDate?: string | null;
  /** Type-specific fields from the manifest (details_json). */
  details?: Record<string, string | number | null>;
  resources?: WorkProjectResource[];
  tags?: string[];
  starred?: boolean;
  openTasks: number;
  totalTasks?: number;
  /** Actual logged minutes. Never populated from ticket effort estimates. */
  trackedMinutes: number;
  /** Estimated effort from linked ticket estimates (not a time entry). */
  estimatedMinutes?: number;
  updatedAt?: string | null;
};

/** Installed application entrypoints for an existing Work project. Host-owned, not a second project registry. */
export type WorkProjectApp = { id: string; label: string; description: string; href: string };

export type WorkProjectInput = Partial<
  Pick<
    WorkProject,
    | "name"
    | "description"
    | "projectType"
    | "status"
    | "progress"
    | "coverImageUrl"
    | "githubRepo"
    | "branch"
    | "objective"
    | "clientName"
    | "domain"
    | "launchDate"
    | "phase"
    | "details"
    | "resources"
    | "tags"
    | "starred"
  >
>;

export type WorkMailAddress = {
  id: string;
  address: string;
  displayName?: string | null;
  provider?: string | null;
  status: string;
  canSend: boolean;
  canReceive: boolean;
  agentId?: string | null;
};


export type WorkCloudflareEmailDomain = {
  zoneId: string;
  domain: string;
  mxState: "cloudflare" | "external" | "none" | "unknown";
  mxRecords: string[];
  canSend: boolean;
  canReceive: boolean;
  verificationStatus: string;
};

export type WorkCloudflareEmailOverview = {
  connection: {
    status: "connected" | "needs_scope" | "disconnected";
    accountId?: string;
    accountLabel?: string;
    missingScopes: string[];
    capabilities?: string[];
  };
  domains: WorkCloudflareEmailDomain[];
};

export type WorkCloudflareEmailDestination = {
  id: string;
  email: string;
  verified: boolean;
  created?: string | null;
};

export type WorkCloudflareEmailRule = {
  id: string;
  name: string;
  enabled: boolean;
  source: string;
  priority: number;
  matcher?: { type?: string; field?: string; value?: string } | null;
  action?: { type?: "forward" | "worker" | "drop"; value?: string[] } | null;
};

export type WorkCloudflareEmailDnsIssue = {
  code: string;
  message?: string;
  existing?: { name?: string; type?: string; content?: string; priority?: number };
  missing?: { name?: string; type?: string; content?: string; priority?: number };
  multiple?: Array<{ name?: string; type?: string; content?: string; priority?: number }>;
};

export type WorkCloudflareEmailSendingPreview = {
  records: Array<{ name?: string; type?: string; content?: string; priority?: number; ttl?: number }>;
  errors: WorkCloudflareEmailDnsIssue[];
};

export type WorkCloudflareEmailDnsRecord = {
  name: string;
  type: string;
  content: string;
  priority?: number;
  ttl?: number;
};

export type WorkCloudflareEmailActivityEvent = {
  datetime: string;
  from?: string;
  to?: string;
  subject?: string;
  status?: string;
  action?: string;
  ruleMatched?: string;
  messageId?: string;
  errorDetail?: string;
  dkim?: string | boolean;
  dmarc?: string | boolean;
  spf?: string | boolean;
  isSpam?: boolean;
};

export type WorkCloudflareEmailDomainDetail = {
  domain: {
    zoneId: string;
    domain: string;
    domainId?: string | null;
    providerId?: string | null;
    canSend?: boolean;
    canReceive?: boolean;
    verificationStatus?: string;
  };
  routing: { enabled: boolean; status: string; supportSubaddress: boolean };
  mx: { state: "cloudflare" | "external" | "none" | "unknown"; records: string[] };
  bounceMxRecords: string[];
  sending: { enabled: boolean; name: string; dkimSelector?: string; returnPathDomain?: string; previewEnabled?: boolean };
  sendingDomains: Array<{ name: string; enabled: boolean; dkimSelector?: string; returnPathDomain?: string; previewEnabled?: boolean }>;
  rules: WorkCloudflareEmailRule[];
  destinations: WorkCloudflareEmailDestination[];
  routingDnsRecords?: WorkCloudflareEmailDnsRecord[];
};

export type WorkMailAttachment = {
  id: string;
  filename: string;
  contentType?: string;
  size?: number;
  contentId?: string;
  disposition?: string;
};

export type WorkMailMessage = {
  id: string;
  threadId?: string;
  externalMessageId?: string;
  from: string;
  to: string;
  subject: string;
  preview: string;
  body?: string;
  receivedLabel: string;
  unread?: boolean;
  starred?: boolean;
  archived?: boolean;
  direction?: "inbound" | "outbound";
  provider?: string;
  hasAttachments?: boolean;
  createdAt?: string;
  status?: string;
  attachments?: WorkMailAttachment[];
};

export type WorkMailThread = {
  id: string;
  subject: string;
  messages: WorkMailMessage[];
};

export type WorkWorkflowLifecycle = "draft" | "active" | "disabled" | "retired";
export type WorkWorkflowScope = "platform" | "account";
export type WorkWorkflowRunStatus = "queued" | "running" | "waiting" | "paused" | "pausing" | "completed" | "failed" | "cancelled" | "timed_out";

/** Read model for the Work library; the host maps its authoritative workflow record into this shape. */
export type WorkWorkflowSummary = {
  id: string;
  workflowKey: string;
  revision: number;
  scopeType: WorkWorkflowScope;
  projectId?: string | null;
  displayName: string;
  description?: string | null;
  lifecycle: WorkWorkflowLifecycle;
  nodeCount?: number | null;
  edgeCount?: number | null;
  runCount?: number | null;
  successCount?: number | null;
  failCount?: number | null;
  updatedAt?: number | null;
  latestRun?: {
    id: string;
    status: WorkWorkflowRunStatus;
    triggerKind?: string | null;
    createdAt?: number | null;
    durationMs?: number | null;
  } | null;
};

export type WorkMailConnection = {
  id: string;
  provider: string;
  label: string;
  kind: "mailbox" | "infrastructure";
  status: "connected" | "ready" | "disconnected" | "needs_scope";
  accountLabel?: string | null;
  capabilities?: string[];
  description?: string | null;
};

export type WorkEmailOperationsRange = "1h" | "24h" | "7d" | "30d";

export type WorkEmailOperationsProvider = {
  id: string;
  provider: string;
  domain: string;
  status: string;
  verificationStatus: string;
  canSend: boolean;
  canReceive: boolean;
  addressCount: number;
};

export type WorkEmailOperationsEvent = {
  id: string;
  emailId?: string | null;
  provider: string;
  eventType: string;
  recipient?: string | null;
  to?: string | null;
  subject?: string | null;
  occurredAt?: string | null;
};

export type WorkEmailQueueJob = {
  id: string;
  kind: string;
  status: string;
  attempt: number;
  maxAttempts: number;
  createdAt: number;
  emailId?: string | null;
  subject?: string | null;
  provider?: string | null;
  errorCode?: string | null;
  canRetry: boolean;
};

export type WorkEmailOperationsSnapshot = {
  range: WorkEmailOperationsRange;
  totals: {
    sent: number;
    received: number;
    failed: number;
    queued: number;
    unknown: number;
  };
  queue: {
    queued: number;
    claimed: number;
    running: number;
    retryScheduled: number;
    failed: number;
    deadLetter: number;
  };
  providers: WorkEmailOperationsProvider[];
  events: WorkEmailOperationsEvent[];
  jobs: WorkEmailQueueJob[];
};

export type WorkEventType =
  | "meeting"
  | "deadline"
  | "reminder"
  | "task"
  | "client_call"
  | "personal"
  | "travel"
  | "other";

export const WORK_EVENT_TYPES: WorkEventType[] = [
  "meeting",
  "deadline",
  "reminder",
  "task",
  "client_call",
  "personal",
  "travel",
  "other",
];

export type WorkCalendarEvent = {
  id: string;
  title: string;
  description?: string | null;
  location?: string | null;
  type: WorkEventType;
  /** ISO-8601 (UTC). */
  start: string;
  end: string;
  allDay?: boolean;
  status?: "scheduled" | "completed" | "cancelled" | "rescheduled";
  color?: string | null;
  priority?: "low" | "normal" | "high" | "urgent";
  projectId?: string | null;
  clientId?: string | null;
  /** "primary" = created here and editable; anything else is synced from a provider. */
  source?: string;
  readOnly?: boolean;
};

export type WorkEventInput = Partial<
  Pick<
    WorkCalendarEvent,
    "title" | "description" | "location" | "type" | "start" | "end" | "allDay" | "status" | "color" | "priority" | "projectId" | "clientId"
  >
>;

export type WorkEntityCapabilities = { create: boolean; update: boolean; delete: boolean };

/** Hosts advertise what they can do; surfaces hide controls instead of rendering dead buttons. */
export type WorkCapabilities = {
  tickets: WorkEntityCapabilities;
  projects: WorkEntityCapabilities;
  calendar: WorkEntityCapabilities;
  googleCalendar?: boolean;
};

export type WorkSnapshot = {
  fixtureName: string;
  nav: WorkNavItem[];
  tickets: WorkTicket[];
  artifacts: WorkArtifact[];
  projects: WorkProject[];
  mail: WorkMailMessage[];
  mailConnections?: WorkMailConnection[];
  mailAddresses?: WorkMailAddress[];
  activeMailConnectionId?: string | null;
  calendar: WorkCalendarEvent[];
  /** Optional workflow library projection; omitted when the host does not provide it. */
  workflows?: WorkWorkflowSummary[];
  /** Where this data lives: the hosted account, or the local on-device store. */
  source?: "hosted" | "local";
  capabilities?: WorkCapabilities;
  currentProjectId: string;
  ticketAnalytics: {
    completionRate: number;
    avgCycleDays: number;
    oldestActiveDays: number;
  };
};

export type WorkSnapshotRequest = {
  surface?: WorkSurfaceId;
  mailConnectionId?: string;
  /** Calendar window (ISO-8601). */
  from?: string;
  to?: string;
};

/** Account-owned conversation metadata exposed to Work project surfaces. */
export type WorkProjectChat = {
  id: string;
  title: string;
  updatedAt: number;
  messageCount: number;
  starred: boolean;
};

export type WorkProjectInsights = {
  projectId: string;
  costs: { currency: string; recordedTotal: number; lineItems: number } | null;
  rules: { id: string; title: string; version: number; updatedAt: string } | null;
  costsConnected: boolean;
  rulesConnected: boolean;
  measurements?: {
    projectId: string;
    measured: { hours: number; seconds: number; entries: number; available: boolean; excludedEntries: number; basis: string };
    activeTimer: { id: string; startedAt: number; label: string } | null;
    costs: { currency: string; recordedTotal: number; lineItems: number; apiTokens: number } | null;
    legacy: { hours: number; cost: number; tokens: number; status: string } | null;
  } | null;
  connections?: { type: string; name: string; configured: boolean; verification: string }[];
};
export type WorkflowProjectHost = {
  list: (projectId: string, accountId: string) => Promise<WorkWorkflowSummary[]>;
  create: (projectId: string, accountId: string, projectName: string) => Promise<WorkflowGraph>;
  load: (workflowId: string, projectId: string, accountId: string) => Promise<WorkflowGraph>;
  editor: (accountId: string) => WorkflowStudioHost;
  actionCatalog?: (accountId: string) => Promise<WorkflowActionCatalog>;
  run: (graph: WorkflowGraph, accountId: string) => Promise<WorkflowRunSummary>;
};

export interface WorkHost {
  snapshot(request?: WorkSnapshotRequest): Promise<WorkSnapshot>;
  /** Project-scoped workflow canvas, backed by the account-owned workflow API. */
  workflowProjects?: WorkflowProjectHost;
  /** Open an artifact in a host-owned editor/provider; the package never invents download URLs. */
  openArtifact?(artifact: WorkArtifact): void | Promise<void>;
  /** Host-owned workflow actions. No route, storage provider, or execution service is assumed. */
  createWorkflowDraft?(): Promise<WorkWorkflowSummary>;
  /** Open the selected workflow in the host's existing workspace/Side Stage. */
  openWorkflow?(workflow: WorkWorkflowSummary): void | Promise<void>;
  runWorkflow?(workflow: WorkWorkflowSummary): Promise<void>;
  /** Optional verified D1 insights, account-scoped by the server. */
  projectInsights?(projectId: string): Promise<WorkProjectInsights>;
  projectTimer?(projectId: string, action: "start" | "stop", timerId?: string): Promise<{
    measurements: NonNullable<WorkProjectInsights["measurements"]>; metricsPersisted: boolean
  }>;
  /** Resolve project-aware installed applications without redefining project identity. */
  projectApps?(project: WorkProject): WorkProjectApp[];
  listProjectChats?(projectId: string): Promise<WorkProjectChat[]>;
  listAssignableChats?(): Promise<(WorkProjectChat & { workProjectId?: string })[]>;
  assignProjectChat?(chatId: string, projectId: string | null): Promise<void>;
  /** Create a project-linked chat and seed its first turn with explicitly attached project files. */
  createProjectChat?(projectId: string, initialMessage?: string, contextFiles?: WorkProjectContextFile[]): Promise<string>;
  /** Upload selected project files to account-scoped R2 and register them in D1. */
  stageProjectContextFiles?(projectId: string, files: File[], accountId: string): Promise<WorkProjectContextFile[]>;
  /** Detach files from a project while preserving references held by existing chats. */
  removeProjectContextFiles?(projectId: string, files: WorkProjectContextFile[], accountId: string): Promise<void>;
  /** Download an explicitly attached project file from account-scoped remote storage. */
  downloadProjectContextFile?(file: WorkProjectContextFile): Promise<void>;
  refresh?(): Promise<void>;
  createTicket?(input: WorkTicketInput & { title: string }): Promise<WorkTicket>;
  updateTicket?(id: string, patch: WorkTicketInput): Promise<WorkTicket>;
  deleteTicket?(id: string): Promise<void>;
  createProject?(input: WorkProjectInput & { name: string }): Promise<WorkProject>;
  updateProject?(id: string, patch: WorkProjectInput): Promise<WorkProject>;
  /** Default archives; `hard` removes the project permanently. */
  deleteProject?(id: string, options?: { hard?: boolean }): Promise<void>;
  createEvent?(input: WorkEventInput & { title: string; start: string }): Promise<WorkCalendarEvent>;
  updateEvent?(id: string, patch: WorkEventInput): Promise<WorkCalendarEvent>;
  deleteEvent?(id: string): Promise<void>;
  archiveMail?(id: string, connectionId?: string): Promise<void>;
  starMail?(id: string, starred: boolean, connectionId?: string): Promise<void>;
  connectMail?(provider?: string): Promise<void>;
  disconnectMail?(connectionId?: string): Promise<void>;
  sendMail?(input: { addressId?: string; to: string; subject: string; body: string; threadId?: string; inReplyTo?: string }, connectionId?: string): Promise<void>;
  getMailThread?(threadId: string): Promise<WorkMailThread>;
  selectMailConnection?(connectionId: string): Promise<void> | void;
  openMailConnections?(): Promise<void> | void;
  /** Open the account-owned Email Operations control plane; mailbox UI never manages DNS/provider infrastructure. */
  openEmailOperations?(): Promise<void> | void;
}

export type WorkNavigate = (href: string) => void;
