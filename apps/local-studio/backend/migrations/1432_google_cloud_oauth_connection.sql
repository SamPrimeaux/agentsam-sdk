-- agentsam-engine: d1
-- Google Cloud is an account-owned OAuth connection, not a shared platform
-- service account or a baked-in project. The selected Google identity and
-- project are persisted separately from the portable runtime adapter.

INSERT OR IGNORE INTO agentsam_plugins (
  id, plugin_key, family_key, version, provider_key, plugin_kind, category,
  display_name, short_name, description, mention_aliases_json, endpoint_url,
  transport, auth_type, oauth_connect_url, capabilities_json, tool_lanes_json,
  config_json, metadata_json, composer_visible, settings_visible, sort_priority,
  health_strategy, built_in, updated_at
) VALUES (
  'plg_91f4b8e32a7d6c05', 'google-cloud', 'connections', '1.0.0',
  'google_cloud', 'oauth', 'cloud-infrastructure', 'Google Cloud', 'GCP',
  'Connect a Google Cloud identity, discover its accessible projects, and authorize runtime provisioning within that identity’s IAM permissions.',
  json('["google cloud","gcp","compute engine","cloud resource manager"]'),
  'https://cloudresourcemanager.googleapis.com', 'http_rest', 'oauth', NULL,
  json('[]'), json('["typed","api"]'),
  json_object(
    'execution', json_object('requires_install', true),
    'oauth_permissions', json_object(
      'version', 1,
      'default_scopes', json_array(
        'openid', 'email', 'profile',
        'https://www.googleapis.com/auth/cloud-platform.read-only'
      ),
      'available_scopes', json_array(
        'https://www.googleapis.com/auth/cloud-platform.read-only',
        'https://www.googleapis.com/auth/compute.readonly',
        'https://www.googleapis.com/auth/cloud-platform'
      ),
      'required_scopes', json_array(
        'openid', 'email', 'profile',
        'https://www.googleapis.com/auth/cloud-platform.read-only'
      ),
      'scope_labels', json_array(
        json_object('scope', 'https://www.googleapis.com/auth/cloud-platform.read-only', 'label', 'Google Cloud read-only project and resource access'),
        json_object('scope', 'https://www.googleapis.com/auth/compute.readonly', 'label', 'Compute Engine read-only access'),
        json_object('scope', 'https://www.googleapis.com/auth/cloud-platform', 'label', 'Google Cloud resource management and provisioning')
      )
    )
  ),
  json_object(
    'oauth_provider', 'google_cloud',
    'oauth_connection_table', 'user_oauth_tokens',
    'resource_type', 'google_cloud_project',
    'project_selection_required', 1,
    'credential_owner', 'account',
    'system_runtime', 0
  ),
  0, 1, 48, 'oauth_probe', 1, unixepoch()
);

UPDATE agentsam_plugins
   SET display_name = 'Google Cloud',
       short_name = 'GCP',
       description = 'Connect a Google Cloud identity, discover its accessible projects, and authorize runtime provisioning within that identity’s IAM permissions.',
       oauth_connect_url = NULL,
       auth_type = 'oauth',
       settings_visible = 1,
       composer_visible = 0,
       health_strategy = 'oauth_probe',
       config_json = json_object(
         'execution', json_object('requires_install', true),
         'oauth_permissions', json_object(
           'version', 1,
           'default_scopes', json_array('openid','email','profile','https://www.googleapis.com/auth/cloud-platform.read-only'),
           'available_scopes', json_array('https://www.googleapis.com/auth/cloud-platform.read-only','https://www.googleapis.com/auth/compute.readonly','https://www.googleapis.com/auth/cloud-platform'),
           'required_scopes', json_array('openid','email','profile','https://www.googleapis.com/auth/cloud-platform.read-only'),
           'scope_labels', json_array(
             json_object('scope','https://www.googleapis.com/auth/cloud-platform.read-only','label','Google Cloud read-only project and resource access'),
             json_object('scope','https://www.googleapis.com/auth/compute.readonly','label','Compute Engine read-only access'),
             json_object('scope','https://www.googleapis.com/auth/cloud-platform','label','Google Cloud resource management and provisioning')
           )
         )
       ),
       metadata_json = json_object(
         'oauth_provider','google_cloud',
         'oauth_connection_table','user_oauth_tokens',
         'resource_type','google_cloud_project',
         'project_selection_required',1,
         'credential_owner','account',
         'system_runtime',0
       ),
       updated_at = unixepoch()
 WHERE plugin_key = 'google-cloud' AND provider_key = 'google_cloud' AND plugin_kind = 'oauth';
