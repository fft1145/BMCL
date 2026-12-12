//! 版本清单（version_manifest_v2）与镜像地址处理。
//!
//! 官方源：piston-meta.mojang.com；国内镜像：BMCLAPI。

use serde::Serialize;
use serde_json::Value;

#[derive(Clone, Copy)]
pub struct Source {
    pub key: &'static str,
    pub label: &'static str,
    pub manifest: &'static str,
    pub asset_base: &'static str,
}

const OFFICIAL: Source = Source {
    key: "official",
    label: "官方源（Mojang）",
    manifest: "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json",
    asset_base: "https://resources.download.minecraft.net",
};

const BMCLAPI: Source = Source {
    key: "bmclapi",
    label: "BMCLAPI 镜像（国内加速）",
    manifest: "https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json",
    asset_base: "https://bmclapi2.bangbang93.com/assets",
};

const MIRROR_RULES: &[(&str, &str)] = &[
    (
        "https://launchermeta.mojang.com",
        "https://bmclapi2.bangbang93.com",
    ),
    (
        "https://piston-meta.mojang.com",
        "https://bmclapi2.bangbang93.com",
    ),
    (
        "https://piston-data.mojang.com",
        "https://bmclapi2.bangbang93.com",
    ),
    (
        "https://launcher.mojang.com",
        "https://bmclapi2.bangbang93.com",
    ),
    (
        "https://resources.download.minecraft.net",
        "https://bmclapi2.bangbang93.com/assets",
    ),
];

const REVERSE_RULES: &[(&str, &str)] = &[
    (
        "https://bmclapi2.bangbang93.com/assets/",
        "https://resources.download.minecraft.net/",
    ),
    (
        "https://bmclapi2.bangbang93.com/v1/objects/",
        "https://piston-data.mojang.com/v1/objects/",
    ),
    (
        "https://bmclapi2.bangbang93.com/",
        "https://piston-meta.mojang.com/",
    ),
];

pub fn source(key: &str) -> Source {
    if key == "official" {
        OFFICIAL
    } else {
        BMCLAPI
    }
}

pub fn candidate_sources(key: &str) -> Vec<&'static str> {
    let primary = source(key).key;
    let other = if primary == "bmclapi" {
        "official"
    } else {
        "bmclapi"
    };
    vec![primary, other]
}

pub fn rewrite_url(url: &str, key: &str) -> String {
    if source(key).key != "bmclapi" {
        return url.to_string();
    }
    for (from, to) in MIRROR_RULES {
        if let Some(rest) = url.strip_prefix(from) {
            return format!("{to}{rest}");
        }
    }
    url.to_string()
}

pub fn rewrite_url_to_official(url: &str) -> String {
    for (from, to) in REVERSE_RULES {
        if let Some(rest) = url.strip_prefix(from) {
            return format!("{to}{rest}");
        }
    }
    url.to_string()
}

/// 一个文件地址的「主地址 + 备用地址」，去重。
pub fn candidate_urls(url: &str, key: &str) -> Vec<String> {
    let primary = url.to_string();
    let alt = if source(key).key == "bmclapi" {
        rewrite_url_to_official(url)
    } else {
        rewrite_url(url, "bmclapi")
    };
    let mut out = Vec::new();
    for item in [primary, alt] {
        if !item.is_empty() && !out.contains(&item) {
            out.push(item);
        }
    }
    out
}

fn walk_rewrite(node: &mut Value, key: &str) {
    match node {
        Value::Object(map) => {
            for (_, value) in map.iter_mut() {
                match value {
                    Value::String(text) => {
                        if text.starts_with("https://") {
                            *text = rewrite_url(text, key);
                        }
                    }
                    other => walk_rewrite(other, key),
                }
            }
        }
        Value::Array(list) => {
            for item in list.iter_mut() {
                walk_rewrite(item, key);
            }
        }
        _ => {}
    }
}

/// 深拷贝并重写版本 JSON 中的所有下载地址。
pub fn rewrite_version_json(json: &Value, key: &str) -> Value {
    if source(key).key != "bmclapi" {
        return json.clone();
    }
    let mut clone = json.clone();
    walk_rewrite(&mut clone, key);
    clone
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RemoteManifest {
    pub source: String,
    pub latest: Value,
    pub versions: Vec<Value>,
}

pub fn fetch_manifest(key: &str) -> Result<RemoteManifest, String> {
    let mut errors = Vec::new();
    for candidate in candidate_sources(key) {
        let item = source(candidate);
        match crate::http::get_json(item.manifest) {
            Ok(data) => {
                let versions = data
                    .get("versions")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                if versions.is_empty() {
                    errors.push(format!("{}：版本清单格式错误", item.label));
                    continue;
                }
                return Ok(RemoteManifest {
                    source: item.key.to_string(),
                    latest: data.get("latest").cloned().unwrap_or(Value::Null),
                    versions,
                });
            }
            Err(error) => errors.push(format!("{}：{error}", item.label)),
        }
    }
    Err(format!(
        "获取版本清单失败，已尝试所有线路。请检查网络或代理后重试：{}",
        errors.join("；")
    ))
}

pub fn find_version(manifest: &RemoteManifest, id: &str) -> Option<Value> {
    manifest
        .versions
        .iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(id))
        .cloned()
}

/// 下载版本描述文件，返回（重写后的 JSON，实际可用的源）。
pub fn fetch_version_json(url: &str, key: &str) -> Result<(Value, String), String> {
    if url.trim().is_empty() {
        return Err(String::from("缺少版本下载地址"));
    }
    let mut errors = Vec::new();
    for candidate in candidate_sources(key) {
        let target = rewrite_url(url, candidate);
        match crate::http::get_json(&target) {
            Ok(json) => return Ok((rewrite_version_json(&json, candidate), candidate.to_string())),
            Err(error) => errors.push(format!("{}：{error}", source(candidate).label)),
        }
    }
    Err(format!(
        "下载版本描述文件失败，已尝试所有线路：{}",
        errors.join("；")
    ))
}
