use crate::commands::app::pick_file as pick_file_dialog;
use crate::state::{self, AppState};
use bmcl_core::{accounts, microsoft, skin_store};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, State};

fn flows() -> &'static Mutex<HashMap<String, Value>> {
    static FLOWS: OnceLock<Mutex<HashMap<String, Value>>> = OnceLock::new();
    FLOWS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn client_id(settings: &bmcl_core::Settings) -> String {
    settings
        .extra
        .get("msClientId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn token_of(account: &Value) -> String {
    account
        .get("accessToken")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn sync_player_name(app: &AppHandle, state: &State<'_, AppState>) {
    let active = accounts::active(&state::data_dir(app));
    let name = active
        .and_then(|account| {
            account
                .get("name")
                .and_then(Value::as_str)
                .map(|text| text.to_string())
        })
        .unwrap_or_default();
    if name.is_empty() {
        return;
    }
    let mut settings = state::lock(&state.settings).clone();
    if settings.player_name == name {
        return;
    }
    settings.player_name = name;
    if let Ok(saved) = state::write_settings(&state::data_dir(app), &settings) {
        *state::lock(&state.settings) = saved;
    }
}

#[tauri::command]
pub fn account_list(app: AppHandle) -> Result<Value, String> {
    Ok(accounts::list(&state::data_dir(&app)))
}

#[tauri::command]
pub fn account_active(app: AppHandle) -> Result<Option<Value>, String> {
    Ok(accounts::active(&state::data_dir(&app)))
}

#[tauri::command]
pub fn account_add(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
) -> Result<Value, String> {
    let account = accounts::add_offline(&state::data_dir(&app), &name)?;
    sync_player_name(&app, &state);
    Ok(account)
}

#[tauri::command]
pub fn account_remove(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Value, String> {
    let data = accounts::remove(&state::data_dir(&app), &id);
    sync_player_name(&app, &state);
    Ok(data)
}

#[tauri::command]
pub fn account_set_active(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Value, String> {
    let active = accounts::set_active(&state::data_dir(&app), &id)
        .ok_or_else(|| String::from("账号不存在"))?;
    sync_player_name(&app, &state);
    Ok(active)
}

#[tauri::command]
pub async fn account_ms_start(state: State<'_, AppState>) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let flow = microsoft::request_device_code(&client_id(&settings))?;
    let flow_id = format!("flow-{}", chrono::Utc::now().timestamp_millis());
    let interval = flow.get("interval").and_then(Value::as_u64).unwrap_or(5);
    let expires = flow.get("expiresIn").and_then(Value::as_u64).unwrap_or(900);
    if let Ok(mut map) = flows().lock() {
        map.insert(
            flow_id.clone(),
            json!({
                "clientId": flow.get("clientId").and_then(Value::as_str).unwrap_or(""),
                "deviceCode": flow.get("deviceCode").and_then(Value::as_str).unwrap_or(""),
                "interval": interval,
                "expiresAt": chrono::Utc::now().timestamp_millis() + (expires as i64) * 1000
            }),
        );
    }
    Ok(json!({
        "flowId": flow_id,
        "userCode": flow.get("userCode").cloned().unwrap_or(Value::Null),
        "verificationUri": flow.get("verificationUri").cloned().unwrap_or(Value::Null),
        "expiresIn": expires,
        "interval": interval,
        "message": flow.get("message").cloned().unwrap_or(Value::Null)
    }))
}

#[tauri::command]
pub async fn account_ms_poll(
    app: AppHandle,
    state: State<'_, AppState>,
    flow_id: String,
) -> Result<Value, String> {
    let flow = {
        let map = flows()
            .lock()
            .map_err(|_| String::from("登录流程状态异常，请重新发起登录"))?;
        map.get(&flow_id).cloned()
    }
    .ok_or_else(|| String::from("登录流程已失效，请重新发起登录"))?;
    let expires_at = flow.get("expiresAt").and_then(Value::as_i64).unwrap_or(0);
    if expires_at > 0 && chrono::Utc::now().timestamp_millis() > expires_at {
        if let Ok(mut map) = flows().lock() {
            map.remove(&flow_id);
        }
        return Err(String::from("设备代码已过期，请重新发起登录"));
    }
    let device_code = flow
        .get("deviceCode")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let cid = flow
        .get("clientId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let interval = flow.get("interval").and_then(Value::as_u64).unwrap_or(5);
    let polled = microsoft::poll_device_code(&cid, &device_code, interval)?;
    if polled.get("pending").and_then(Value::as_bool) == Some(true) {
        return Ok(json!({
            "pending": true,
            "slowDown": polled.get("slowDown").cloned().unwrap_or(Value::Bool(false)),
            "interval": polled.get("interval").cloned().unwrap_or(json!(interval))
        }));
    }
    let account = microsoft::complete_login(&polled)?;
    let saved = accounts::upsert_microsoft(&state::data_dir(&app), &account)?;
    sync_player_name(&app, &state);
    if let Ok(mut map) = flows().lock() {
        map.remove(&flow_id);
    }
    Ok(json!({ "pending": false, "account": saved }))
}

#[tauri::command]
pub fn account_ms_cancel(flow_id: String) -> Result<Value, String> {
    if let Ok(mut map) = flows().lock() {
        map.remove(&flow_id);
    }
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub async fn account_refresh(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Value, String> {
    let data = state::data_dir(&app);
    let account =
        accounts::get_by_id(&data, &id).ok_or_else(|| String::from("账号不存在"))?;
    let settings = state::lock(&state.settings).clone();
    let refreshed = microsoft::refresh_account(&account, &client_id(&settings))?;
    let saved = accounts::upsert_microsoft(&data, &refreshed)?;
    sync_player_name(&app, &state);
    Ok(saved)
}

fn current_token(app: &AppHandle) -> Result<String, String> {
    let account = accounts::active(&state::data_dir(app))
        .ok_or_else(|| String::from("请先添加并选择一个账号"))?;
    if account.get("type").and_then(Value::as_str) != Some("microsoft") {
        return Err(String::from("只有微软正版账号可以更换皮肤"));
    }
    let token = token_of(&account);
    if token.is_empty() {
        return Err(String::from("登录状态已失效，请刷新账号后重试"));
    }
    Ok(token)
}

#[tauri::command]
pub async fn account_skin_upload(
    app: AppHandle,
    variant: String,
    file_path: Option<String>,
) -> Result<Value, String> {
    let token = current_token(&app)?;
    let path = match file_path.filter(|value| !value.trim().is_empty()) {
        Some(value) => value,
        None => pick_file_dialog(&app, "选择皮肤图片（PNG）")?
            .ok_or_else(|| String::from("没有选择皮肤文件"))?,
    };
    let bytes = std::fs::read(&path).map_err(|error| format!("读取皮肤失败：{error}"))?;
    if bytes.len() < 8 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" {
        return Err(String::from("皮肤必须是 PNG 图片"));
    }
    microsoft::upload_skin(&token, &path, &variant)?;
    let name = std::path::Path::new(&path)
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| String::from("皮肤"));
    let account = accounts::active(&state::data_dir(&app))
        .and_then(|item| item.get("name").and_then(Value::as_str).map(|text| text.to_string()))
        .unwrap_or_default();
    let record = skin_store::add(
        &state::data_dir(&app),
        &path,
        &name,
        &variant,
        "upload",
        &account,
    )?;
    Ok(json!({ "ok": true, "record": record }))
}

#[tauri::command]
pub async fn account_skin_reset(app: AppHandle) -> Result<Value, String> {
    let token = current_token(&app)?;
    microsoft::reset_skin(&token)
}

#[tauri::command]
pub fn skin_history(app: AppHandle) -> Result<Vec<Value>, String> {
    Ok(skin_store::list(&state::data_dir(&app)))
}

#[tauri::command]
pub fn skin_remove_history(app: AppHandle, id: String) -> Result<Value, String> {
    Ok(skin_store::remove(&state::data_dir(&app), &id))
}

#[tauri::command]
pub async fn skin_apply_history(
    app: AppHandle,
    id: String,
    variant: String,
) -> Result<Value, String> {
    let token = current_token(&app)?;
    let record = skin_store::get(&state::data_dir(&app), &id)
        .ok_or_else(|| String::from("这条皮肤记录已不存在"))?;
    let file = record
        .get("file")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if file.is_empty() || !std::path::Path::new(&file).is_file() {
        return Err(String::from("皮肤文件已被删除，请重新上传"));
    }
    let use_variant = if variant.trim().is_empty() {
        record
            .get("variant")
            .and_then(Value::as_str)
            .unwrap_or("classic")
            .to_string()
    } else {
        variant
    };
    microsoft::upload_skin(&token, &file, &use_variant)?;
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub async fn skin_capes(app: AppHandle) -> Result<Vec<Value>, String> {
    let token = current_token(&app)?;
    microsoft::list_capes(&token)
}

#[tauri::command]
pub async fn skin_set_cape(app: AppHandle, cape_id: String) -> Result<Value, String> {
    let token = current_token(&app)?;
    let result = microsoft::set_cape(&token, &cape_id)?;
    let account = accounts::active(&state::data_dir(&app))
        .and_then(|item| item.get("name").and_then(Value::as_str).map(|text| text.to_string()))
        .unwrap_or_default();
    skin_store::add_cape_record(&state::data_dir(&app), &cape_id, "", "", &account);
    Ok(result)
}

#[tauri::command]
pub async fn skin_clear_cape(app: AppHandle) -> Result<Value, String> {
    let token = current_token(&app)?;
    microsoft::clear_cape(&token)
}

#[tauri::command]
pub fn skin_current_file(app: AppHandle) -> Result<Option<String>, String> {
    let list = skin_store::list(&state::data_dir(&app));
    Ok(list
        .first()
        .and_then(|item| item.get("file").and_then(Value::as_str).map(|text| text.to_string())))
}
