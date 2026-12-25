/**
 * Account index of the containers a machine's runtime reports.
 *
 * The machine's runtime is the source of truth for what exists. These rows let the
 * account see its containers while the machine is offline and tie each container to
 * the account and to the host that runs it. Every statement is scoped by account_id,
 * and an index write never fails an operation that has already run.
 */
const clean = (value) => String(value ?? '').trim();
const nowSeconds = () => Math.floor(Date.now() / 1000);

const STATUS_BY_STATE = Object.freeze({
  running: 'ready', stopped: 'stopped', exited: 'stopped', created: 'stopped', stopping: 'stopped',
});
export const containerInstanceStatus = (state) => STATUS_BY_STATE[clean(state).toLowerCase()] || 'offline';

const HOST_MATCH = "account_id = ? AND provider = 'local' AND substrate = 'container' AND provider_resource_id = ? "
  + "AND json_extract(metadata_json, '$.host_instance_id') = ? AND provider_product = ?";
const providerOf = (value) => ['docker', 'apple_container'].includes(clean(value)) ? clean(value) : '';
const identity = (provider, resourceId) => JSON.stringify([provider, resourceId]);

function newInstanceId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return 'tinst_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function upsertContainer(db, { accountId, hostInstanceId, connectionId, at, evidenceOnly }, container, lifecycle) {
  const resourceId = clean(container?.id);
  const provider = providerOf(container?.provider);
  if (!resourceId || !provider) return null;
  const [os, arch] = clean(container.platform).split('/');
  const metadata = JSON.stringify({
    host_instance_id: hostInstanceId,
    connection_id: connectionId,
    image: container.image || null,
    cpus: container.cpus ?? null,
    memory_bytes: container.memoryBytes ?? null,
    ip_address: container.ipAddress || null,
    managed: container.managed === true,
    created_at: container.createdAt || null,
    ...(evidenceOnly ? { exec_available: false, attachable: false } : {}),
  });
  const status = containerInstanceStatus(container.state);
  const existing = await db.prepare('SELECT id FROM terminal_instances WHERE ' + HOST_MATCH + ' LIMIT 1')
    .bind(accountId, resourceId, hostInstanceId, provider).first();
  if (existing?.id) {
    await db.prepare(
      'UPDATE terminal_instances SET name = ?, provider_product = ?, platform = ?, arch = ?, status = ?, '
      + 'metadata_json = ?, last_seen_at = ?, updated_at = ? WHERE id = ? AND account_id = ?'
    ).bind(resourceId, provider, os || null, arch || null, status, metadata, at, at, existing.id, accountId).run();
    return existing.id;
  }
  const id = newInstanceId();
  await db.prepare(
    "INSERT INTO terminal_instances (id, account_id, name, provider, substrate, provider_product, lifecycle, "
    + "provider_resource_id, platform, arch, capabilities_json, status, metadata_json, created_at, updated_at, last_seen_at) "
    + "VALUES (?, ?, ?, 'local', 'container', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id, accountId, resourceId, provider, lifecycle || 'persistent',
    resourceId, os || null, arch || null, JSON.stringify({ exec: !evidenceOnly }), status, metadata, at, at, at,
  ).run();
  return id;
}

export async function reconcileContainerInstances(env, { accountId, connection, operation, input = {}, result, evidenceOnly = false } = {}) {
  try {
    const db = env?.DB;
    const owner = clean(accountId);
    const connectionId = clean(connection?.id);
    if (!db?.prepare || !owner || !connectionId) return;
    // The host is whatever machine this account's own connection belongs to.
    const host = await db.prepare('SELECT instance_id FROM terminal_connections WHERE id = ? AND account_id = ? LIMIT 1')
      .bind(connectionId, owner).first();
    const hostInstanceId = clean(host?.instance_id);
    if (!hostInstanceId) return;
    const scope = { accountId: owner, hostInstanceId, connectionId, at: nowSeconds(), evidenceOnly };
    // agentsamd wraps the operation payload in {ok, operation, result}
    // while other adapters and browser reports pass it directly.
    if (result?.ok === true && result?.operation === operation && result?.result && typeof result.result === 'object') {
      result = result.result;
    }
    const resourceId = clean(result?.container?.id || result?.id || input?.id);
    const provider = providerOf(result?.container?.provider || result?.provider || input?.provider);

    switch (operation) {
      case 'container.list': {
        const containers = Array.isArray(result?.containers) ? result.containers : null;
        if (!containers) return;
        const seen = new Set();
        for (const container of containers) {
          if (await upsertContainer(db, scope, container)) seen.add(identity(providerOf(container.provider), clean(container.id)));
        }
        // A container the machine no longer reports is not running anywhere. Only substrates that
        // answered (ready) are judged, so an unreachable one never marks its containers gone.
        // The daemon reports providers as a status array; the browser
        // bridge report uses a ready map. Accept both shapes.
        const providerReady = (provider) => Array.isArray(result?.providers)
          ? result.providers.some((entry) => clean(entry?.provider) === provider && entry?.ready === true)
          : result?.providers?.[provider]?.ready === true;
        const answered = (provider) => Boolean(providerOf(provider)) && providerReady(provider)
          && (!clean(input?.provider) || clean(input.provider) === provider);
        const indexed = await db.prepare(
          "SELECT provider_resource_id, provider_product FROM terminal_instances WHERE account_id = ? "
          + "AND provider = 'local' AND substrate = 'container' AND json_extract(metadata_json, '$.host_instance_id') = ? AND status != 'offline'"
        ).bind(owner, hostInstanceId).all();
        for (const row of indexed?.results || []) {
          if (seen.has(identity(clean(row.provider_product), clean(row.provider_resource_id))) || !answered(clean(row.provider_product))) continue;
          await db.prepare('UPDATE terminal_instances SET status = ?, updated_at = ? WHERE ' + HOST_MATCH)
            .bind('offline', scope.at, owner, clean(row.provider_resource_id), hostInstanceId, clean(row.provider_product)).run();
        }
        return;
      }
      case 'container.create':
        // The daemon returns {container: {...}}; unwrap before indexing.
        await upsertContainer(db, scope, result?.container || result, input?.autoRemove ? 'ephemeral' : 'persistent');
        return;
      case 'container.inspect':
        await upsertContainer(db, scope, result?.container || result);
        return;
      case 'container.connect':
        await upsertContainer(db, scope, result?.container || result);
        return;
      case 'container.start':
      case 'container.stop':
        // scope "provider" starts the substrate service, which is not a container row.
        if (!resourceId || !provider || clean(input?.scope) === 'provider') return;
        await db.prepare('UPDATE terminal_instances SET status = ?, last_seen_at = ?, updated_at = ? WHERE ' + HOST_MATCH)
          .bind(operation === 'container.start' ? 'ready' : 'stopped', scope.at, scope.at, owner, resourceId, hostInstanceId, provider).run();
        return;
      case 'container.delete':
        if (!resourceId || !provider) return;
        await db.prepare('DELETE FROM terminal_instances WHERE ' + HOST_MATCH).bind(owner, resourceId, hostInstanceId, provider).run();
        return;
      default:
    }
  } catch {
    // The operation already ran on the machine; the index catches up on the next list.
  }
}
