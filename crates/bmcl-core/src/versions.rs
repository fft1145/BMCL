use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VersionInfo {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub java_major: u32,
    pub loader: String,
    pub last_played: Option<String>,
}

fn text(value: Option<&Value>) -> String {
    value.and_then(Value::as_str).unwrap_or("").to_string()
}

fn detect_loader(id: &str, json: &Value) -> String {
    let lower = id.to_lowercase();
    let libraries = json.get("libraries").and_then(Value::as_array);
    let has = |needle: &str| {
        libraries
            .map(|libs| {
                libs.iter().any(|lib| {
                    text(lib.get("name")).to_lowercase().contains(needle)
                })
            })
            .unwrap_or(false)
    };
    if lower.contains("neoforge") || has("neoforge") {
        "NeoForge".into()
    } else if lower.contains("fabric") || has("fabricmc") {
        "Fabric".into()
    } else if lower.contains("quilt") || has("quiltmc") {
        "Quilt".into()
    } else if lower.contains("optifine") || has("optifine") {
        "OptiFine".into()
    } else if lower.contains("forge") || has("minecraftforge") {
        "Forge".into()
    } else {
        String::new()
    }
}

fn modified_seconds(dir: &Path) -> Option<String> {
    let modified = std::fs::metadata(dir).ok()?.modified().ok()?;
    let seconds = modified.duration_since(UNIX_EPOCH).ok()?.as_secs();
    Some(seconds.to_string())
}

/// 读取单个版本目录的元信息；没有 <id>.json 且没有 <id>.jar 时视为不可识别。
pub fn read_meta(version_dir: &Path, id: &str) -> Option<VersionInfo> {
    let json_path = version_dir.join(format!("{id}.json"));
    let jar_path = version_dir.join(format!("{id}.jar"));
    if !json_path.is_file() && !jar_path.is_file() {
        return None;
    }
    let json: Value = std::fs::read_to_string(&json_path)
        .ok()
        .and_then(|content| serde_json::from_str(&content).ok())
        .unwrap_or(Value::Null);
    let java_major = json
        .get("javaVersion")
        .and_then(|value| value.get("majorVersion"))
        .and_then(Value::as_u64)
        .unwrap_or(8) as u32;
    let kind = match text(json.get("type")).as_str() {
        "snapshot" => "snapshot",
        "old_beta" => "old_beta",
        "old_alpha" => "old_alpha",
        _ => "release",
    }
    .to_string();
    Some(VersionInfo {
        id: id.to_string(),
        name: id.to_string(),
        kind,
        java_major,
        loader: detect_loader(id, &json),
        last_played: modified_seconds(version_dir),
    })
}

/// 列出目录里的所有版本；dir 可以是游戏根目录、versions 目录或单个版本目录。
pub fn scan(dir: &str) -> Vec<VersionInfo> {
    let root = crate::paths::normalize_game_dir(dir);
    if root.as_os_str().is_empty() {
        return Vec::new();
    }
    let entries = match std::fs::read_dir(crate::paths::versions_dir(&root)) {
        Ok(entries) => entries,
        Err(_) => return Vec::new(),
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let id = entry.file_name().to_string_lossy().to_string();
        if let Some(meta) = read_meta(&entry.path(), &id) {
            out.push(meta);
        }
    }
    out.sort_by(|a, b| b.last_played.cmp(&a.last_played));
    out
}

/// 解析后的完整版本：`json` 已经合并了 inheritsFrom 链。
pub struct ResolvedVersion {
    pub id: String,
    pub json: Value,
    pub client_jar: Option<PathBuf>,
    pub levels: Vec<String>,
}

pub fn resolve(versions_dir: &Path, version_id: &str) -> Result<ResolvedVersion, String> {
    let mut levels: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut id = version_id.to_string();
    let mut merged: Option<Value> = None;

    while !id.is_empty() {
        if !seen.insert(id.clone()) {
            return Err(format!("版本继承出现循环：{id}"));
        }
        let dir = versions_dir.join(&id);
        let file = dir.join(format!("{id}.json"));
        if !file.is_file() {
            return Err(if id == version_id {
                format!("版本 {id} 未安装，请先在「下载」页安装")
            } else {
                format!("缺少父版本 {id}，请先安装它")
            });
        }
        let content = std::fs::read_to_string(&file)
            .map_err(|error| format!("读取 {id}.json 失败：{error}"))?;
        let json: Value =
            serde_json::from_str(&content).map_err(|error| format!("{id}.json 解析失败：{error}"))?;
        levels.push(id.clone());
        merged = Some(match merged {
            Some(parent) => merge(&parent, &json),
            None => json.clone(),
        });
        id = text(json.get("inheritsFrom")).trim().to_string();
    }

    let mut json = merged.ok_or_else(|| String::from("版本文件为空"))?;
    if let Some(libraries) = json.get("libraries").and_then(Value::as_array).cloned() {
        json["libraries"] = Value::Array(dedupe_libraries(libraries));
    }
    let client_jar = levels.iter().find_map(|level| {
        let candidate = versions_dir.join(level).join(format!("{level}.jar"));
        candidate.is_file().then_some(candidate)
    });

    Ok(ResolvedVersion {
        id: version_id.to_string(),
        json,
        client_jar,
        levels,
    })
}

