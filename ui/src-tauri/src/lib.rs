mod commands;
mod state;

use state::AppState;
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_log::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_os::init())
        .manage(AppState::new())
        .invoke_handler(tauri::generate_handler![
            commands::app::app_info,
            commands::app::preflight,
            commands::app::open_external_url,
            commands::app::open_path,
            commands::app::pick_directory,
            commands::app::pick_any_file,
            commands::app::notices_fetch,
            commands::app::festival_get,
            commands::app::os_info,
            commands::app::client_ip,
            commands::app::window_minimize,
            commands::app::window_maximize,
            commands::app::window_close,
            commands::app::report_launch,
            commands::app::emit_ready,
            commands::settings::settings_get,
            commands::settings::settings_save,
            commands::settings::settings_get_version,
            commands::settings::settings_save_version,
            commands::settings::settings_clear_version,
            commands::versions::versions_list,
            commands::versions::versions_rescan,
            commands::versions::game_scan_dirs,
            commands::versions::game_set_dir,
            commands::versions::versions_remote,
            commands::versions::versions_install,
            commands::versions::versions_install_fabric,
            commands::versions::versions_install_forge,
            commands::versions::versions_install_optifine,
            commands::versions::forge_loaders,
            commands::versions::fabric_loaders,
            commands::versions::optifine_loaders,
            commands::versions::versions_delete,
            commands::versions::saves_list,
            commands::java::java_probe,
            commands::java::java_list,
            commands::java::java_scan,
            commands::java::java_pick_dirs,
            commands::java::java_scan_dir,
            commands::java::java_rescan,
            commands::java::java_remove_dir,
            commands::java::java_set_default,
            commands::java::java_runtimes,
            commands::java::java_default_dir,
            commands::java::java_download,
            commands::java::java_autofill_plan,
            commands::java::java_autofill,
            commands::game::game_launch,
            commands::game::game_stop,
            commands::game::game_open_dir,
            commands::game::crash_diagnose,
            commands::account::account_list,
            commands::account::account_active,
            commands::account::account_add,
            commands::account::account_remove,
            commands::account::account_set_active,
            commands::account::account_ms_start,
            commands::account::account_ms_poll,
            commands::account::account_ms_cancel,
            commands::account::account_refresh,
            commands::account::account_skin_upload,
            commands::account::account_skin_reset,
            commands::account::skin_history,
            commands::account::skin_remove_history,
            commands::account::skin_apply_history,
            commands::account::skin_capes,
            commands::account::skin_set_cape,
            commands::account::skin_clear_cape,
            commands::account::skin_current_file,
            commands::mods::mods_search,
            commands::mods::mods_versions,
            commands::mods::mods_install,
            commands::mods::mods_list,
            commands::mods::mods_open_dir,
            commands::tools::tools_clean_junk,
            commands::tools::tools_launch_count,
            commands::tools::tools_create_shortcut,
            commands::tools::download_file,
            commands::tools::download_skin,
            commands::tools::net_check,
            commands::tools::update_check,
            commands::tools::update_apply,
            commands::tools::repair_scan,
            commands::tools::repair_run,
            commands::tools::theme_presets,
            commands::tools::wallpaper_pick,
            commands::tools::wallpaper_clear,
            commands::tools::ai_chat,
            commands::tools::ai_crash,
            commands::tools::music_search,
            commands::tools::music_resolve,
            commands::online::online_join,
            commands::online::online_host,
            commands::online::online_stop,
            commands::online::online_status,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let data = state::data_dir(&handle);
            let _ = std::fs::create_dir_all(&data);
            let mut settings = state::read_settings(&data);
            // 首次运行时把游戏目录补成探测到的目录，玩家不用手动选
            if !bmcl_core::paths::is_valid_game_dir(&settings.game_dir) {
                settings.game_dir = state::resolve_game_dir(&handle, &settings)
                    .to_string_lossy()
                    .to_string();
            }
            *state::lock(&handle.state::<AppState>().settings) = settings;

            // 启动上报：顺带做管理员封禁校验，失败不阻塞启动
            let report_handle = handle.clone();
            std::thread::spawn(move || {
                let data = state::data_dir(&report_handle);
                let version = env!("CARGO_PKG_VERSION").to_string();
                let admin_api = bmcl_core::admin::load_admin_api();
                let Ok(info) = bmcl_core::admin::report_launch(&data, &version, &admin_api)
                else {
                    return;
                };
                if !info.get("banned").and_then(|v| v.as_bool()).unwrap_or(false) {
                    return;
                }
                let reason = info
                    .get("reason")
                    .and_then(|v| v.as_str())
                    .unwrap_or("未填写原因");
                report_handle
                    .dialog()
                    .message(format!(
                        "你已被管理员禁止使用 BMCL 启动器\n\n原因：{reason}\n\n如有疑问，请联系管理员。"
                    ))
                    .title("访问已被禁止")
                    .kind(MessageDialogKind::Error)
                    .blocking_show();
                report_handle.exit(0);
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("BMCL 启动失败");
}
