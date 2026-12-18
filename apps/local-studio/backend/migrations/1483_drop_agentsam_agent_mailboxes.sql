-- agentsam_agent_mailboxes duplicated email_addresses (agent_id, domain_id, address,
-- display_name, status). Prod had 0 rows, no dependents, and no live code reads or writes it.
-- email_addresses is the single mailbox registry.
DROP TABLE IF EXISTS agentsam_agent_mailboxes;
