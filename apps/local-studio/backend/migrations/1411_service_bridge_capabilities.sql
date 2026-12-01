-- agentsam-engine: d1
-- Least-privilege scopes for account-owned AgentSam bridge credentials.
-- A brk_* credential is accepted only by routes that explicitly enforce one
-- of these registered capabilities; the platform bridge secret remains separate.
INSERT OR IGNORE INTO agentsam_capabilities
  (capability_key, domain, verb, description, is_mutating, is_active)
VALUES
  ('models.list', 'models', 'list', 'Read the signed-in account model inventory.', 0, 1),
  ('models.invoke', 'models', 'invoke', 'Invoke account-owned model providers; may incur usage costs.', 1, 1),
  ('models.visibility.write', 'models', 'visibility.write', 'Change account model visibility preferences.', 1, 1),
  ('health.diagnostics.read', 'health', 'diagnostics.read', 'Read Local Studio service diagnostics.', 0, 1),
  ('workspace.read', 'workspace', 'read', 'Read authorized workspace metadata.', 0, 1),
  ('workspace.stat', 'workspace', 'stat', 'Read authorized workspace file metadata.', 0, 1),
  ('workspace.list', 'workspace', 'list', 'List authorized workspace entries.', 0, 1);
