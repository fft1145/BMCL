//! AI 助手：支持 MiniMax（内置公共 Key）与 DeepSeek（自填 Key）。

use serde_json::{json, Value};

const DEFAULT_BASE: &str = "https://api.deepseek.com";
const DEFAULT_MODEL: &str = "deepseek-chat";
const MINIMAX_BASE: &str = "https://api.minimaxi.com/v1";
const MINIMAX_MODEL: &str = "MiniMax-M2.7";
const MINIMAX_KEY: &str = "sk-cp-JnTM6X8hzI87g9geJPBQlrOqtdeN94e7DnpUAEBMIlqbStLWucrzLfZ8EIP8gQCo4ADG3EbN3jasR7MCAwB5DCWkH6Vj3XpMl0jR5XglKQGAFa6Z9wX1Sb4";
const BUILTIN_URL: &str = "https://fft1145.github.io/bmcl-site/api/ai-key.json";
const SYSTEM_PROMPT: &str = "你是 BMCL 启动器内置的 Minecraft 技术助手。回答要简洁、可执行，优先给出具体步骤，不要长篇大论。涉及启动器功能时，用「设置 → xxx」这样的路径描述，不要编造不存在的按钮。不知道的就说不知道，不要虚构报错原因。";

fn normalize_base(url: &str) -> String {
    let trimmed = url.trim().trim_end_matches('/');
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        DEFAULT_BASE.to_string()
    }
}

fn fetch_builtin() -> Result<Value, String> {
    match crate::http::get_json(BUILTIN_URL) {
        Ok(data) => {
            let key = data
                .get("apiKey")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if key.is_empty() {
                return Err(String::from("接口里没有 apiKey"));
            }
            Ok(json!({
                "apiKey": key,
                "baseUrl": normalize_base(data.get("baseUrl").and_then(Value::as_str).unwrap_or("")),
                "model": data.get("model").and_then(Value::as_str).unwrap_or(DEFAULT_MODEL)
            }))
        }
        Err(error) => Err(format!(
            "拉取公共 AI Key 失败（{error}），请检查网络，或在设置里填写自己的 Key"
        )),
    }
}

fn resolve_config(payload: &Value) -> Result<Value, String> {
    let provider = payload
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("minimax");
    let custom_key = payload
        .get("apiKey")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if !custom_key.is_empty() {
        return Ok(json!({
            "apiKey": custom_key,
            "baseUrl": normalize_base(payload.get("baseUrl").and_then(Value::as_str).unwrap_or("")),
            "model": payload.get("model").and_then(Value::as_str).unwrap_or(DEFAULT_MODEL),
            "builtin": false,
            "provider": provider
        }));
    }
    if provider == "minimax" {
        return Ok(json!({
            "apiKey": MINIMAX_KEY,
            "baseUrl": MINIMAX_BASE,
            "model": MINIMAX_MODEL,
            "builtin": true,
            "provider": "minimax"
        }));
    }
    let remote = fetch_builtin()?;
    Ok(json!({
        "apiKey": remote.get("apiKey").cloned().unwrap_or(Value::Null),
        "baseUrl": remote.get("baseUrl").cloned().unwrap_or(Value::Null),
        "model": remote.get("model").cloned().unwrap_or(Value::Null),
        "builtin": true,
        "provider": "deepseek"
    }))
}

fn normalize_messages(input: Option<&Value>) -> Vec<Value> {
    let list = input.and_then(Value::as_array).cloned().unwrap_or_default();
    let mut out: Vec<Value> = list
        .iter()
        .filter_map(|message| {
            let content = message.get("content").and_then(Value::as_str)?.trim();
            if content.is_empty() {
                return None;
            }
            let role = if message.get("role").and_then(Value::as_str) == Some("assistant") {
                "assistant"
            } else {
                "user"
            };
            Some(json!({
                "role": role,
                "content": content.chars().take(12000).collect::<String>()
            }))
        })
        .collect();
    if out.len() > 20 {
        out = out.split_off(out.len() - 20);
    }
    out
}

