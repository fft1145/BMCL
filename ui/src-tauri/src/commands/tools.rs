use crate::commands::app::pick_file as pick_file_dialog;
use crate::state::{self, AppState};
use bmcl_core::{ai, crash, music, repair, themes, tools, updater};
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_opener::OpenerExt;

fn repair_context(app: &AppHandle, settings: &bmcl_core::Settings) -> repair::Context {
    let data = state::data_dir(app);
    repair::Context {
        user_data: data.clone(),
        app_dir: std::env::current_dir().unwrap_or_default(),
        settings_file: data.join("settings.json"),
        session_file: data.join("session.json"),
        game_dir: Some(
            state::resolve_game_dir(app, settings)
                .to_string_lossy()
                .to_string(),
        ),
        app_files: Vec::new(),
    }
}

#[tauri::command]
pub fn tools_clean_junk(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let game_dir = state::resolve_game_dir(&app, &settings);
    Ok(tools::clean_junk(&game_dir))
}

#[tauri::command]
pub fn tools_launch_count(app: AppHandle) -> Result<u64, String> {
    Ok(tools::get_launch_count(&state::data_dir(&app)))
}

#[tauri::command]
pub fn tools_create_shortcut(app: AppHandle) -> Result<Value, String> {
    tools::create_shortcut(&state::data_dir(&app).to_string_lossy())
}

#[tauri::command]
pub async fn download_file(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    dest_dir: Option<String>,
    file_name: Option<String>,
) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let target = match dest_dir.filter(|value| !value.trim().is_empty()) {
        Some(value) => PathBuf::from(value),
        None => state::resolve_game_dir(&app, &settings),
    };
    let handle = app.clone();
    let name = file_name.clone().unwrap_or_default();
    let result = tools::download_file(&url, &target, &name, &mut |done, total| {
        let percent = if total > 0 { done * 100 / total } else { 0 };
        let _ = handle.emit(
            "download:progress",
            json!({ "name": name.clone(), "done": done, "total": total, "percent": percent }),
        );
    })?;
    Ok(result)
}

#[tauri::command]
pub async fn download_skin(app: AppHandle, player_name: String) -> Result<Value, String> {
    let data = state::data_dir(&app);
    let dir = data.join("skins").join("downloads");
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建目录失败：{error}"))?;
    let safe: String = player_name
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '_')
        .collect();
    if safe.is_empty() {
        return Err(String::from("玩家名不合法"));
    }
    let dest = dir.join(format!("{safe}.png"));
    tools::download_skin(&safe, &dest)
}

#[tauri::command]
pub async fn net_check() -> Result<Value, String> {
    Ok(updater::check_download_allowed())
}

#[tauri::command]
pub async fn update_check(
    state: State<'_, AppState>,
    prefer_mirror: Option<bool>,
) -> Result<Value, String> {
    let _settings = state::lock(&state.settings).clone();
    updater::check_for_update(env!("CARGO_PKG_VERSION"), prefer_mirror.unwrap_or(false))
}

#[tauri::command]
pub async fn update_apply(
    app: AppHandle,
    asset: Value,
    open_folder: Option<bool>,
) -> Result<Value, String> {
    let name = asset
        .get("name")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(updater::asset_name())
        .to_string();
    let dir = state::data_dir(&app).join("update-tmp");
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建目录失败：{error}"))?;
    let dest = dir.join(&name);
    let handle = app.clone();
    let result = updater::download_asset(&asset, &dest, &mut |done, total| {
        let percent = if total > 0 { done * 100 / total } else { 0 };
        let _ = handle.emit(
            "update:progress",
            json!({ "done": done, "total": total, "percent": percent }),
        );
    })?;
    if open_folder.unwrap_or(false) {
        let _ = app
            .opener()
            .open_path(dir.to_string_lossy().to_string(), None::<&str>);
    }
    Ok(result)
}

