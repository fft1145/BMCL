use crate::state::{self, AppState};
use bmcl_core::{paths, versions, Settings};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionState {
    pub game_dir: String,
    pub valid: bool,
    pub versions: Vec<versions::VersionInfo>,
    pub candidates: Vec<String>,
}

fn build_state(app: &AppHandle, settings: &Settings) -> VersionState {
    let game_dir = state::resolve_game_dir(app, settings);
    let text = game_dir.to_string_lossy().to_string();
    let candidates = paths::candidate_dirs(&settings.extra_game_dirs)
        .into_iter()
        .filter(|(path, _)| paths::is_valid_game_dir(&path.to_string_lossy()))
        .map(|(path, _)| path.to_string_lossy().to_string())
        .collect();
    VersionState {
        valid: paths::is_valid_game_dir(&text),
        versions: versions::scan(&text),
        game_dir: text,
        candidates,
    }
}

#[tauri::command]
pub fn versions_list(app: AppHandle, state: State<'_, AppState>) -> Result<VersionState, String> {
    let settings = state::lock(&state.settings).clone();
    Ok(build_state(&app, &settings))
}

/// 重新探测游戏目录后刷新列表；玩家把目录换了位置也能自动跟上。
#[tauri::command]
pub fn versions_rescan(app: AppHandle, state: State<'_, AppState>) -> Result<VersionState, String> {
    let mut settings = state::lock(&state.settings).clone();
    if !paths::is_valid_game_dir(&settings.game_dir) {
        settings.game_dir = state::resolve_game_dir(&app, &settings)
            .to_string_lossy()
            .to_string();
        *state::lock(&state.settings) = settings.clone();
        let data = state::data_dir(&app);
        state::write_settings(&data, &settings)?;
    }
    Ok(build_state(&app, &settings))
}

#[tauri::command]
pub fn game_scan_dirs(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let settings = state::lock(&state.settings).clone();
    Ok(build_state(&app, &settings).candidates)
}

#[tauri::command]
pub fn game_set_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    dir: String,
) -> Result<Settings, String> {
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        return Err(String::from("游戏目录不能为空"));
    }
    let normalized = paths::normalize_game_dir(trimmed);
    if !normalized.is_dir() {
        return Err(format!("目录不存在：{}", normalized.display()));
    }
    let mut settings = state::lock(&state.settings).clone();
    settings.game_dir = normalized.to_string_lossy().to_string();
    let data = state::data_dir(&app);
    let saved = state::write_settings(&data, &settings)?;
    *state::lock(&state.settings) = saved.clone();
    Ok(saved)
}

/// 远程版本清单（用于「下载」页）。
#[tauri::command]
pub async fn versions_remote(state: State<'_, AppState>) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let remote = bmcl_core::manifest::fetch_manifest(&settings.source)?;
    Ok(json!({
        "source": remote.source,
        "latest": remote.latest,
        "versions": remote.versions
    }))
}

fn remember_version(app: &AppHandle, state: &State<'_, AppState>, version_id: &str) {
    let mut settings = state::lock(&state.settings).clone();
    settings.version_id = version_id.to_string();
    if let Ok(saved) = state::write_settings(&state::data_dir(app), &settings) {
        *state::lock(&state.settings) = saved;
    }
}

#[tauri::command]
pub async fn versions_install(
    app: AppHandle,
    state: State<'_, AppState>,
    version_id: String,
) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let game_dir = state::resolve_game_dir(&app, &settings);
    let source = settings.source.clone();
    let handle = app.clone();
    let progress = move |stage: &str, done: usize, total: usize| {
        let _ = handle.emit(
            "install:progress",
            json!({ "stage": stage, "done": done, "total": total }),
        );
    };
    let result = bmcl_core::install::install_version(&game_dir, &version_id, &source, &progress)?;
    remember_version(&app, &state, &version_id);
    Ok(result)
}