/// 发起一次对话。
pub fn chat(payload: &Value) -> Result<Value, String> {
    let config = resolve_config(payload)?;
    let base = config
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or(DEFAULT_BASE)
        .to_string();
    let model = config
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or(DEFAULT_MODEL)
        .to_string();
    let key = config
        .get("apiKey")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let messages = normalize_messages(payload.get("messages"));
    if messages.is_empty() {
        return Err(String::from("没有可发送的内容"));
    }
    let system = payload
        .get("system")
        .and_then(Value::as_str)
        .unwrap_or(SYSTEM_PROMPT);
    let mut all = vec![json!({ "role": "system", "content": system })];
    all.extend(messages);
    let body = json!({
        "model": model,
        "messages": all,
        "temperature": 0.3,
        "max_tokens": 1800,
        "stream": false
    });
    let builtin = config
        .get("builtin")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let provider = config
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("minimax");
    let (status, data) = crate::http::post_json(
        &format!("{base}/chat/completions"),
        &body,
        &[("Authorization", &format!("Bearer {key}"))],
    )?;
    if !(200..300).contains(&status) {
        let message = data
            .get("error")
            .and_then(|value| value.get("message"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        return Err(match status {
            401 => {
                if builtin {
                    String::from("公共 Key 已失效，请在设置里填写自己的 API Key")
                } else {
                    String::from("API Key 无效或已过期")
                }
            }
            402 => {
                if provider == "minimax" {
                    String::from("MiniMax 账户余额不足")
                } else {
                    String::from("DeepSeek 账户余额不足")
                }
            }
            429 => String::from("请求太频繁，稍后再试"),
            other if !message.is_empty() => message,
            other => format!("AI 接口返回 HTTP {other}"),
        });
    }
    let choice = data
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|list| list.first())
        .cloned()
        .unwrap_or(Value::Null);
    let reply = choice
        .get("message")
        .and_then(|value| value.get("content"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if reply.is_empty() {
        if choice.get("finish_reason").and_then(Value::as_str) == Some("length") {
            return Err(String::from("AI 回答被截断，请把问题缩短后再试"));
        }
        return Err(String::from("AI 没有返回内容"));
    }
    Ok(json!({
        "reply": reply,
        "model": data.get("model").and_then(Value::as_str).unwrap_or(&model),
        "builtin": builtin,
        "provider": provider,
        "usage": data.get("usage").cloned().unwrap_or(Value::Null)
    }))
}

/// 把崩溃诊断结果整理成给 AI 的提问。
pub fn build_crash_question(report: &Value, log_tail: &str) -> String {
    let mut lines = vec![String::from(
        "我的 Minecraft 启动后崩溃了，请帮我分析原因并给出修复步骤。",
    )];
    if let Some(summary) = report.get("summary").and_then(Value::as_str) {
        if !summary.is_empty() {
            lines.push(format!("诊断摘要：{summary}"));
        }
    }
    if let Some(code) = report.get("exitCode").and_then(Value::as_i64) {
        lines.push(format!("退出码：{code}"));
    }
    if let Some(causes) = report.get("causes").and_then(Value::as_array) {
        let names: Vec<&str> = causes
            .iter()
            .filter_map(|item| item.get("cause").and_then(Value::as_str))
            .collect();
        if !names.is_empty() {
            lines.push(format!("启动器已匹配到的可能原因：{}", names.join("、")));
        }
    }
    if let Some(caused_by) = report.get("causedBy").and_then(Value::as_array) {
        let items: Vec<&str> = caused_by
            .iter()
            .filter_map(Value::as_str)
            .take(6)
            .collect();
        if !items.is_empty() {
            lines.push(format!("Caused by：\n{}", items.join("\n")));
        }
    }
    if let Some(stack) = report.get("stack").and_then(Value::as_array) {
        let items: Vec<&str> = stack.iter().filter_map(Value::as_str).take(10).collect();
        if !items.is_empty() {
            lines.push(format!("堆栈：\n{}", items.join("\n")));
        }
    }
    if !log_tail.trim().is_empty() {
        let tail: String = log_tail
            .chars()
            .rev()
            .take(4000)
            .collect::<Vec<char>>()
            .into_iter()
            .rev()
            .collect();
        lines.push(format!("日志末尾：\n{tail}"));
    }
    lines.join("\n")
}