/// 库的去重标识：group:artifact[:classifier]，忽略版本。
pub fn library_key(lib: &Value) -> String {
    let name = text(lib.get("name")).to_lowercase();
    let parts: Vec<&str> = name.split(':').collect();
    if parts.len() >= 3 {
        let classifier = parts.get(3).copied().unwrap_or("");
        format!("{}:{}:{}", parts[0], parts[1], classifier)
    } else {
        name
    }
}

/// 同一 group:artifact 只保留一个版本，后出现的优先。
pub fn dedupe_libraries(libraries: Vec<Value>) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    let mut index: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for lib in libraries {
        let key = library_key(&lib);
        if key.is_empty() {
            out.push(lib);
            continue;
        }
        match index.get(&key) {
            Some(position) => out[*position] = lib,
            None => {
                index.insert(key, out.len());
                out.push(lib);
            }
        }
    }
    out
}

/// 合并 inheritsFrom 链：子版本覆盖父版本的同名库，参数父在前、子在后。
pub fn merge(parent: &Value, child: &Value) -> Value {
    let empty = Value::Object(Map::new());
    let parent = if parent.is_object() { parent } else { &empty };
    let child = if child.is_object() { child } else { &empty };

    let mut libraries: Vec<Value> = Vec::new();
    let mut index: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut add = |lib: Value, from_child: bool, libraries: &mut Vec<Value>| {
        let key = library_key(&lib);
        if key.is_empty() {
            libraries.push(lib);
            return;
        }
        match index.get(&key) {
            Some(position) => {
                if from_child {
                    libraries[*position] = lib;
                }
            }
            None => {
                index.insert(key, libraries.len());
                libraries.push(lib);
            }
        }
    };
    for lib in parent
        .get("libraries")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
    {
        add(lib, false, &mut libraries);
    }
    for lib in child
        .get("libraries")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
    {
        add(lib, true, &mut libraries);
    }

    let pick = |key: &str| -> Value {
        let from_child = child.get(key).cloned().unwrap_or(Value::Null);
        if !from_child.is_null() {
            from_child
        } else {
            parent.get(key).cloned().unwrap_or(Value::Null)
        }
    };

    let mut merged = child.as_object().cloned().unwrap_or_default();
    merged.remove("inheritsFrom");
    merged.insert("id".into(), pick("id"));
    merged.insert(
        "type".into(),
        {
            let kind = pick("type");
            if kind.is_null() {
                Value::String("release".into())
            } else {
                kind
            }
        },
    );
    merged.insert("mainClass".into(), pick("mainClass"));
    merged.insert("assetIndex".into(), pick("assetIndex"));
    merged.insert("assets".into(), pick("assets"));
    merged.insert("downloads".into(), {
        let mut downloads = parent
            .get("downloads")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        if let Some(child_downloads) = child.get("downloads").and_then(Value::as_object) {
            for (key, value) in child_downloads {
                downloads.insert(key.clone(), value.clone());
            }
        }
        Value::Object(downloads)
    });
    merged.insert("javaVersion".into(), pick("javaVersion"));
    merged.insert("logging".into(), pick("logging"));
    merged.insert("libraries".into(), Value::Array(libraries));

    let collect_args = |key: &str| -> Vec<Value> {
        let mut out = parent
            .get("arguments")
            .and_then(|value| value.get(key))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        out.extend(
            child
                .get("arguments")
                .and_then(|value| value.get(key))
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
        );
        out
    };
    let mut arguments = Map::new();
    arguments.insert("jvm".into(), Value::Array(collect_args("jvm")));
    arguments.insert("game".into(), Value::Array(collect_args("game")));
    merged.insert("arguments".into(), Value::Object(arguments));

    merged.insert("minecraftArguments".into(), {
        let from_child = child.get("minecraftArguments").cloned().unwrap_or(Value::Null);
        if from_child.is_null() {
            parent
                .get("minecraftArguments")
                .cloned()
                .unwrap_or(Value::Null)
        } else {
            from_child
        }
    });

    Value::Object(merged)
}
