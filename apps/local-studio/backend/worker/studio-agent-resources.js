/**
 * Per-agent environment and vault, on existing canonical storage (no new tables):
 *  - environment: agentsam_subagent_profile.config_json.environment, optionally
 *    pointing at an account-owned terminal_instances row.
 *  - vault: a user_secrets container row named by the profile's default_vault_id;
 *    member secrets point back to it through user_secrets.vault_id.
 */
const response = (body, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const fail = (error, status) => response({ ok: false, error }, status);

/** Marks a user_secrets row as a vault container so key lists never treat it as a secret. */
export const VAULT_RECORD_SQL_FILTER = `ifnull(metadata_json,'') NOT LIKE '%"record":"agent_vault"%'`;

const NETWORK = ["none", "restricted", "full"];
const repoPattern = /^(https:\/\/[^\s@]+|[\w.-]+\/[\w.-]+)$/;
const hostPattern = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const variablePattern = /^[A-Z_][A-Z0-9_]{0,63}$/;
const secretName = /(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|CREDENTIAL|API_?KEY)/;

const parse = (value) => { try { return JSON.parse(value || "{}") || {}; } catch { return {}; } };
const list = (value, max, test) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max) return null;
  const items = value.map((item) => String(item).trim()).filter(Boolean);
  return items.every(test) ? items : null;
};

function validateEnvironment(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "environment_invalid" };
  const instanceId = String(body.instanceId || "").trim();
  const workdir = String(body.workdir || "").trim();
  const setupScript = String(body.setupScript || "").replace(/\r\n/g, "\n");
  const network = String(body.network || "restricted");
  const repositories = list(body.repositories, 20, (item) => item.length <= 300 && repoPattern.test(item));
  const allowedHosts = list(body.allowedHosts, 100, (item) => hostPattern.test(item));
  if (workdir.length > 400 || (workdir && !workdir.startsWith("/"))) return { error: "workdir_must_be_absolute" };
  if (setupScript.length > 16000) return { error: "setup_script_too_long" };
  if (!NETWORK.includes(network)) return { error: "network_invalid" };
  if (!repositories) return { error: "repository_invalid" };
  if (!allowedHosts) return { error: "allowed_host_invalid" };
  const raw = body.variables ?? {};
  if (typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length > 50) return { error: "variables_invalid" };
  const variables = {};
  for (const [name, value] of Object.entries(raw)) {
    if (!variablePattern.test(name) || typeof value !== "string" || value.length > 2000) return { error: "variables_invalid" };
    // Plain variables are readable. Secrets belong in the agent's vault.
    if (secretName.test(name)) return { error: "secret_belongs_in_vault" };
    variables[name] = value;
  }
  return { value: { instanceId: instanceId || null, workdir, setupScript, network, repositories, allowedHosts, variables } };
}

async function environment(request, env, accountId, agent) {
  const config = parse(agent.config_json);
  if (request.method === "GET") {
    const instances = (await env.DB.prepare(
      "SELECT id,name,provider,substrate,status FROM terminal_instances WHERE account_id=? AND status!='deleting' ORDER BY name LIMIT 100",
    ).bind(accountId).all()).results || [];
    return response({ ok: true, environment: config.environment || null, instances });
  }
  if (request.method !== "PUT") return fail("method_not_allowed", 405);
  const { value, error } = validateEnvironment(await request.json().catch(() => null));
  if (error) return fail(error, 400);
  if (value.instanceId) {
    const owned = await env.DB.prepare("SELECT id FROM terminal_instances WHERE id=? AND account_id=?")
      .bind(value.instanceId, accountId).first();
    if (!owned) return fail("instance_not_found", 404);
  }
  const saved = { id: config.environment?.id || "env_" + crypto.randomUUID().replace(/-/g, ""), ...value };
  await env.DB.prepare(
    `UPDATE agentsam_subagent_profile SET config_json=json_set(config_json,'$.environment',json(?)),
     revision=revision+1,updated_at=unixepoch() WHERE id=? AND account_id=?`,
  ).bind(JSON.stringify(saved), agent.id, accountId).run();
  return response({ ok: true, environment: saved });
}

