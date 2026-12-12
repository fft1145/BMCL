use crate::state::{self, AppState};
use bmcl_core::{java, paths, versions};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub os: String,
    pub arch: String,
    pub data_dir: String,
    pub game_dir: String,
    pub website: String,
}

#[tauri::command]
pub fn app_info(app: AppHandle, state: State<'_, AppState>) -> Result<AppInfo, String> {
    let settings = state::lock(&state.settings).clone();
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        data_dir: state::data_dir(&app).to_string_lossy().to_string(),
        game_dir: state::resolve_game_dir(&app, &settings)
            .to_string_lossy()
            .to_string(),
        website: String::from("https://bmcl26.traesite.cn"),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub level: String,
    pub message: String,
}

/// 启动自检：把「启动前必须解决」的问题一次性返回给前端。
#[tauri::command]
pub fn preflight(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<Issue>, String> {
    let settings = state::lock(&state.settings).clone();
    let game_dir = state::resolve_game_dir(&app, &settings);
    let mut issues = Vec::new();

    if !paths::is_valid_game_dir(&game_dir.to_string_lossy()) {
        issues.push(Issue {
            level: String::from("warning"),
            message: String::from("还没有找到可用的游戏目录，请在「设置 → 游戏目录」里指定。"),
        });
    } else if versions::scan(&game_dir.to_string_lossy()).is_empty() {
        issues.push(Issue {
            level: String::from("warning"),
            message: String::from("游戏目录里没有已安装的版本。"),
        });
    }

    if settings.java_path.trim().is_empty() {
        let found = java::scan(&settings.java_dirs);
        if found.is_empty() {
            issues.push(Issue {
                level: String::from("error"),
                message: String::from("没有检测到 Java，请先在「设置 → Java 环境」里扫描或指定。"),
            });
        }
    }
    Ok(issues)
}

#[tauri::command]
pub fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    let target = url.trim();
    if !(target.starts_with("http://") || target.starts_with("https://")) {
        return Err(String::from("只允许打开 http / https 链接"));
    }
    app.opener()
        .open_url(target, None::<&str>)
        .map_err(|error| format!("打开链接失败：{error}"))
}

#[tauri::command]
pub fn open_path(app: AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|error| format!("打开路径失败：{error}"))
}

pub fn pick_folder(app: &AppHandle, title: &str) -> Result<Option<String>, String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title(title)
        .pick_folder(move |folder| {
            let _ = sender.send(folder);
        });
    let picked = receiver
        .recv()
        .map_err(|error| format!("等待目录选择失败：{error}"))?;
    Ok(picked
        .and_then(|file| file.into_path().ok())
        .map(|path| path.to_string_lossy().to_string()))
}

pub fn pick_file(app: &AppHandle, title: &str) -> Result<Option<String>, String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title(title)
        .pick_file(move |file| {
            let _ = sender.send(file);
        });
    let picked = receiver
        .recv()
        .map_err(|error| format!("等待文件选择失败：{error}"))?;
    Ok(picked
        .and_then(|file| file.into_path().ok())
        .map(|path| path.to_string_lossy().to_string()))
}

#[tauri::command]
pub async fn pick_directory(app: AppHandle, title: Option<String>) -> Result<Option<String>, String> {
    pick_folder(&app, title.as_deref().unwrap_or("选择文件夹"))
}

#[tauri::command]
pub async fn pick_any_file(app: AppHandle, title: Option<String>) -> Result<Option<String>, String> {
    pick_file(&app, title.as_deref().unwrap_or("选择文件"))
}

/// 拉取管理员下发的公告。
#[tauri::command]
pub async fn notices_fetch() -> Result<Value, String> {
    Ok(bmcl_core::notices::fetch())
}

#[tauri::command]
pub fn festival_get(state: State<'_, AppState>) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let mode = settings
        .extra
        .get("festivalMode")
        .and_then(Value::as_str)
        .unwrap_or("auto")
        .to_string();
    let locale = sys_locale();
    Ok(bmcl_core::festival::resolve(&mode, &locale))
}

fn sys_locale() -> String {
    for key in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(value) = std::env::var(key) {
            if !value.trim().is_empty() {
                return value.replace(".UTF-8", "").replace('_', "-");
            }
        }
    }
    if cfg!(windows) {
        String::from("zh-CN")
    } else {
        String::from("zh-CN")
    }
}

#[tauri::command]
pub fn os_info() -> Result<Value, String> {
    Ok(json!({
        "platform": std::env::consts::OS,
        "version": std::env::consts::OS,
        "arch": std::env::consts::ARCH
    }))
}

#[tauri::command]
pub async fn client_ip() -> Result<String, String> {
    let data = bmcl_core::http::get_json("https://api.ipify.org?format=json")?;
    Ok(data
        .get("ip")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string())
}

#[tauri::command]
pub fn window_minimize(window: WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn window_maximize(window: WebviewWindow) -> Result<bool, String> {
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
    Ok(window.is_maximized().unwrap_or(!maximized))
}

#[tauri::command]
pub fn window_close(window: WebviewWindow) -> Result<(), String> {
    window.close().map_err(|error| error.to_string())
}

/// 启动时上报一次访问，返回是否被管理员封禁。
#[tauri::command]
pub async fn report_launch(app: AppHandle) -> Result<Value, String> {
    let data = state::data_dir(&app);
    let version = env!("CARGO_PKG_VERSION").to_string();
    let admin_api = bmcl_core::admin::load_admin_api();
    bmcl_core::admin::report_launch(&data, &version, &admin_api)
}

/// 让前端能在窗口标题栏里显示「最大化」状态变化。
#[tauri::command]
pub fn emit_ready(app: AppHandle) -> Result<(), String> {
    let _ = app.emit("app:ready", true);
    let _ = app.get_webview_window("main");
    Ok(())
}
