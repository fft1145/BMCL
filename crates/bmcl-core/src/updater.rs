//! 更新器：检查 GitHub Releases / 仓库版本清单，只覆盖启动器自有文件。

use serde_json::{json, Value};
use std::path::Path;

const REPO: &str = "fft1145/BMCL";
const UPDATE_ASSET_NAMES: &[&str] = &[
    "fft1145-portable.exe",
    "better-mc-launcher.exe",
    "bmcl.exe",
    "better-mc-launcher-portable.exe",
];
const UPDATE_ASSET_NAME: &str = "bmcl.exe";

const MANIFEST_MIRRORS: &[(&str, &str)] = &[
    ("GitHub Raw", ""),
    ("gh-proxy", "https://gh-proxy.com/"),
    ("ghproxy.net", "https://ghproxy.net/"),
    ("ghfast", "https://ghfast.top/"),
    ("moeyy", "https://github.moeyy.xyz/"),
];

pub fn compare_versions(a: &str, b: &str) -> i32 {
    let clean = |value: &str| {
        value
            .trim()
            .trim_start_matches(['v', 'V'])
            .split(['-', '+'])
            .next()
            .unwrap_or("")
            .to_string()
    };
    let pa: Vec<i64> = clean(a)
        .split('.')
        .map(|item| item.parse().unwrap_or(0))
        .collect();
    let pb: Vec<i64> = clean(b)
        .split('.')
        .map(|item| item.parse().unwrap_or(0))
        .collect();
    let len = pa.len().max(pb.len());
    for index in 0..len {
        let x = *pa.get(index).unwrap_or(&0);
        let y = *pb.get(index).unwrap_or(&0);
        if x > y {
            return 1;
        }
        if x < y {
            return -1;
        }
    }
    0
}

fn find_update_asset(assets: &[Value]) -> Option<Value> {
    let by_name = assets.iter().find(|asset| {
        asset
            .get("name")
            .and_then(Value::as_str)
            .map(|name| UPDATE_ASSET_NAMES.contains(&name.to_lowercase().as_str()))
            .unwrap_or(false)
    });
    if let Some(asset) = by_name {
        return Some(asset.clone());
    }
    let exes: Vec<&Value> = assets
        .iter()
        .filter(|asset| {
            asset
                .get("name")
                .and_then(Value::as_str)
                .map(|name| name.to_lowercase().ends_with(".exe"))
                .unwrap_or(false)
        })
        .collect();
    if let Some(found) = exes.iter().find(|asset| {
        asset
            .get("name")
            .and_then(Value::as_str)
            .map(|name| {
                let lower = name.to_lowercase();
                lower.contains("fft1145") || lower.contains("bmcl") || lower.contains("launcher")
            })
            .unwrap_or(false)
    }) {
        return Some((*found).clone());
    }
    if let Some(first) = exes.first() {
        return Some((*first).clone());
    }
    assets
        .iter()
        .find(|asset| {
            asset
                .get("name")
                .and_then(Value::as_str)
                .map(|name| name.to_lowercase().ends_with(".zip"))
                .unwrap_or(false)
        })
        .cloned()
}

