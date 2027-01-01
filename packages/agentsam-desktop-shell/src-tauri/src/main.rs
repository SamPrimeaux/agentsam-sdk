// Deliberately thin. All business logic stays in packages/identity
// and the dashboard itself -- this file is window setup + command wiring.

mod cache;
mod commands;
mod desktop_continuity;
#[cfg(any(target_os = "macos", all(test, unix)))]
mod desktop_continuity_contract;
mod login_items;
mod macos_permissions;
mod menu;
mod push;
mod quick_capture;
mod rc_helper;
mod swift_island;
mod selftest;
mod tray;

use commands::{
    agent_sam_pet, agentsamd, docker_bridge, cad, cad_engine, chrome_browser, embedded_browser,
    deep_link, google_desktop_identity, keychain, local_content, local_identity, local_lsp,
    local_node, local_provider, local_sqlite, native_capabilities, system, updater,
};
use commands::color_panel;

fn main() {
    let context = tauri::generate_context!();
    if let Err(error) = desktop_continuity::initialize(&context.config().identifier) {
        eprintln!("AgentSam desktop identity continuity blocked: {error}");
        rfd::MessageDialog::new()
            .set_title("AgentSam identity migration required")
            .set_description("Your original native data is intact. Quit other AgentSam processes and run agentsam open --migration-status for the explicit signed-bundle migration steps.")
            .set_buttons(rfd::MessageButtons::Ok)
            .show();
        std::process::exit(1);
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(quick_capture::plugin())
        .manage(agentsamd::AgentsamdState::default())
        .manage(cad_engine::CadEngineState::default())
        .manage(local_lsp::LocalLspState::default())
        .manage(local_content::LocalContentState::default())
        .manage(deep_link::DeepLinkState::default())
        .manage(system::WorkspaceOpenState::default())
        .manage(tray::NotificationState::default())
        .manage(swift_island::SwiftIslandState::default())
        .manage(menu::NativeMenuDelivery::default())
        .manage(keychain::IdentityPendingState::default())
        .manage(keychain::IdentitySessionState::default())
        .setup(|app| {
            // Confirm Tauri's actual home agrees with the pre-WebKit guard.
            desktop_continuity::native_data_dir(app.handle())
                .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?;
            let native_menu = menu::build_menu(app.handle())?;
            app.set_menu(native_menu)?;
            tray::setup_tray(app.handle())?;
            // Non-fatal: absent/exited island leaves the tray above in place.
            swift_island::start(app.handle());
            // Non-fatal: a chord another app owns logs and the app still starts.
            quick_capture::register(app.handle());
            // Tauri notification 2.6+ reports native banner clicks on desktop.
            // Bring the existing app forward (main, else any studio-N, else reopen)
            // rather than silently doing nothing after the main window was closed.
            {
                use tauri_plugin_notification::NotificationExt;
                let handle = app.handle().clone();
                let _ = app.notification().on_action(move |_action| {
                    menu::focus_or_open_window(&handle);
                });
            }
            deep_link::register_scheme(app)?;
            selftest::maybe_run(app.handle());
            Ok(())
        })
        .on_page_load(|webview, payload| {
            use tauri::Manager;
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                menu::reset_delivery(webview.app_handle(), webview.label(), false);
            }
        })
        .on_window_event(|window, event| {
            use tauri::Manager;
            if matches!(event, tauri::WindowEvent::Destroyed) {
                menu::reset_delivery(window.app_handle(), window.label(), true);
            }
        })
        .on_menu_event(|app, event| menu::handle_menu_event(app, event.id().as_ref()))
        .invoke_handler(tauri::generate_handler![
            keychain::identity_session_exists,
            keychain::identity_pending_set,
            keychain::identity_pending_get,
            keychain::identity_pending_delete,
            keychain::provider_key_exists,
            keychain::provider_key_status,
            keychain::provider_key_set,
            keychain::provider_key_delete,
            local_identity::provider_key_sync_to_account,
            local_identity::provider_key_sync_from_account,
            deep_link::handle_callback,
            deep_link::take_pending_deep_links,
            updater::check_for_update,
            updater::install_update,
            local_node::enroll_as_local_node,
            agentsamd::ensure_agentsamd,
            agentsamd::agentsamd_daemon_preference,
            agentsamd::agentsamd_set_daemon_preference,
            docker_bridge::docker_bridge,
            agentsamd::agentsamd_health,
            agentsamd::agentsamd_service_status,
            agentsamd::agentsamd_service_set_enabled,
            agentsamd::agentsamd_open_login_items,
            macos_permissions::macos_permissions_status,
            macos_permissions::macos_permissions_open,
            agentsamd::agentsamd_language_packs,
            agentsamd::agentsamd_install_language_pack,
            agentsamd::agentsamd_pairing_token,
            local_sqlite::local_sqlite_bridge,
            local_lsp::local_lsp_bridge,
            local_provider::local_provider_bridge,
            local_identity::local_identity_bridge,
            local_identity::identity_runtime_config,
            local_identity::identity_bridge,
            local_identity::studio_service_bridge,
            local_identity::desktop_app_package,
            local_sqlite::local_sqlite_pick_database,
            local_sqlite::local_sqlite_pick_directory,
            local_content::local_content_bridge,
            native_capabilities::native_capabilities,
            system::open_external_url,
            system::desktop_terminal_shells,
            system::desktop_workspace_apps,
            system::desktop_open_workspace_in,
            system::focus_main_window,
            chrome_browser::open_agent_browser,
            embedded_browser::embedded_browser_sync,
            embedded_browser::embedded_browser_resize,
            embedded_browser::embedded_browser_hide,
            embedded_browser::embedded_browser_action,
            embedded_browser::embedded_browser_close,
            system::desktop_workspace_context,
            system::desktop_open_workspace,
            commands::rc_helper::rc_helper_status,
            commands::rc_helper::rc_helper_service_register,
            commands::rc_helper::rc_helper_service_unregister,
            commands::rc_helper::approval_key_ensure,
            commands::rc_helper::approval_key_sign,
            commands::autorag::autorag_workflow_bridge,
            commands::autorag::autorag_choose_repository,
            google_desktop_identity::google_desktop_identity_login,
            // CAD Engine Commands
            cad_engine::cad_engine_request,
            cad::generate_cad_mesh,
            cad::export_step_file,
            agent_sam_pet::toggle_agent_sam_pet,
            agent_sam_pet::close_agent_sam_pet,
            tray::sync_native_notifications,
            push::apns_status,
            menu::native_menu_ready,
            selftest::native_selftest_ack,
            color_panel::native_color_panel_supported,
            color_panel::native_color_panel_open,
            color_panel::native_color_panel_close,
        ])
        .run(context)
        .expect("error while running agentsam desktop shell");
}
