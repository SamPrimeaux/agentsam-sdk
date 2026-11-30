-- Central capability for authorized native application release publication.
-- Service credentials receive this scope through the existing credential manager;
-- consumers resolve it against agentsam_api_credentials and this active registry.
INSERT INTO agentsam_capabilities (
  capability_key, domain, verb, description, is_mutating, is_active, created_at, updated_at
) VALUES (
  'release.publish',
  'release',
  'publish',
  'Publish a staged and approved native application release.',
  1,
  1,
  unixepoch(),
  unixepoch()
)
ON CONFLICT(capability_key) DO NOTHING;
