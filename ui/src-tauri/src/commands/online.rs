use crate::state::{self, AppState};
use bmcl_core::{accounts, online};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

fn machine_id(app: &AppHandle) -> String {
    let data = state::data_dir(app);
    let file = data.join("easytier-id");
    if let Ok(text) = std::fs::read_to_string(&file) {
        let trimmed = text.trim().to_string();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    let stamp = chrono::Utc::now().timestamp_millis();
    let id = format!("{stamp:x}-{:x}", std::process::id());
    let _ = std::fs::create_dir_all(&data);
    let _ = std::fs::write(&file, &id);
    id
}

fn username(app: &AppHandle, settings: &bmcl_core::Settings) -> String {
    if let Some(account) = accounts::active(&state::data_dir(app)) {
        if let Some(name) = account.get("name").and_then(Value::as_str) {
            if !name.trim().is_empty() {
                return name.trim().to_string();
            }
        }
    }
    let name = settings.player_name.trim();
    if name.is_empty() {
        String::from("BMCL")
    } else {
        name.to_string()
    }
}

fn prepare(app: &AppHandle) {
    let data = state::data_dir(app);
    online::configure(&data.to_string_lossy(), &machine_id(app));
}

#[tauri::command]
pub async fn online_join(
    app: AppHandle,
    state: State<'_, AppState>,
    code: String,
) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    prepare(&app);
    let result = online::join(&code, &username(&app, &settings))?;
    let _ = app.emit("online:status", online::status());
    Ok(result)
}

#[tauri::command]
pub async fn online_host(
    app: AppHandle,
    state: State<'_, AppState>,
    port: u64,
) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    prepare(&app);
    let result = online::host(port as u16, &username(&app, &settings))?;
    let _ = app.emit("online:status", online::status());
    Ok(result)
}

#[tauri::command]
pub fn online_stop(app: AppHandle) -> Result<Value, String> {
    online::stop();
    let _ = app.emit("online:status", online::status());
    Ok(serde_json::json!({ "ok": true }))
}

#[tauri::command]
pub fn online_status() -> Result<Value, String> {
    Ok(online::status())
}
