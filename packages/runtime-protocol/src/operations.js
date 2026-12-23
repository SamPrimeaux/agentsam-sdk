// Generated from packages/agentsam-contracts/schemas/runtime-operations.v1.json. Run node scripts/generate-runtime-operations.mjs.

export const RUNTIME_HEALTH_OPERATIONS = Object.freeze([
  "runtime.health",
  "runtime.verify",
]);

export const RUNTIME_TERMINAL_OPERATIONS = Object.freeze([
  "terminal.execute",
]);

export const RUNTIME_FILESYSTEM_OPERATIONS = Object.freeze([
  "filesystem.capabilities",
  "filesystem.list",
  "filesystem.search",
  "filesystem.stat",
  "filesystem.hash",
  "filesystem.preview",
  "filesystem.read",
  "filesystem.write",
  "filesystem.create",
  "filesystem.patch",
  "filesystem.rename",
  "filesystem.remove",
  "filesystem.mkdir",
]);

export const RUNTIME_PROCESS_OPERATIONS = Object.freeze([
  "process.list",
  "process.kill",
]);

export const RUNTIME_GIT_OPERATIONS = Object.freeze([
  "git.discover",
  "git.execute",
  "git.inspect",
  "git.status",
  "git.diff",
  "git.log",
  "git.resolve",
  "git.refs",
  "git.branches",
  "git.worktrees",
  "git.show",
  "git.tree",
  "git.object",
  "git.index",
  "git.reflog",
  "git.blame",
]);

export const RUNTIME_CONTAINER_OPERATIONS = Object.freeze([
  "container.list",
  "container.inspect",
  "container.create",
  "container.start",
  "container.stop",
  "container.connect",
  "container.delete",
  "container.logs",
]);

export const RUNTIME_PTY_OPERATIONS = Object.freeze([
  "terminal.sessions.list",
  "terminal.sessions.get",
  "terminal.sessions.create",
  "terminal.sessions.input",
  "terminal.sessions.output",
  "terminal.sessions.signal",
  "terminal.sessions.close",
]);

export const RUNTIME_MACHINE_OPERATIONS = Object.freeze([
  ...RUNTIME_FILESYSTEM_OPERATIONS,
  ...RUNTIME_PROCESS_OPERATIONS,
  ...RUNTIME_GIT_OPERATIONS,
]);

export const RUNTIME_OPERATION_IDS = Object.freeze([
  ...RUNTIME_HEALTH_OPERATIONS,
  ...RUNTIME_TERMINAL_OPERATIONS,
  ...RUNTIME_MACHINE_OPERATIONS,
  ...RUNTIME_PTY_OPERATIONS,
  ...RUNTIME_CONTAINER_OPERATIONS,
]);

export const RUNTIME_OPERATION_ID_SET = new Set(RUNTIME_OPERATION_IDS);

export const RUNTIME_PROVIDER_OPERATION_ALIASES = Object.freeze([
  "runtime.exec",
  "terminal.exec",
  "container.exec",
]);

const READ_ONLY_OPERATIONS = new Set([
  "runtime.health",
  "runtime.verify",
  "filesystem.capabilities",
  "filesystem.list",
  "filesystem.search",
  "filesystem.stat",
  "filesystem.hash",
  "filesystem.preview",
  "filesystem.read",
  "process.list",
  "git.discover",
  "git.inspect",
  "git.status",
  "git.diff",
  "git.log",
  "git.resolve",
  "git.refs",
  "git.branches",
  "git.worktrees",
  "git.show",
  "git.tree",
  "git.object",
  "git.index",
  "git.reflog",
  "git.blame",
  "terminal.sessions.list",
  "terminal.sessions.get",
  "terminal.sessions.output",
  "container.list",
  "container.inspect",
  "container.logs",
]);

// Unknown operations fail closed as writes.
export function runtimeOperationEffect(operation) {
  return READ_ONLY_OPERATIONS.has(operation) ? 'read' : 'write';
}
