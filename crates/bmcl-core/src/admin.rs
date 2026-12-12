//! 启动上报与访问校验：服务端地址由版本清单的 adminApi 字段下发。
//! 没有配置时只写本地日志，不做任何网络上报。

use serde_json::{json, Value};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::Path;

const MANIFEST_URLS: &[&str] = &[
    "https://raw.githubusercontent.com/fft1145/BMCL/main/launcher-version.json",
    "https://gh-proxy.com/https://raw.githubusercontent.com/fft1145/BMCL/main/launcher-version.json",
    "https://ghproxy.net/https://raw.githubusercontent.com/fft1145/BMCL/main/launcher-version.json",
];

fn log_file(dir: &Path) -> std::path::PathBuf {
    dir.join("visit-log.jsonl")
}

pub fn append_log(dir: &Path, entry: &Value) -> bool {
    if std::fs::create_dir_all(dir).is_err() {
        return false;
    }
    let text = format!("{}\n", entry);
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_file(dir))
        .and_then(|mut file| file.write_all(text.as_bytes()))
        .is_ok()
}

/// 从版本清单读取管理员后端地址（未配置返回空字符串）。
pub fn load_admin_api() -> String {
    for url in MANIFEST_URLS {
        let Ok(data) = crate::http::get_json(url) else {
            continue;
        };
        let api = data
            .get("adminApi")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .trim_end_matches('/')
            .to_string();
        if api.starts_with("http://") || api.starts_with("https://") {
            return api;
        }
    }
    String::new()
}

/// 上报一次启动，返回 {enabled, ip, banned, reason}。
pub fn report_launch(dir: &Path, version: &str, admin_api: &str) -> Result<Value, String> {
    let record = json!({
        "time": chrono::Utc::now().to_rfc3339(),
        "version": version,
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH
    });
    let api = admin_api.trim().trim_end_matches('/');
    if api.is_empty() {
        let mut entry = record.clone();
        entry["ip"] = Value::String(String::new());
        entry["source"] = Value::String(String::from("local"));
        append_log(dir, &entry);
        return Ok(json!({ "enabled": false, "ip": "", "banned": false, "reason": "" }));
    }
    let (status, data) = crate::http::post_json(
        &format!("{api}/visit"),
        &record,
        &[("Accept", "application/json")],
    )?;
    if !(200..300).contains(&status) {
        return Err(format!("上报失败 HTTP {status}"));
    }
    let result = json!({
        "enabled": true,
        "ip": data.get("ip").and_then(Value::as_str).unwrap_or(""),
        "banned": data.get("banned").and_then(Value::as_bool).unwrap_or(false),
        "reason": data.get("reason").and_then(Value::as_str).unwrap_or("")
    });
    let mut entry = record;
    entry["source"] = Value::String(String::from("remote"));
    if let (Some(target), Some(source)) = (entry.as_object_mut(), result.as_object()) {
        for (key, value) in source {
            target.insert(key.clone(), value.clone());
        }
    }
    append_log(dir, &entry);
    Ok(result)
}