#[tauri::command]
pub async fn repair_scan(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let ctx = repair_context(&app, &settings);
    Ok(repair::scan(&ctx))
}

#[tauri::command]
pub async fn repair_run(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let ctx = repair_context(&app, &settings);
    let result = repair::repair(&ctx);
    // 修复可能改写了 settings.json，重新载入
    let data = state::data_dir(&app);
    let reloaded = state::read_settings(&data);
    *state::lock(&state.settings) = reloaded;
    Ok(result)
}

#[tauri::command]
pub fn theme_presets() -> Result<Vec<Value>, String> {
    Ok(themes::list())
}

#[tauri::command]
pub async fn wallpaper_pick(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let picked = pick_file_dialog(&app, "选择背景图片或视频")?;
    let Some(source) = picked else {
        return Ok(json!({ "canceled": true }));
    };
    let path = PathBuf::from(&source);
    let ext = path
        .extension()
        .map(|value| value.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let video = matches!(ext.as_str(), "mp4" | "webm" | "ogv" | "mkv" | "mov");
    let image = matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "avif"
    );
    if !video && !image {
        return Err(String::from("只支持常见图片或视频格式"));
    }
    let size = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
    if size > 300 * 1024 * 1024 {
        return Err(String::from("背景文件不能超过 300 MB"));
    }
    let dir = state::data_dir(&app).join("wallpapers");
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建目录失败：{error}"))?;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with("wallpaper") {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    let target = dir.join(format!("wallpaper.{ext}"));
    std::fs::copy(&path, &target).map_err(|error| format!("复制背景失败：{error}"))?;
    let url_path = format!("wallpaper.{ext}");
    let mut settings = state::lock(&state.settings).clone();
    settings.extra.insert(
        "wallpaper".into(),
        json!({
            "path": target.to_string_lossy(),
            "file": url_path,
            "type": if video { "video" } else { "image" }
        }),
    );
    let saved = state::write_settings(&state::data_dir(&app), &settings)?;
    *state::lock(&state.settings) = saved;
    Ok(json!({
        "canceled": false,
        "path": target.to_string_lossy(),
        "type": if video { "video" } else { "image" }
    }))
}

#[tauri::command]
pub fn wallpaper_clear(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let dir = state::data_dir(&app).join("wallpapers");
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    let mut settings = state::lock(&state.settings).clone();
    settings.extra.remove("wallpaper");
    let saved = state::write_settings(&state::data_dir(&app), &settings)?;
    *state::lock(&state.settings) = saved;
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub async fn ai_chat(payload: Value) -> Result<Value, String> {
    ai::chat(&payload)
}

#[tauri::command]
pub async fn ai_crash(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: Option<Value>,
) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let game_dir = state::resolve_game_dir(&app, &settings);
    let exit_code = payload
        .as_ref()
        .and_then(|value| value.get("exitCode"))
        .and_then(Value::as_i64)
        .map(|value| value as i32);
    let report = crash::diagnose_game_dir(&game_dir, exit_code);
    let log_tail = payload
        .as_ref()
        .and_then(|value| value.get("logTail"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let question = ai::build_crash_question(&report, &log_tail);
    let mut request = payload.unwrap_or_else(|| json!({}));
    if let Some(map) = request.as_object_mut() {
        map.insert(
            "messages".into(),
            json!([{ "role": "user", "content": question }]),
        );
    }
    let answer = ai::chat(&request)?;
    Ok(json!({ "report": report, "question": question, "answer": answer }))
}

#[tauri::command]
pub async fn music_search(
    keyword: String,
    page: Option<u64>,
    source: Option<String>,
) -> Result<Vec<Value>, String> {
    music::search(&keyword, page.unwrap_or(1), &source.unwrap_or_else(|| String::from("bilibili")))
}

#[tauri::command]
pub async fn music_resolve(id: String, source: Option<String>) -> Result<Value, String> {
    music::resolve_audio(&id, &source.unwrap_or_else(|| String::from("bilibili")))
}
