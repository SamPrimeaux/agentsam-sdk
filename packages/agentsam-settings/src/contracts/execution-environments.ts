/** Account-owned execution target/session projections, not an environment-definition store.
 * Capabilities and health are observations; neither is proof of workload authorization.
 */
export type SettingsExecutionTarget = {
  id: string;
  instanceId: string;
  name: string;
  machineName: string;
  provider: string | null;
  substrate: string | null;
  lane: "local" | "remote" | "sandbox" | null;
  adapter: string;
  status: string;
  healthCheckedAt: number | null;
  operations: string[] | null;
  canVerify: boolean;
};

export type SettingsExecutionTargets = {
  targets: SettingsExecutionTarget[];
  capabilityError: string | null;
};

export type SettingsRecordedExecutionSession = {
  id: string;
  connectionId: string;
  status: string;
  surface: string | null;
  spawnLevel: string | null;
  cwd: string | null;
  createdAt: number | null;
  updatedAt: number | null;
  closedAt: number | null;
};

export type SettingsExecutionEnvironmentsHost = {
  listTargets(): Promise<SettingsExecutionTargets>;
  verifyTarget?(target: SettingsExecutionTarget): Promise<{ connectionId: string; checkedAt: number | null }>;
  listSessions(connectionId?: string): Promise<SettingsRecordedExecutionSession[]>;
  /** Close through the owning runtime; resolve only after durable closure and release evidence. */
  stopSession?(session: SettingsRecordedExecutionSession): Promise<void>;
};
