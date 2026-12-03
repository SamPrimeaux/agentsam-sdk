-- agentsam-engine: d1
-- Roll back the duplicate model-reference spine introduced by 1417.
-- The canonical model definitions and historical FKs remain in agentsam_model_catalog.
-- These tables contain no account availability or discovery-state records.
DROP TABLE IF EXISTS agentsam_model_availability;
DROP TABLE IF EXISTS agentsam_model_discovery_state;
DROP TABLE IF EXISTS agentsam_model_reference;

INSERT OR IGNORE INTO d1_migrations (name)
VALUES ('1418_rollback_parallel_model_inventory.sql');
