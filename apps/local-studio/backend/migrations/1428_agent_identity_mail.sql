-- agentsam-engine: d1
-- Agent identity belongs to an account. A mailbox reservation is not a live provider route.
CREATE TABLE IF NOT EXISTS agentsam_agent_appearance (
 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 agent_id TEXT NOT NULL REFERENCES agentsam_subagent_profile(id) ON DELETE CASCADE,
 companion_id TEXT, avatar_data_url TEXT,
 updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
 PRIMARY KEY(account_id,agent_id)
);
CREATE TABLE IF NOT EXISTS agentsam_agent_mailboxes (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 agent_id TEXT NOT NULL REFERENCES agentsam_subagent_profile(id) ON DELETE CASCADE,
 domain_id TEXT NOT NULL REFERENCES domains(id), address TEXT NOT NULL COLLATE NOCASE UNIQUE,
 sender_name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending_routing' CHECK(status IN ('pending_routing','pending_verification','active','paused','disconnected','error')),
 created_by TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch()),
 updated_at INTEGER NOT NULL DEFAULT (unixepoch()), UNIQUE(account_id,agent_id)
);
INSERT OR IGNORE INTO email_templates (id,name,category,subject,html_content,text_content,variables,is_active,created_at,updated_at) VALUES ('template_agent_mail_created','Agent email setup started','agent_mail','Your {{agent_name}} email setup has started','<p>Hi {{user_name}},</p><p>We reserved {{agent_email}} for {{agent_name}}. We will notify you when routing and sender verification are complete.</p><p>— InnerAnimalMedia</p>','Hi {{user_name}},

We reserved {{agent_email}} for {{agent_name}}. We will notify you when routing and sender verification are complete.

— InnerAnimalMedia','["agent_email", "agent_name", "user_name"]',1,unixepoch(),unixepoch());
INSERT OR IGNORE INTO email_templates (id,name,category,subject,html_content,text_content,variables,is_active,created_at,updated_at) VALUES ('template_agent_mail_sender_verify','Verify agent email sender','agent_mail','Verify your email for {{agent_name}}','<p>Hi {{user_name}},</p><p>Confirm your email address to authorize delegation to {{agent_email}}. Open {{verification_url}} to verify.</p><p>— InnerAnimalMedia</p>','Hi {{user_name}},

Confirm your email address to authorize delegation to {{agent_email}}. Open {{verification_url}} to verify.

— InnerAnimalMedia','["agent_email", "agent_name", "user_name", "verification_url"]',1,unixepoch(),unixepoch());
INSERT OR IGNORE INTO email_templates (id,name,category,subject,html_content,text_content,variables,is_active,created_at,updated_at) VALUES ('template_agent_mail_verified','Agent email ready','agent_mail','Your {{agent_name}} email is ready','<p>Hi {{user_name}},</p><p>Your address {{verified_sender_email}} is verified. You can now reach {{agent_name}} directly at {{agent_email}}. Forward documents, invitations or requests. Review messages and permissions in your agent profile. Your agent sends messages to others only when explicitly authorized. Manage mail: {{agent_mail_url}}.</p><p>— InnerAnimalMedia</p>','Hi {{user_name}},

Your address {{verified_sender_email}} is verified. You can now reach {{agent_name}} directly at {{agent_email}}. Forward documents, invitations or requests. Review messages and permissions in your agent profile. Your agent sends messages to others only when explicitly authorized. Manage mail: {{agent_mail_url}}.

— InnerAnimalMedia','["agent_email", "agent_mail_url", "agent_name", "user_name", "verified_sender_email"]',1,unixepoch(),unixepoch());
INSERT OR IGNORE INTO email_templates (id,name,category,subject,html_content,text_content,variables,is_active,created_at,updated_at) VALUES ('template_agent_mail_disconnected','Agent email disconnected','agent_mail','{{agent_name}} email disconnected','<p>Hi {{user_name}},</p><p>The email address {{agent_email}} has been disconnected. Review agent settings at {{agent_mail_url}}.</p><p>— InnerAnimalMedia</p>','Hi {{user_name}},

The email address {{agent_email}} has been disconnected. Review agent settings at {{agent_mail_url}}.

— InnerAnimalMedia','["agent_email", "agent_mail_url", "agent_name", "user_name"]',1,unixepoch(),unixepoch());
INSERT OR IGNORE INTO email_templates (id,name,category,subject,html_content,text_content,variables,is_active,created_at,updated_at) VALUES ('template_agent_mail_action_required','Agent email action required','agent_mail','Action needed for {{agent_name}} email','<p>Hi {{user_name}},</p><p>Your agent email {{agent_email}} needs attention. Review the configuration at {{agent_mail_url}}.</p><p>— InnerAnimalMedia</p>','Hi {{user_name}},

Your agent email {{agent_email}} needs attention. Review the configuration at {{agent_mail_url}}.

— InnerAnimalMedia','["agent_email", "agent_mail_url", "agent_name", "user_name"]',1,unixepoch(),unixepoch());
