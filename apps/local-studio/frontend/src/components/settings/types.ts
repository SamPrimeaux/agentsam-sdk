export type CloudflareConnection = {
  connection_id: string;
  owner: string;
  cloudflare_account_id: string | null;
  scopes: string[];
  status: string;
  created_at: number | null;
  updated_at: number | null;
  expires_at: number | null;
};

export type CloudflareCapabilityOption = {
  id: string;
  label: string;
  scopes: string[];
  granted: boolean;
  access_mode: "read_only" | "read_write";
};

export type OAuthConnectionRecord = {
  provider: "cloudflare";
  plugin_key: string;
  display_name: string;
  kind: "oauth";
  status: "connected" | "not_configured";
  available: boolean;
  client_status: string;
  callback_path: string;
  connection: CloudflareConnection | null;
  capabilities?: CloudflareCapabilityOption[];
  plugin: {
    id: string;
    plugin_key: string;
    setup_status: string;
    health_status: "unknown" | "healthy" | "degraded" | "unhealthy" | "unreachable" | "auth_error" | "disabled";
    health_strategy: string;
    last_health_at: number | null;
    last_healthy_at: number | null;
    consecutive_failures: number;
    avg_latency_ms: number | null;
    last_error_code: string | null;
  } | null;
};

export type VaultSecret = {
  kind?: string;
  id: string;
  vault_item_id: string;
  name: string;
  type: string;
  service: string;
  description: string | null;
  expires_at: number | null;
  last_used_at: number | null;
  usage_count: number;
  created_at: number;
  updated_at: number;
  last4: string | null;
  crypto_format?: string | null;
  is_default_connection?: boolean;
  validation_status?: "connected" | "auth_error" | "degraded" | null;
  validated_at?: number | null;
  last_validation_error?: string | null;
};