fn parse_release(data: &Value) -> Value {
    let assets: Vec<Value> = data
        .get("assets")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|asset| {
                    let url = asset
                        .get("browser_download_url")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let mirrors = if url.starts_with("https://github.com/") {
                        vec![
                            format!("https://gh-proxy.com/{url}"),
                            format!("https://ghproxy.net/{url}"),
                        ]
                    } else {
                        Vec::new()
                    };
                    json!({
                        "name": asset.get("name").and_then(Value::as_str).unwrap_or(""),
                        "size": asset.get("size").and_then(Value::as_u64).unwrap_or(0),
                        "url": url,
                        "mirrors": mirrors,
                        "contentType": asset.get("content_type").and_then(Value::as_str).unwrap_or("")
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let tag = data.get("tag_name").and_then(Value::as_str).unwrap_or("");
    json!({
        "tag": tag,
        "version": tag.trim_start_matches(['v', 'V']),
        "name": data.get("name").and_then(Value::as_str).unwrap_or(tag),
        "notes": data.get("body").and_then(Value::as_str).unwrap_or(""),
        "htmlUrl": data.get("html_url").and_then(Value::as_str).unwrap_or(&format!("https://github.com/{REPO}/releases")),
        "publishedAt": data.get("published_at").and_then(Value::as_str).unwrap_or(""),
        "assets": assets
    })
}

fn parse_manifest(data: &Value) -> Option<Value> {
    let version = data.get("version").and_then(Value::as_str)?;
    let assets: Vec<Value> = data
        .get("assets")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|asset| {
                    json!({
                        "name": asset.get("name").and_then(Value::as_str).unwrap_or(""),
                        "size": asset.get("size").and_then(Value::as_u64).unwrap_or(0),
                        "url": asset.get("url").and_then(Value::as_str).unwrap_or(""),
                        "mirrors": asset.get("mirrors").cloned().unwrap_or(Value::Array(Vec::new())),
                        "contentType": asset.get("contentType").and_then(Value::as_str).unwrap_or("")
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Some(json!({
        "tag": data.get("tag").and_then(Value::as_str).unwrap_or(&format!("v{version}")),
        "version": version.trim_start_matches(['v', 'V']),
        "name": data.get("name").and_then(Value::as_str).unwrap_or(&format!("BMCL {version}")),
        "notes": data.get("notes").and_then(Value::as_str).unwrap_or(""),
        "htmlUrl": data.get("pageUrl").and_then(Value::as_str).unwrap_or(&format!("https://github.com/{REPO}/releases")),
        "publishedAt": data.get("publishedAt").and_then(Value::as_str).unwrap_or(""),
        "assets": assets
    }))
}

/// 检查更新。默认先走 GitHub 直连，失败后切备用线路。
pub fn check_for_update(current: &str, prefer_mirror: bool) -> Result<Value, String> {
    let headers = [
        ("Accept", "application/vnd.github+json"),
        ("User-Agent", "fft1145-bmcl-updater"),
    ];
    let mut errors: Vec<String> = Vec::new();
    let mut sources: Vec<(String, String, bool)> = Vec::new();
    if !prefer_mirror {
        sources.push((String::from("github"), String::from("GitHub 直连"), true));
    }
    for (label, prefix) in MANIFEST_MIRRORS {
        sources.push((
            label.to_lowercase(),
            format!("备用线路（{label}）"),
            false,
        ));
        let _ = prefix;
    }
    for (id, label, is_github) in sources {
        let url = if is_github {
            format!("https://api.github.com/repos/{REPO}/releases/latest")
        } else {
            let prefix = MANIFEST_MIRRORS
                .iter()
                .find(|(name, _)| name.to_lowercase() == id)
                .map(|(_, prefix)| *prefix)
                .unwrap_or("");
            format!("{prefix}https://raw.githubusercontent.com/{REPO}/main/launcher-version.json")
        };
        let result = if is_github {
            crate::http::get_json_with(&url, &headers).map(|data| parse_release(&data))
        } else {
            crate::http::get_json(&url)
                .map(|data| parse_manifest(&data).unwrap_or(Value::Null))
        };
        match result {
            Ok(release) => {
                let version = release
                    .get("version")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if version.is_empty() {
                    errors.push(format!("{label}：返回内容不是有效的版本信息"));
                    continue;
                }
                let assets = release
                    .get("assets")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                return Ok(json!({
                    "hasUpdate": compare_versions(&version, current) > 0,
                    "currentVersion": current,
                    "release": release,
                    "asset": find_update_asset(&assets),
                    "source": label,
                    "sourceId": id
                }));
            }
            Err(error) => errors.push(format!("{label}：{error}")),
        }
    }
    Err(format!("所有更新线路都不可用（{}）", errors.join("；")))
}

/// 下载通路检测：收到任意 HTTP 响应即视为网络可用。
pub fn check_download_allowed() -> Value {
    let urls = [
        "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json",
        "https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json",
    ];
    let mut reasons = Vec::new();
    for url in urls {
        match crate::http::request("GET", url, &[], None) {
            Ok((status, _)) => {
                return json!({ "allowed": true, "url": url, "status": status })
            }
            Err(error) => reasons.push(format!("{url}：{error}")),
        }
    }
    json!({ "allowed": false, "reason": reasons.join("；") })
}

fn asset_urls(asset: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let push = |value: &str, out: &mut Vec<String>| {
        let trimmed = value.trim();
        if (trimmed.starts_with("http://") || trimmed.starts_with("https://"))
            && !out.contains(&trimmed.to_string())
        {
            out.push(trimmed.to_string());
        }
    };
    push(
        asset.get("url").and_then(Value::as_str).unwrap_or(""),
        &mut out,
    );
    if let Some(mirrors) = asset.get("mirrors").and_then(Value::as_array) {
        for mirror in mirrors {
            if let Some(text) = mirror.as_str() {
                push(text, &mut out);
            }
        }
    }
    out
}

/// 下载更新包，逐个线路尝试。
pub fn download_asset(
    asset: &Value,
    dest: &Path,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<Value, String> {
    let urls = asset_urls(asset);
    if urls.is_empty() {
        return Err(String::from("更新包没有可用的下载地址"));
    }
    let expected = asset.get("size").and_then(Value::as_u64).unwrap_or(0);
    let mut errors = Vec::new();
    for url in urls {
        match crate::http::download(&url, dest, &[], progress) {
            Ok(size) if size > 0 => {
                let tolerance = if expected > 1_048_576 {
                    expected / 200
                } else {
                    0
                };
                if expected > 0 && size.abs_diff(expected) > tolerance {
                    errors.push(format!(
                        "{url}：文件大小不符（期望 {expected}，实际 {size}）"
                    ));
                    continue;
                }
                return Ok(json!({
                    "url": url,
                    "size": size,
                    "path": dest.to_string_lossy()
                }));
            }
            Ok(_) => errors.push(format!("{url}：下载内容为空")),
            Err(error) => errors.push(format!("{url}：{error}")),
        }
    }
    Err(format!("更新包下载失败（{}）", errors.join("；")))
}

pub fn asset_name() -> &'static str {
    UPDATE_ASSET_NAME
}
