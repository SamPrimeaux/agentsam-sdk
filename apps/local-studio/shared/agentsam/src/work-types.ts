import type { AgentMessage, AgentRole, AgentRunMode } from "@inneranimalmedia/agentsam-contracts";

export type Role = Exclude<AgentRole, "tool">;

export type ChatMessage = Omit<AgentMessage, "role"> & { role: Role };

export type ArtifactKind = "code" | "preview" | "deploy" | "log" | "bundle";

export type ArtifactOrigin = "chat" | "editor" | "terminal" | "seed" | "deploy";

export type Artifact = {
  id: string;
  path: string;
  language: string;
  content: string;
  updatedAt: number;
  kind?: ArtifactKind;
  origin?: ArtifactOrigin;
  title?: string;
  url?: string;
  chatId?: string;
};

export type GitRemote = { name: string; url: string };

export type GitCommit = {
  id: string;
  message: string;
  at: number;
  paths: string[];
};

export type GitState = {
  initialized: boolean;
  branch: string;
  remotes: GitRemote[];
  commits: GitCommit[];
  staged: string[];
  snapshots: Record<string, Record<string, string>>;
};

export type DeployTarget = {
  githubOwner: string;
  githubRepo: string;
  githubBranch: string;
  cloudflareAccountId: string;
  cloudflareProject: string;
  lastGithubUrl?: string;
  lastGithubAt?: number;
  lastCloudflareUrl?: string;
  lastCloudflareAt?: number;
};

export type Project = {
  id: string;
  name: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  /** scratch = browser virtual; filesystem = an optional IDE view over a paired machine path */
  kind?: "scratch" | "filesystem";
  /** Optional initial directory for the IDE view; never a daemon or PTY permission boundary */
  workspaceRoot?: string | null;
  /** Native agentsamd machine runtime endpoint (default http://127.0.0.1:18765) */
  runtimeBaseUrl?: string | null;
  /** Legacy project association metadata; agentsamd does not require workspace registration */
  workspaceId?: string | null;
  /** Legacy field name for the paired agentsamd machine token — not AGENTSAM_API_KEY */
  runtimeCapability?: string | null;
  files: Artifact[];
  dirs: string[];
  git: GitState;
  deploy: DeployTarget;
  cwd: string;
  pinned?: boolean;
};

/** Editor buffer metadata for filesystem documents (not stored as file authority). */
export type WorkspaceFileDocumentMeta = {
  path: string;
  version: string;
  mtime: number;
  dirty?: boolean;
  conflict?: boolean;
  saving?: boolean;
  readOnly?: boolean;
};

export type Chat = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
  messages: ChatMessage[];
  files: Artifact[];
  projectId: string;
  /** Optional association to a Work project; does NOT change the Studio workspace. */
  workProjectId?: string;
};

export type SideKind = "chat" | "browser" | "files" | "terminal" | "artifacts" | "deploy" | "app" | "media" | "goal" | "database" | "apps" | "newtab" | "item" | "design" | "data" | "plugin" | "companion" | "document-preview";

export type WorkGoal = {
  id: string;
  chatId: string;
  title: string;
  preview: string;
  status: "active" | "paused";
  startedAt: number;
  updatedAt: number;
};

/** What an in-tab item view shows. Opening one never navigates the page; the tab itself becomes the item. */
export type SideItem =
  | { type: "app"; key: string }
  | { type: "plugin"; pluginId: string; pluginKey: string }
  | { type: "settings"; unit: string; view?: string };

export type SideTab = {
  id: string;
  kind: SideKind;
  /** Icon image for tabs that take on an item's identity (app or plugin logo). */
  icon?: string | null;
  /** Present when kind is "item". */
  item?: SideItem | null;
  pluginId?: string;
  stageId?: string;
  title: string;
  ephemeral: boolean;
  messages: ChatMessage[];
  parentChatId: string | null;
  keptChatId: string | null;
  url: string;
  /** Changes only when an external launcher requests a fresh load in a reused singleton stage tab. */
  launchKey?: string;
  srcdoc: string | null;
  fileId: string | null;
  /** Account-local chat attachment; resolved by Files via the signed-in user's storage. */
  attachedResource?: {
    source: { type: 'blob'; blobId: string } | { type: 'remote'; attachmentId: string; accountId: string };
    name: string; mimeType: string; size: number; kind: 'image' | 'file';
    /** Path inside an archive attachment to open first. */
    entry?: string;
  } | null;
  /** Presentation belongs to the tab, including when the native viewport is hidden. */
  browserUi?: { mode?: 'explore' | 'build'; previewOpen?: boolean; buildRequested?: boolean };
  /** In-app browser history stack (URLs only; srcdoc previews skip history). */
  history: string[];
  historyIndex: number;
  /** Co-worker chats report a brief into the lead chat when a reply finishes. */
  reportToLead: boolean;
};

export type ChatTarget = { kind: "chat"; id: string } | { kind: "side"; id: string };

export type NavView = "chats" | "projects" | "artifacts";

export type OfflineQueuedSend = {
  id: string;
  targetId: string;
  targetKind: "chat" | "side";
  text: string;
  noteId: string;
  runMode?: AgentRunMode;
  createdAt: number;
};

export type ShellEffect =
  | { type: "clear" }
  | { type: "open-file"; path: string }
  | { type: "open-browser"; url?: string; srcdoc?: string; title?: string }
  | { type: "vibe"; prompt: string }
  | { type: "github-push"; message: string }
  | { type: "cloudflare-deploy" }
  | { type: "cloudflare-whoami" }
  | { type: "download-zip" }
  | { type: "set-secret"; key: "githubToken" | "cloudflareToken"; value: string };
