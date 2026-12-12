use crate::state::{self, AppState};
use bmcl_core::Settings;
use serde_json::{Map, Value};
use tauri::{AppHandle, State};

const VERSION_KEYS: &[&str] = &["memoryMB", "javaPath", "playerName", "versionIsolation"];

fn as_value(settings: &Settings) -> Value {
    serde_json::to_value(settings).unwrap_or(Value::Object(Map::new()))
}

fn from_value(value: Value) -> Result<Settings, String> {
    serde_json::from_value(value).map_err(|error| format!("设置格式不正确：{error}"))
}

fn version_settings_map(settings: &Settings) -> Map<String, Value> {
    settings
        .extra
        .get("versionSettings")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

/// 把版本级设置合并到全局设置上。
fn for_version(settings: &Settings, version_id: &str) -> Settings {
    let mut value = as_value(settings);
    let patch = version_settings_map(settings)
        .get(version_id)
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    if let Some(target) = value.as_object_mut() {
        for (key, item) in patch {
            target.insert(key, item);
        }
    }
    from_value(value).unwrap_or_else(|_| settings.clone())
}

#[tauri::command]
pub fn settings_get(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let mut settings = state::lock(&state.settings).clone();
    settings.game_dir = state::resolve_game_dir(&app, &settings)
        .to_string_lossy()
        .to_string();
    Ok(as_value(&settings))
}

#[tauri::command]
pub fn settings_save(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: Value,
) -> Result<Value, String> {
    let current = state::lock(&state.settings).clone();
    let mut merged = as_value(&current);
    if let (Some(target), Some(patch)) = (merged.as_object_mut(), settings.as_object()) {
        for (key, value) in patch {
            target.insert(key.clone(), value.clone());
        }
    }
    let parsed = from_value(merged)?;
    let saved = state::write_settings(&state::data_dir(&app), &parsed)?;
    *state::lock(&state.settings) = saved.clone();
    Ok(as_value(&saved))
}

#[tauri::command]
pub fn settings_get_version(
    state: State<'_, AppState>,
    version_id: String,
) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    Ok(as_value(&for_version(&settings, version_id.trim())))
}

#[tauri::command]
pub fn settings_save_version(
    app: AppHandle,
    state: State<'_, AppState>,
    version_id: String,
    patch: Value,
) -> Result<Value, String> {
    let id = version_id.trim();
    if id.is_empty() {
        return Err(String::from("缺少版本 ID"));
    }
    let mut settings = state::lock(&state.settings).clone();
    let mut map = version_settings_map(&settings);
    let mut entry = map
        .get(id)
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    if let Some(patch) = patch.as_object() {
        for key in VERSION_KEYS {
            if let Some(value) = patch.get(*key) {
                entry.insert((*key).to_string(), value.clone());
            }
        }
    }
    map.insert(id.to_string(), Value::Object(entry));
    settings
        .extra
        .insert("versionSettings".into(), Value::Object(map));
    let saved = state::write_settings(&state::data_dir(&app), &settings)?;
    *state::lock(&state.settings) = saved.clone();
    Ok(as_value(&for_version(&saved, id)))
}

#[tauri::command]
pub fn settings_clear_version(
    app: AppHandle,
    state: State<'_, AppState>,
    version_id: String,
) -> Result<Value, String> {
    let id = version_id.trim();
    let mut settings = state::lock(&state.settings).clone();
    let mut map = version_settings_map(&settings);
    map.remove(id);
    settings
        .extra
        .insert("versionSettings".into(), Value::Object(map));
    let saved = state::write_settings(&state::data_dir(&app), &settings)?;
    *state::lock(&state.settings) = saved.clone();
    Ok(as_value(&saved))
}
