use crate::state::{self, AppState};
use bmcl_core::{mods, paths, tools};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_opener::OpenerExt;

fn instance_dir(app: &AppHandle, settings: &bmcl_core::Settings, version_id: &str) -> std::path::PathBuf {
    let game_dir = state::resolve_game_dir(app, settings);
    let id = if version_id.trim().is_empty() {
        settings.version_id.clone()
    } else {
        version_id.to_string()
    };
    paths::instance_dir(&game_dir, &id, &settings.version_isolation)
}

#[tauri::command]
pub async fn mods_search(
    state: State<'_, AppState>,
    query: String,
    options: Option<Value>,
) -> Result<Vec<Value>, String> {
    let settings = state::lock(&state.settings).clone();
    let mut opts = options.unwrap_or_else(|| json!({}));
    if let Some(map) = opts.as_object_mut() {
        if !map.contains_key("apiKey") {
            map.insert(
                "apiKey".into(),
                settings
                    .extra
                    .get("curseforgeApiKey")
                    .cloned()
                    .unwrap_or(Value::String(String::new())),
            );
        }
        if !map.contains_key("gameVersion") {
            map.insert(
                "gameVersion".into(),
                Value::String(settings.version_id.clone()),
            );
        }
    }
    mods::search_projects(&query, &opts)
}

#[tauri::command]
pub async fn mods_versions(
    state: State<'_, AppState>,
    source: String,
    project_id: String,
    game_version: Option<String>,
) -> Result<Vec<Value>, String> {
    let settings = state::lock(&state.settings).clone();
    let api_key = settings
        .extra
        .get("curseforgeApiKey")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let version = game_version.unwrap_or_default();
    mods::project_files(&source, &project_id, &version, &api_key)
}

#[tauri::command]
pub async fn mods_install(
    app: AppHandle,
    state: State<'_, AppState>,
    mod_version: Value,
    project_type: Option<String>,
    version_id: Option<String>,
) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let target = instance_dir(&app, &settings, version_id.as_deref().unwrap_or(""));
    let url = mod_version
        .get("fileUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let file_name = mod_version
        .get("fileName")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let kind = project_type
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| {
            mod_version
                .get("projectType")
                .and_then(Value::as_str)
                .unwrap_or("mod")
                .to_string()
        });
    let handle = app.clone();
    let name = file_name.clone();
    let result = mods::install_mod(&url, &file_name, &target, &kind, &mut |done, total| {
        let percent = if total > 0 { done * 100 / total } else { 0 };
        let _ = handle.emit(
            "download:progress",
            json!({ "name": name.clone(), "done": done, "total": total, "percent": percent, "kind": kind.clone() }),
        );
    })?;
    Ok(result)
}

#[tauri::command]
pub fn mods_list(
    app: AppHandle,
    state: State<'_, AppState>,
    kind: Option<String>,
    version_id: Option<String>,
) -> Result<Vec<Value>, String> {
    let settings = state::lock(&state.settings).clone();
    let target = instance_dir(&app, &settings, version_id.as_deref().unwrap_or(""));
    Ok(tools::list_installed_mods(
        &target,
        &kind.unwrap_or_else(|| String::from("mod")),
    ))
}

#[tauri::command]
pub fn mods_open_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    kind: Option<String>,
    version_id: Option<String>,
) -> Result<String, String> {
    let settings = state::lock(&state.settings).clone();
    let target = instance_dir(&app, &settings, version_id.as_deref().unwrap_or(""))
        .join(tools::project_dir_name(
            &kind.unwrap_or_else(|| String::from("mod")),
        ));
    std::fs::create_dir_all(&target).map_err(|error| format!("创建目录失败：{error}"))?;
    let text = target.to_string_lossy().to_string();
    app.opener()
        .open_path(text.clone(), None::<&str>)
        .map_err(|error| format!("打开目录失败：{error}"))?;
    Ok(text)
}
