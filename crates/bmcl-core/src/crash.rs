//! 崩溃自检：会话标记 + 读取 crash-reports / latest.log 给出可读的诊断建议。

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

fn read_json(file: &Path) -> Value {
    fs::read_to_string(file)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or(Value::Null)
}

fn write_json(file: &Path, data: &Value) {
    if let Some(parent) = file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(data) {
        let _ = fs::write(file, text);
    }
}

pub fn mark_session_start(file: &Path, version: &str) {
    write_json(
        file,
        &json!({
            "running": true,
            "cleanExit": false,
            "pid": std::process::id(),
            "startedAt": chrono::Utc::now().to_rfc3339(),
            "version": version
        }),
    );
}

pub fn mark_session_end(file: &Path) {
    let mut prev = read_json(file);
    if !prev.is_object() {
        prev = json!({});
    }
    if let Some(map) = prev.as_object_mut() {
        map.insert("running".into(), Value::Bool(false));
        map.insert("cleanExit".into(), Value::Bool(true));
        map.insert(
            "endedAt".into(),
            Value::String(chrono::Utc::now().to_rfc3339()),
        );
    }
    write_json(file, &prev);
}

pub fn detect_previous_crash(file: &Path) -> Value {
    let prev = read_json(file);
    if !prev.is_object() {
        return Value::Null;
    }
    if prev.get("running").and_then(Value::as_bool) == Some(true)
        && prev.get("cleanExit").and_then(Value::as_bool) != Some(true)
    {
        return json!({
            "crashed": true,
            "startedAt": prev.get("startedAt").and_then(Value::as_str).unwrap_or(""),
            "pid": prev.get("pid").and_then(Value::as_u64).unwrap_or(0),
            "version": prev.get("version").and_then(Value::as_str).unwrap_or("")
        });
    }
    json!({ "crashed": false })
}

pub fn read_tail(file: &Path, max_lines: usize) -> String {
    let text = fs::read_to_string(file).unwrap_or_default();
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].join("\n")
}

pub fn latest_crash_report(game_dir: &Path) -> Option<PathBuf> {
    let dir = game_dir.join("crash-reports");
    let entries = fs::read_dir(dir).ok()?;
    let mut files: Vec<(PathBuf, u64)> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if !name.starts_with("crash-") || !name.ends_with(".txt") {
                return None;
            }
            let meta = entry.metadata().ok()?;
            let millis = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            Some((entry.path(), millis))
        })
        .collect();
    files.sort_by(|a, b| b.1.cmp(&a.1));
    files.first().map(|item| item.0.clone())
}

fn rule_hits(text: &str) -> Vec<Value> {
    let lower = text.to_lowercase();
    let rules: &[(&[&str], &str, &str)] = &[
        (
            &["outofmemoryerror", "java heap space", "gc overhead"],
            "内存不足",
            "在「设置」里把内存调大（建议 4096 MB 或更高），并关闭占内存的其他程序。",
        ),
        (
            &[
                "unsupportedclassversionerror",
                "class file version",
                "unsupported major.minor",
            ],
            "Java 版本不匹配",
            "这个游戏版本需要不同版本的 Java。请在「设置」里指定合适的 java.exe（1.12 及以下用 Java 8，1.17+ 用 Java 17/21）。",
        ),
        (
            &[
                "noclassdeffounderror",
                "classnotfoundexception",
                "could not find or load main class",
            ],
            "依赖库缺失或版本文件损坏",
            "在「版本」页重新安装该版本，或检查 libraries、版本 json 是否完整。",
        ),
        (
            &["glfw error", "opengl", "pixel format", "lwjgl"],
            "显卡 / OpenGL 驱动问题",
            "更新显卡驱动；笔记本请确认游戏使用的是独立显卡；也可尝试关闭光影。",
        ),
        (
            &["incompatible mod set", "mixin", "mod resolution"],
            "模组冲突",
            "逐个禁用最近新增的模组，确认 Forge / Fabric 与模组版本匹配。",
        ),
        (
            &["accessdenied", "access denied", "拒绝访问", "permission denied", "eacces"],
            "文件权限不足",
            "用管理员身份运行启动器，或把游戏目录换成有写入权限的路径。",
        ),
        (
            &[
                "unknownhost",
                "connection timed out",
                "connection reset",
                "failed to download",
                "socketexception",
                "sslexception",
            ],
            "网络异常",
            "检查网络或在「设置」里切换下载源（官方 / BMCLAPI）。",
        ),
        (
            &["java.lang.error", "exception in thread \"main\""],
            "启动阶段异常",
            "查看下方日志定位第一个报错位置；必要时重装该版本。",
        ),
    ];
    let mut hits = Vec::new();
    for (needles, cause, suggestion) in rules {
        if needles.iter().any(|needle| lower.contains(needle)) {
            hits.push(json!({ "cause": cause, "suggestion": suggestion }));
        }
    }
    hits
}

fn parse_report(text: &str) -> (String, Vec<String>, Vec<String>) {
    let mut description = String::new();
    let mut causes = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Description:") {
            if description.is_empty() {
                description = rest.trim().to_string();
            }
        }
        if let Some(rest) = trimmed.strip_prefix("Caused by:") {
            causes.push(rest.trim().to_string());
        }
    }
    let lines: Vec<&str> = text.lines().collect();
    let mut stack = Vec::new();
    if let Some(index) = lines.iter().position(|line| line.trim().starts_with("Description:")) {
        for line in lines.iter().skip(index + 1) {
            let trimmed = line.trim();
            if trimmed.starts_with("at ") || trimmed.starts_with("...") {
                stack.push(trimmed.to_string());
                if stack.len() >= 6 {
                    break;
                }
            } else if trimmed.starts_with("Caused by:") || trimmed.starts_with("Description:") {
                break;
            } else if trimmed.is_empty() && !stack.is_empty() {
                break;
            }
        }
    }
    (description, stack, causes)
}

/// 综合诊断游戏目录。
pub fn diagnose_game_dir(game_dir: &Path, exit_code: Option<i32>) -> Value {
    let report_path = latest_crash_report(game_dir);
    let crash_report = report_path
        .as_ref()
        .map(|path| read_tail(path, 200))
        .unwrap_or_default();
    let log_path = game_dir.join("logs").join("latest.log");
    let latest_log = read_tail(&log_path, 160);
    let text = format!("{crash_report}\n{latest_log}");
    let hits = rule_hits(&text);
    let (description, stack, caused_by) = parse_report(&crash_report);
    let summary = if !description.is_empty() {
        description
    } else if !hits.is_empty() {
        let names: Vec<String> = hits
            .iter()
            .filter_map(|item| item.get("cause").and_then(Value::as_str).map(|text| text.to_string()))
            .collect();
        format!("检测到可能的崩溃原因：{}", names.join("、"))
    } else {
        String::from("未在日志中找到明确原因，建议查看完整日志。")
    };
    let has_report = report_path.is_some();
    json!({
        "summary": summary,
        "exitCode": exit_code,
        "causes": hits,
        "stack": stack,
        "causedBy": caused_by,
        "reportPath": report_path.map(|path| path.to_string_lossy().to_string()).unwrap_or_default(),
        "logPath": log_path.to_string_lossy(),
        "hasReport": has_report
    })
}
