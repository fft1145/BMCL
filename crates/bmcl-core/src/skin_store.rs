//! 皮肤 / 披风历史记录：每次上传的皮肤都会留一份副本，随时可以切回。

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

pub fn store_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("skins")
}

fn index_file(data_dir: &Path) -> PathBuf {
    store_dir(data_dir).join("history.json")
}

fn load_index(data_dir: &Path) -> Value {
    let text = fs::read_to_string(index_file(data_dir)).unwrap_or_default();
    let data: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if data.get("items").and_then(Value::as_array).is_some() {
        data
    } else {
        json!({ "items": [] })
    }
}

fn save_index(data_dir: &Path, data: &Value) -> Result<(), String> {
    fs::create_dir_all(store_dir(data_dir))
        .map_err(|error| format!("创建皮肤目录失败：{error}"))?;
    let text = serde_json::to_string_pretty(data).map_err(|error| error.to_string())?;
    fs::write(index_file(data_dir), text).map_err(|error| format!("保存皮肤记录失败：{error}"))
}

pub fn list(data_dir: &Path) -> Vec<Value> {
    let mut items = load_index(data_dir)
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    items.sort_by(|a, b| {
        b.get("at")
            .and_then(Value::as_str)
            .unwrap_or("")
            .cmp(a.get("at").and_then(Value::as_str).unwrap_or(""))
    });
    items
}

/// 把一个皮肤 PNG 复制进历史库。
pub fn add(
    data_dir: &Path,
    source_file: &str,
    name: &str,
    variant: &str,
    source: &str,
    account: &str,
) -> Result<Value, String> {
    let path = Path::new(source_file);
    if !path.is_file() {
        return Err(String::from("皮肤文件不存在"));
    }
    let meta = fs::metadata(path).map_err(|error| error.to_string())?;
    if meta.len() > 5 * 1024 * 1024 {
        return Err(String::from("皮肤文件不能超过 5 MB"));
    }
    let dir = store_dir(data_dir);
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let random: String = {
        use rand::Rng;
        let mut rng = rand::thread_rng();
        (0..3).map(|_| format!("{:02x}", rng.gen::<u8>())).collect()
    };
    let id = format!("skin-{}-{}", chrono::Local::now().timestamp_millis(), random);
    let dest = dir.join(format!("{id}.png"));
    fs::copy(path, &dest).map_err(|error| format!("复制皮肤失败：{error}"))?;
    let item = json!({
        "id": id,
        "name": if name.trim().is_empty() {
            path.file_name().map(|value| value.to_string_lossy().to_string()).unwrap_or_default()
        } else {
            name.trim().to_string()
        },
        "variant": if variant == "slim" { "slim" } else { "classic" },
        "source": if source.trim().is_empty() { "local" } else { source },
        "account": account,
        "file": dest.to_string_lossy(),
        "at": chrono::Utc::now().to_rfc3339()
    });
    let mut data = load_index(data_dir);
    let mut items = data
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    items.push(item.clone());
    if items.len() > 40 {
        let remove_count = items.len() - 40;
        let removed: Vec<Value> = items.drain(0..remove_count).collect();
        for old in removed {
            if let Some(file) = old.get("file").and_then(Value::as_str) {
                let _ = fs::remove_file(file);
            }
        }
    }
    data["items"] = Value::Array(items);
    save_index(data_dir, &data)?;
    Ok(item)
}

pub fn get(data_dir: &Path, id: &str) -> Option<Value> {
    load_index(data_dir)
        .get("items")
        .and_then(Value::as_array)?
        .iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(id))
        .cloned()
}

pub fn remove(data_dir: &Path, id: &str) -> Value {
    let mut data = load_index(data_dir);
    let mut items = data
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let before = items.len();
    items.retain(|item| item.get("id").and_then(Value::as_str) != Some(id));
    if items.len() == before {
        return json!({ "ok": false });
    }
    data["items"] = Value::Array(items);
    let _ = save_index(data_dir, &data);
    json!({ "ok": true })
}

fn cape_file(data_dir: &Path) -> PathBuf {
    store_dir(data_dir).join("capes.json")
}

pub fn add_cape_record(
    data_dir: &Path,
    cape_id: &str,
    alias: &str,
    url: &str,
    account: &str,
) -> Vec<Value> {
    let file = cape_file(data_dir);
    let text = fs::read_to_string(&file).unwrap_or_default();
    let mut data: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let mut items = data
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    items.insert(
        0,
        json!({
            "capeId": cape_id,
            "alias": alias,
            "url": url,
            "account": account,
            "at": chrono::Utc::now().to_rfc3339()
        }),
    );
    items.truncate(30);
    data = json!({ "items": items.clone() });
    if let Some(parent) = file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(&data) {
        let _ = fs::write(&file, text);
    }
    items
}

pub fn list_cape_records(data_dir: &Path) -> Vec<Value> {
    let text = fs::read_to_string(cape_file(data_dir)).unwrap_or_default();
    let data: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    data.get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}
