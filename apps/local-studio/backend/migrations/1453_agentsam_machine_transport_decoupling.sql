-- agentsam-engine: d1
-- Retire the implicit Local Studio plugin-specific machine relay transport.
-- Preserve account ownership, machine/connection IDs, credentials, and other
-- transports. A configured HTTPS endpoint remains usable with its own token.
UPDATE terminal_connections
   SET transport = CASE WHEN trim(coalesce(endpoint_url, '')) <> '' THEN 'direct_https' ELSE 'pairing' END,
       is_active = CASE WHEN trim(coalesce(endpoint_url, '')) <> '' THEN is_active ELSE 0 END,
       health_status = CASE WHEN trim(coalesce(endpoint_url, '')) <> '' AND is_active = 1 THEN 'unknown' ELSE 'unreachable' END,
       health_error = CASE WHEN trim(coalesce(endpoint_url, '')) = '' THEN 'machine_endpoint_required'
                           WHEN is_active = 0 THEN 'machine_disabled' ELSE NULL END,
       health_checked_at = NULL,
       updated_at = unixepoch()
 WHERE runtime_adapter = 'agentsamd' AND transport = 'cloudflare_relay';