#[tauri::command]
pub async fn versions_install_fabric(
    app: AppHandle,
    state: State<'_, AppState>,
    game_version: String,
    loader_version: String,
) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let game_dir = state::resolve_game_dir(&app, &settings);
    let source = settings.source.clone();
    let handle = app.clone();
    let progress = move |stage: &str, done: usize, total: usize| {
        let _ = handle.emit(
            "install:progress",
            json!({ "stage": stage, "done": done, "total": total }),
        );
    };
    let result = bmcl_core::install::install_fabric(
        &game_dir,
        &game_version,
        &loader_version,
        &source,
        &progress,
    )?;
    if let Some(id) = result.get("versionId").and_then(Value::as_str) {
        remember_version(&app, &state, id);
    }
    Ok(result)
}

#[tauri::command]
pub async fn versions_install_forge(
    app: AppHandle,
    state: State<'_, AppState>,
    game_version: String,
    loader: String,
    loader_version: String,
) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let game_dir = state::resolve_game_dir(&app, &settings);
    let source = settings.source.clone();
    let java_path = settings.java_path.clone();
    let handle = app.clone();
    let progress = move |stage: &str, done: usize, total: usize| {
        let _ = handle.emit(
            "install:progress",
            json!({ "stage": stage, "done": done, "total": total }),
        );
    };
    let log_handle = app.clone();
    let log = move |line: &str| {
        let _ = log_handle.emit("game:log", line.to_string());
    };
    let result = bmcl_core::install::install_forge(
        &game_dir,
        &game_version,
        &loader,
        &loader_version,
        &java_path,
        &source,
        &progress,
        &log,
    )?;
    if let Some(id) = result.get("versionId").and_then(Value::as_str) {
        remember_version(&app, &state, id);
    }
    Ok(result)
}

#[tauri::command]
pub async fn versions_install_optifine(
    app: AppHandle,
    state: State<'_, AppState>,
    game_version: String,
    loader_version: String,
) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let game_dir = state::resolve_game_dir(&app, &settings);
    let source = settings.source.clone();
    let java_path = settings.java_path.clone();
    let handle = app.clone();
    let progress = move |stage: &str, done: usize, total: usize| {
        let _ = handle.emit(
            "install:progress",
            json!({ "stage": stage, "done": done, "total": total }),
        );
    };
    let log_handle = app.clone();
    let log = move |line: &str| {
        let _ = log_handle.emit("game:log", line.to_string());
    };
    let result = bmcl_core::install::install_optifine(
        &game_dir,
        &game_version,
        &loader_version,
        &java_path,
        &source,
        &progress,
        &log,
    )?;
    if let Some(id) = result.get("versionId").and_then(Value::as_str) {
        remember_version(&app, &state, id);
    }
    Ok(result)
}

#[tauri::command]
pub async fn forge_loaders(game_version: String, loader: String) -> Result<Vec<Value>, String> {
    bmcl_core::install::list_forge_loaders(&game_version, &loader)
}

#[tauri::command]
pub async fn fabric_loaders(game_version: String) -> Result<Vec<Value>, String> {
    bmcl_core::install::list_fabric_loaders(&game_version)
}

#[tauri::command]
pub async fn optifine_loaders(game_version: String) -> Result<Vec<Value>, String> {
    bmcl_core::install::list_optifine_loaders(&game_version)
}

#[tauri::command]
pub fn versions_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    version_id: String,
) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let game_dir = state::resolve_game_dir(&app, &settings);
    let result = bmcl_core::tools::delete_version(
        &paths::versions_dir(&game_dir),
        &version_id,
    )?;
    if settings.version_id == version_id {
        let mut next = settings;
        next.version_id = String::new();
        if let Ok(saved) = state::write_settings(&state::data_dir(&app), &next) {
            *state::lock(&state.settings) = saved;
        }
    }
    Ok(result)
}

#[tauri::command]
pub fn saves_list(
    app: AppHandle,
    state: State<'_, AppState>,
    version_id: Option<String>,
) -> Result<Vec<Value>, String> {
    let settings = state::lock(&state.settings).clone();
    let game_dir = state::resolve_game_dir(&app, &settings);
    let id = version_id
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| settings.version_id.clone());
    let instance = paths::instance_dir(&game_dir, &id, &settings.version_isolation);
    Ok(bmcl_core::tools::list_saves(&instance))
}
