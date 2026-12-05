# Cloudflare OAuth storage

AgentSam Local Studio injects the account-owned AgentSam plugin OAuth store into
this connector. The Cloudflare provider connection is owned by the cloudflare
plugin installation and encrypted agentsam_plugin_oauth_grants record.

The connector remains provider-focused: it performs Cloudflare PKCE, account
discovery, scope validation, refresh and revocation. It does not own a parallel
connection registry or credential table.

user_oauth_tokens code remains only as a compatibility path for standalone
hosts that have not supplied an AgentSam plugin OAuth store. AgentSam Local
Studio always supplies that store, so its runtime reads and writes only plugin
installations and grants.
