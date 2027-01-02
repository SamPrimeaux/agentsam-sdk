// Core Agent & Daemon Integration
pub mod agentsamd;
pub mod docker_bridge;
pub mod rc_helper;
pub mod autorag;
pub mod chrome_browser;
pub mod embedded_browser;

// CAD Engine & Geometry Pipeline
pub mod cad;

// Terminal appearance: native NSColorPanel relay
pub mod color_panel;

// Authentication, Security & Identity
pub mod google_desktop_identity;
pub mod keychain;
pub mod local_identity;

// System, LSP & Local Services
pub mod local_content;
mod local_original;
mod native_original_refs;
pub mod local_lsp;
pub mod local_node;
pub mod local_provider;
pub mod local_sqlite;
pub mod native_capabilities;
pub mod system;

// Shell Utilities & Desktop Hooks
pub mod deep_link;
pub mod updater;

// Optional native AgentSam sprite companion.
pub mod agent_sam_pet;

pub mod cad_engine;
