//! 管理员下发的公告：优先读线上接口，读不到时返回空列表，不阻塞启动。

use serde_json::{json, Value};

const NOTICE_URLS: &[&str] = &[
    "https://bmcl26.traesite.cn/api/notices",
    "https://raw.githubusercontent.com/fft1145/BMCL/gh-pages/notices.json",
];

fn format_date(raw: &Value) -> String {
    if let Some(text) = raw.as_str() {
        return text.to_string();
    }
    let stamp = raw.as_i64().unwrap_or(0);
    if stamp <= 0 {
        return String::new();
    }
    let millis = if stamp > 10_000_000_000 { stamp } else { stamp * 1000 };
    match chrono::DateTime::from_timestamp_millis(millis) {
        Some(time) => time
            .with_timezone(&chrono::Local)
            .format("%Y/%m/%d %H:%M:%S")
            .to_string(),
        None => String::new(),
    }
}

fn normalize(notice: &Value) -> Option<Value> {
    let title = notice.get("title").and_then(Value::as_str)?.trim();
    if title.is_empty() {
        return None;
    }
    let id = notice
        .get("id")
        .map(|value| {
            value
                .as_str()
                .map(|text| text.to_string())
                .unwrap_or_else(|| value.to_string())
        })
        .unwrap_or_else(|| title.to_string());
    let body = notice
        .get("content")
        .and_then(Value::as_str)
        .or_else(|| notice.get("body").and_then(Value::as_str))
        .unwrap_or("");
    let date = notice
        .get("createdAt")
        .map(format_date)
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| {
            notice
                .get("date")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        });
    let level = match notice.get("level").and_then(Value::as_str) {
        Some("warning") => "warning",
        Some("danger") => "danger",
        _ => "info",
    };
    Some(json!({
        "id": id,
        "title": title,
        "body": body,
        "date": date,
        "level": level,
        "url": notice.get("url").and_then(Value::as_str).unwrap_or("")
    }))
}

/// 拉取公告；全部源失败时返回空列表。
pub fn fetch() -> Value {
    let stamp = chrono::Local::now().timestamp_millis();
    for url in NOTICE_URLS {
        let target = format!("{url}{}t={stamp}", if url.contains('?') { '&' } else { '?' });
        let Ok(data) = crate::http::get_json(&target) else {
            continue;
        };
        let list = if data.is_array() {
            data.as_array().cloned().unwrap_or_default()
        } else {
            data.get("notices")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
        };
        if list.is_empty() && !data.is_array() && data.get("notices").is_none() {
            continue;
        }
        let notices: Vec<Value> = list.iter().filter_map(normalize).take(20).collect();
        return json!({ "notices": notices });
    }
    json!({ "notices": [] })
}
