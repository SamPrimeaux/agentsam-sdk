-- agentsam-engine: d1
-- First-party Google authorization is initiated by the Local Studio Worker broker.
-- These legacy absolute URLs pointed at an unrelated host and are not used by the broker.
UPDATE agentsam_plugins
SET oauth_connect_url = NULL, updated_at = unixepoch()
WHERE plugin_kind = 'oauth'
  AND (plugin_key, provider_key) IN (
    ('google-drive', 'google_drive'),
    ('google-calendar', 'google_calendar'),
    ('google-gmail', 'google_gmail')
  );
