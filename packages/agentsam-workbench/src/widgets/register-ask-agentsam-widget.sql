-- agentsam-engine: d1
-- Ask AgentSam launcher widget: compiled renderer AskAgentSamWidget (allowlisted by the packaged registry).
INSERT INTO agentsam_widget_catalog(widget_key,name,description,category,icon_key,package_name,component_key,default_size,supported_sizes_json,data_adapter_key,action_adapter_key,tags_json,is_builtin,is_enabled)
VALUES('ask-agentsam','Ask AgentSam','Open chat, camera, voice, code or photos in one tap.','navigation','sparkles','@inneranimalmedia/agentsam-workbench/widgets','AskAgentSamWidget','medium','["medium","large"]',NULL,NULL,'["agent","launcher","chat","voice","camera"]',1,1)
ON CONFLICT(widget_key) DO UPDATE SET name=excluded.name,description=excluded.description,category=excluded.category,icon_key=excluded.icon_key,package_name=excluded.package_name,component_key=excluded.component_key,default_size=excluded.default_size,supported_sizes_json=excluded.supported_sizes_json,tags_json=excluded.tags_json,is_builtin=1,is_enabled=1;
