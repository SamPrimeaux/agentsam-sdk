-- agentsam-engine: d1
-- 1495: PTY session spine conformance. Go, Rust and Python agentsamd now
-- serve one canonical PTY session surface
-- (protocol/runtime/pty-sessions.conformance.v1.json), proven end to end
-- through the Worker terminal-sessions lifecycle into the same
-- terminal_sessions SSOT row (test/conformance/pty-spine.test.mjs).
-- Register the Python daemon beside Go/Rust (1492/1493) with its truthful
-- capability set; filesystem/git/docker/imessage remain Go-only and are
-- not claimed for Rust or Python. Existing table, no schema change.
INSERT INTO agentsam_service_registry(service_name,label,kind,metadata_json,updated_at)
VALUES
  ('agentsamd-python','agentsamd (Python)','machine_daemon',
    json_object('daemon_kind','machine_daemon','implementation','agentsamd','language','python',
      'adapter','agentsamd','protocol','agentsam.runtime.v1','dispatchable',json('true'),
      'maturity','partial','source_path','python/agentsam_sdk/runtime/pty_daemon.py',
      'capabilities',json('["exec","pty","pty.sessions","pty.io"]')),unixepoch())
ON CONFLICT(service_name) DO UPDATE SET
  label=excluded.label,
  kind=excluded.kind,
  metadata_json=excluded.metadata_json,
  updated_at=unixepoch();

-- Go serves HTTP input/output/signal on PTY sessions (pty.io); say so.
UPDATE agentsam_service_registry
SET metadata_json = json_set(
      metadata_json,
      '$.capabilities', json('["exec","pty","pty.sessions","pty.io","filesystem","process","git","container"]')
    ),
    updated_at = unixepoch()
WHERE service_name = 'agentsamd-go';