// Secrets the platform manages for itself are never offered to an agent vault.
const attachable = `s.account_id=? AND s.is_active=1 AND ${VAULT_RECORD_SQL_FILTER.replace("metadata_json", "s.metadata_json")}
  AND ifnull(s.metadata_json,'') NOT LIKE '%"internal":true%' AND ifnull(r.metadata_json,'') NOT LIKE '%"internal":true%'`;

async function vaultView(env, accountId, vaultId) {
  if (!vaultId) return { vault: null, secrets: [], available: [] };
  const vault = await env.DB.prepare(
    "SELECT id,secret_name AS name FROM user_secrets WHERE id=? AND account_id=? AND is_active=1",
  ).bind(vaultId, accountId).first();
  if (!vault) return { vault: null, secrets: [], available: [] };
  const rows = (await env.DB.prepare(
    `SELECT s.id,s.secret_name AS name,s.service_name AS service,s.vault_id FROM user_secrets s
     LEFT JOIN agentsam_service_registry r ON r.service_name=s.service_name
     WHERE ${attachable} AND (s.vault_id IS NULL OR s.vault_id=?) ORDER BY s.service_name,s.secret_name LIMIT 200`,
  ).bind(accountId, vaultId).all()).results || [];
  const pick = ({ id, name, service }) => ({ id, name, service: service || "custom" });
  return { vault, secrets: rows.filter((row) => row.vault_id).map(pick), available: rows.filter((row) => !row.vault_id).map(pick) };
}

async function vault(request, env, accountId, agent) {
  const current = await vaultView(env, accountId, agent.default_vault_id);
  if (request.method === "GET") return response({ ok: true, ...current });
  if (request.method === "POST") {
    if (current.vault) return response({ ok: true, ...current });
    const id = "vlt_" + crypto.randomUUID().replace(/-/g, "");
    // The container row holds no secret value.
    await env.DB.prepare(
      `INSERT INTO user_secrets (id,account_id,secret_name,secret_value_encrypted,secret_type,kind,description,metadata_json)
       VALUES (?,?,?,'','custom','credential_bundle',?,?)`,
    ).bind(id, accountId, agent.display_name + " vault", "Vault for agent " + agent.display_name,
      JSON.stringify({ record: "agent_vault", agent_id: agent.id })).run();
    await env.DB.prepare("UPDATE agentsam_subagent_profile SET default_vault_id=?,updated_at=unixepoch() WHERE id=? AND account_id=?")
      .bind(id, agent.id, accountId).run();
    return response({ ok: true, ...(await vaultView(env, accountId, id)) }, 201);
  }
  if (request.method !== "PUT") return fail("method_not_allowed", 405);
  const body = await request.json().catch(() => null);
  if (!current.vault) return fail("vault_not_created", 409);
  if (!body || typeof body.secretId !== "string" || typeof body.attached !== "boolean") return fail("vault_change_invalid", 400);
  const from = body.attached ? current.available : current.secrets;
  if (!from.some((item) => item.id === body.secretId)) return fail("secret_not_available", 404);
  await env.DB.prepare("UPDATE user_secrets SET vault_id=?,updated_at=unixepoch() WHERE id=? AND account_id=?")
    .bind(body.attached ? current.vault.id : null, body.secretId, accountId).run();
  return response({ ok: true, ...(await vaultView(env, accountId, current.vault.id)) });
}

export async function handleStudioAgentResources(request, env, accountId) {
  const match = new URL(request.url).pathname.match(/^\/api\/settings\/agents\/([a-z][a-z0-9_-]{2,90})\/(environment|vault)$/i);
  if (!match) return fail("not_found", 404);
  if (request.method !== "GET") {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) return fail("origin_not_allowed", 403);
    if (!request.headers.get("content-type")?.startsWith("application/json")) return fail("json_content_type_required", 415);
  }
  const agent = await env.DB.prepare(
    `SELECT id,display_name,config_json,default_vault_id FROM agentsam_subagent_profile
     WHERE id=? AND account_id=? AND ownership_scope='account' AND status!='archived'`,
  ).bind(match[1], accountId).first();
  if (!agent) return fail("agent_not_found_or_read_only", 404);
  return (match[2] === "vault" ? vault : environment)(request, env, accountId, agent);
}
