-- agentsam-engine: d1
-- 1493: Rust machine daemon graduated from foundation to a real server:
-- HTTP listener, pairing-token auth (same token file/header as Go),
-- /v1/exec, supervised /v1/process, Unix /v1/pty/sessions. Update its
-- service-registry row to the truthful capability set. Filesystem, git,
-- docker and imessage routes are still Go-only and are not claimed.
UPDATE agentsam_service_registry
SET metadata_json = json_set(
      metadata_json,
      '$.dispatchable', json('true'),
      '$.maturity', 'partial',
      '$.source_path', 'native/agentsam-machine/core/src/daemon_server.rs',
      '$.capabilities', json('["exec","process","pty","pty.sessions","pty.io"]')
    ),
    updated_at = unixepoch()
WHERE service_name = 'agentsam-machine-rust';
