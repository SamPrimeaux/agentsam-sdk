-- built_in marks plugins that ship inside AgentSam (workspace tabs, CAD engines). They get their own
-- Built-in tab and are never listed in the public gallery. This replaces the trust gate that
-- family_key='core' used to provide. Applied to production on 2026-12-02 before this file was added.
ALTER TABLE agentsam_plugins ADD COLUMN built_in INTEGER NOT NULL DEFAULT 0 CHECK (built_in IN (0,1));

UPDATE agentsam_plugins SET built_in = 1
WHERE family_key = 'core' OR plugin_key LIKE 'cad-engine-%';

-- Categories are a single taxonomy of slugs; Cloudflare is a provider, not a category.
UPDATE agentsam_plugins SET category = CASE
  WHEN plugin_key IN ('agentsam-campaign','completeful') THEN 'business'
  WHEN plugin_key = 'agentsam-sales' THEN 'sales'
  WHEN plugin_key IN ('cloudflare-app-security','cloudflare-zero-trust') THEN 'security'
  WHEN plugin_key IN ('cloudflare-network-observability','cloudflare-ai-services','cloudflare-media-messaging') THEN 'data-analytics'
  WHEN plugin_key IN ('cloudflare-developer-platform','cloudflare-account-resources','cloudflare-zone-management','cloudflare','cloudflare-api-runtime') THEN 'developer-tools'
  WHEN category = 'Design' THEN 'creativity'
  ELSE category END
WHERE plugin_key IN ('agentsam-campaign','completeful','agentsam-sales','cloudflare-app-security','cloudflare-zero-trust','cloudflare-network-observability','cloudflare-ai-services','cloudflare-media-messaging','cloudflare-developer-platform','cloudflare-account-resources','cloudflare-zone-management','cloudflare','cloudflare-api-runtime')
   OR category = 'Design';
