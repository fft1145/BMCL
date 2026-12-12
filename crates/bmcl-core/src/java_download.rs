//! Java 运行时下载：读取 Mojang 的 java-runtime 索引，按平台下载到玩家指定目录。

use crate::manifest::rewrite_url;
use serde::Serialize;
use serde_json::Value;
use std::path::Path;

const RUNTIME_INDEX: &str =
    "https://piston-meta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json";

const LABELS: &[(&str, &str)] = &[
    ("jre-legacy", "Java 8"),
    ("java-runtime-alpha", "Java 16"),
    ("java-runtime-beta", "Java 17"),
    ("java-runtime-gamma", "Java 17"),
    ("java-runtime-delta", "Java 21"),
];

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    pub name: String,
    pub label: String,
    pub version: String,
}

pub fn platform_key() -> &'static str {
    if cfg!(target_os = "windows") {
        if cfg!(target_arch = "x86") {
            "windows-x86"
        } else if cfg!(target_arch = "aarch64") {
            "windows-arm64"
        } else {
            "windows-x64"
        }
    } else if cfg!(target_os = "macos") {
        "mac-os"
    } else {
        "linux"
    }
}

pub fn runtime_major(version: &str) -> u32 {
    let trimmed = version.trim();
    let first = trimmed.split(['.', '_', '-']).next().unwrap_or("");
    if first == "1" {
        trimmed
            .split(['.', '_', '-'])
            .nth(1)
            .and_then(|value| value.parse().ok())
            .unwrap_or(0)
    } else {
        first.parse().unwrap_or(0)
    }
}

fn index(source: &str) -> Result<Value, String> {
    crate::http::get_json(&rewrite_url(RUNTIME_INDEX, source))
}

pub fn list_runtimes(source: &str) -> Result<Vec<Runtime>, String> {
    let data = index(source)?;
    let bucket = data
        .get(platform_key())
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::new();
    for (name, label) in LABELS {
        let Some(entry) = bucket.get(*name).and_then(Value::as_array) else {
            continue;
        };
        let Some(first) = entry.first() else {
            continue;
        };
        out.push(Runtime {
            name: (*name).to_string(),
            label: (*label).to_string(),
            version: first
                .get("version")
                .and_then(|value| value.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        });
    }
    for (name, entry) in &bucket {
        if LABELS.iter().any(|(known, _)| known == name) {
            continue;
        }
        let Some(first) = entry.as_array().and_then(|list| list.first()) else {
            continue;
        };
        out.push(Runtime {
            name: name.clone(),
            label: name.clone(),
            version: first
                .get("version")
                .and_then(|value| value.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        });
    }
    Ok(out)
}

pub fn pick_runtime_for_major(list: &[Runtime], major: u32) -> Option<Runtime> {
    if major == 0 {
        return None;
    }
    if let Some(exact) = list
        .iter()
        .find(|item| runtime_major(&item.version) == major)
    {
        return Some(exact.clone());
    }
    let mut newer: Vec<&Runtime> = list
        .iter()
        .filter(|item| runtime_major(&item.version) >= major)
        .collect();
    newer.sort_by_key(|item| runtime_major(&item.version));
    newer.first().map(|item| (*item).clone())
}

/// 下载并解压一个 Java 运行时到指定目录。
pub fn install_runtime(
    name: &str,
    target_dir: &Path,
    source: &str,
    on_progress: &mut dyn FnMut(usize, usize, u64),
) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err(String::from("没有指定要下载的 Java 版本"));
    }
    let data = index(source)?;
    let entry = data
        .get(platform_key())
        .and_then(|value| value.get(name))
        .and_then(Value::as_array)
        .and_then(|list| list.first())
        .cloned();
    let Some(entry) = entry else {
        return Err(format!("当前平台没有可用的 {name} 运行时"));
    };
    let manifest_url = entry
        .get("manifest")
        .and_then(|value| value.get("url"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if manifest_url.is_empty() {
        return Err(String::from("Java 运行时清单缺少下载地址"));
    }
    let manifest = crate::http::get_json(&rewrite_url(&manifest_url, source))?;
    let files = manifest
        .get("files")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let targets: Vec<(String, Value)> = files
        .into_iter()
        .filter(|(_, info)| {
            info.get("type").and_then(Value::as_str) == Some("file")
                && info
                    .get("downloads")
                    .and_then(|value| value.get("raw"))
                    .is_some()
        })
        .collect();
    let total = targets.len().max(1);
    let mut done = 0usize;
    let mut bytes = 0u64;
    for (relative, info) in targets {
        let raw = info
            .get("downloads")
            .and_then(|value| value.get("raw"))
            .cloned()
            .unwrap_or(Value::Null);
        let dest = target_dir.join(&relative);
        let size = raw.get("size").and_then(Value::as_u64).unwrap_or(0);
        let exists = std::fs::metadata(&dest)
            .map(|meta| meta.is_file() && size > 0 && meta.len() == size)
            .unwrap_or(false);
        if !exists {
            let url = rewrite_url(
                raw.get("url").and_then(Value::as_str).unwrap_or(""),
                source,
            );
            crate::http::download(&url, &dest, &[], &mut |_, _| {})?;
        }
        done += 1;
        bytes += size;
        on_progress(done, total, bytes);
    }
    Ok(())
}
