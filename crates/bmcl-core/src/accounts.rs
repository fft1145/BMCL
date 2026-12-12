//! 账号管理：离线账号与微软正版账号的增删改查、切换。

use md5::{Digest, Md5};
use rand::Rng;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

pub fn accounts_file(dir: &Path) -> PathBuf {
    dir.join("accounts.json")
}

/// 生成离线 UUID（等价 Java UUID.nameUUIDFromBytes("OfflinePlayer:<name>")）。
pub fn offline_uuid(name: &str) -> String {
    let mut hasher = Md5::new();
    hasher.update(format!("OfflinePlayer:{name}").as_bytes());
    let mut hash = hasher.finalize();
    hash[6] = (hash[6] & 0x0f) | 0x30;
    hash[8] = (hash[8] & 0x3f) | 0x80;
    let hex = hash
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

pub fn load(dir: &Path) -> Value {
    let text = fs::read_to_string(accounts_file(dir)).unwrap_or_default();
    let data: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let accounts = data
        .get("accounts")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    json!({
        "active": data.get("active").and_then(Value::as_str).unwrap_or(""),
        "accounts": accounts
    })
}

pub fn list(dir: &Path) -> Value {
    load(dir)
}

pub fn save(dir: &Path, data: &Value) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|error| format!("创建目录失败：{error}"))?;
    let text = serde_json::to_string_pretty(data).map_err(|error| error.to_string())?;
    fs::write(accounts_file(dir), text).map_err(|error| format!("保存账号失败：{error}"))
}

fn accounts_of(data: &Value) -> Vec<Value> {
    data.get("accounts")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

pub fn active(dir: &Path) -> Option<Value> {
    let data = load(dir);
    let id = data
        .get("active")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let list = accounts_of(&data);
    list.iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(id.as_str()))
        .cloned()
        .or_else(|| list.first().cloned())
}

pub fn get_by_id(dir: &Path, account_id: &str) -> Option<Value> {
    accounts_of(&load(dir))
        .into_iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(account_id))
}

fn now() -> String {
    chrono::Local::now().to_rfc3339()
}

pub fn add_offline(dir: &Path, player_name: &str) -> Result<Value, String> {
    let name = player_name.trim();
    if name.is_empty() {
        return Err(String::from("玩家名不能为空"));
    }
    if name.chars().count() > 16 {
        return Err(String::from("玩家名不能超过 16 个字符"));
    }
    if !name
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
    {
        return Err(String::from("玩家名只能包含字母、数字和下划线"));
    }
    let mut data = load(dir);
    let mut list = accounts_of(&data);
    let existing = list.iter().find(|item| {
        item.get("name")
            .and_then(Value::as_str)
            .map(|value| value.eq_ignore_ascii_case(name))
            .unwrap_or(false)
    });
    let active_id = match existing {
        Some(item) => item
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        None => {
            let random: String = {
                let mut rng = rand::thread_rng();
                (0..3)
                    .map(|_| format!("{:02x}", rng.gen::<u8>()))
                    .collect()
            };
            let id = format!(
                "offline-{}-{}",
                chrono::Local::now().timestamp_millis(),
                random
            );
            list.push(json!({
                "id": id,
                "type": "offline",
                "name": name,
                "uuid": offline_uuid(name),
                "createdAt": now()
            }));
            data["accounts"] = Value::Array(list);
            id
        }
    };
    data["active"] = Value::String(active_id);
    save(dir, &data)?;
    active(dir).ok_or_else(|| String::from("添加账号失败"))
}

/// 保存 / 更新微软正版账号（同一 UUID 覆盖），并设为当前。
pub fn upsert_microsoft(dir: &Path, profile: &Value) -> Result<Value, String> {
    let uuid = profile
        .get("uuid")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let name = profile
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if uuid.is_empty() || name.is_empty() {
        return Err(String::from("正版账号信息不完整"));
    }
    let mut data = load(dir);
    let mut list = accounts_of(&data);
    let id = format!("ms-{uuid}");
    let index = list.iter().position(|item| {
        item.get("id").and_then(Value::as_str) == Some(id.as_str())
            || (item.get("type").and_then(Value::as_str) == Some("microsoft")
                && item.get("uuid").and_then(Value::as_str) == Some(uuid.as_str()))
    });
    let created_at = index
        .and_then(|position| list[position].get("createdAt").cloned())
        .and_then(|value| value.as_str().map(|text| text.to_string()))
        .unwrap_or_else(now);
    let mut account = profile.clone();
    if let Some(map) = account.as_object_mut() {
        map.insert("id".into(), Value::String(id.clone()));
        map.insert("type".into(), Value::String("microsoft".into()));
        map.insert("accountType".into(), Value::String("microsoft".into()));
        map.insert("createdAt".into(), Value::String(created_at));
        map.insert("updatedAt".into(), Value::String(now()));
    }
    match index {
        Some(position) => list[position] = account.clone(),
        None => list.push(account.clone()),
    }
    data["accounts"] = Value::Array(list);
    data["active"] = Value::String(id);
    save(dir, &data)?;
    Ok(account)
}

pub fn remove(dir: &Path, account_id: &str) -> Value {
    let mut data = load(dir);
    let mut list = accounts_of(&data);
    list.retain(|item| item.get("id").and_then(Value::as_str) != Some(account_id));
    let active_now = data
        .get("active")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if active_now == account_id {
        let next = list
            .first()
            .and_then(|item| item.get("id"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        data["active"] = Value::String(next);
    }
    data["accounts"] = Value::Array(list);
    let _ = save(dir, &data);
    data
}

pub fn set_active(dir: &Path, account_id: &str) -> Option<Value> {
    let mut data = load(dir);
    let list = accounts_of(&data);
    if list
        .iter()
        .any(|item| item.get("id").and_then(Value::as_str) == Some(account_id))
    {
        data["active"] = Value::String(account_id.to_string());
        let _ = save(dir, &data);
    }
    active(dir)
}
