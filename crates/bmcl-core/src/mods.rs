//! 模组 / 资源包 / 光影 / 数据包：Modrinth 与 CurseForge 搜索、版本列表与安装。

use serde_json::{json, Value};
use std::path::Path;

const MODRINTH_API: &str = "https://api.modrinth.com/v2";
const MODRINTH_UA: &str = "fft1145-bmcl/1.0 (github.com/fft1145/BMCL)";
const CURSEFORGE_API: &str = "https://api.curseforge.com/v1";
const CURSEFORGE_KEY: &str = "$2a$10$TK3CR9laZ1oUb51B1rXZJ.UQ.bLHZGEZ8Y86nbMacMf1rorvdkBWG";

fn text(value: Option<&Value>, fallback: &str) -> String {
    value
        .and_then(Value::as_str)
        .map(|item| item.to_string())
        .unwrap_or_else(|| fallback.to_string())
}

fn number(value: Option<&Value>) -> u64 {
    value.and_then(Value::as_u64).unwrap_or(0)
}

fn modrinth_search(query: &str, options: &Value) -> Result<Vec<Value>, String> {
    let project_type = text(options.get("projectType"), "mod");
    let game_version = text(options.get("gameVersion"), "");
    let mut facets: Vec<Value> = Vec::new();
    if matches!(
        project_type.as_str(),
        "mod" | "modpack" | "resourcepack" | "shader" | "datapack"
    ) {
        facets.push(json!([format!("project_type:{project_type}")]));
    }
    if !game_version.is_empty() {
        facets.push(json!([format!("versions:{game_version}")]));
    }
    let facets_text = serde_json::to_string(&facets).unwrap_or_else(|_| String::from("[]"));
    let index = match text(options.get("sort"), "relevance").as_str() {
        "downloads" => "downloads",
        "newest" => "newest",
        "updated" => "updated",
        _ => "relevance",
    };
    let url = format!(
        "{MODRINTH_API}/search?query={}&facets={}&limit={}&offset={}&index={}",
        urlencoding::encode(query),
        urlencoding::encode(&facets_text),
        number(options.get("limit")).max(20),
        number(options.get("offset")),
        index
    );
    let data = crate::http::get_json_with(&url, &[("User-Agent", MODRINTH_UA)])?;
    let hits = data
        .get("hits")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(hits
        .iter()
        .map(|hit| {
            json!({
                "id": text(hit.get("project_id"), ""),
                "slug": text(hit.get("slug"), ""),
                "title": text(hit.get("title"), ""),
                "author": text(hit.get("author"), ""),
                "description": text(hit.get("description"), ""),
                "downloads": number(hit.get("downloads")),
                "iconUrl": text(hit.get("icon_url"), ""),
                "categories": hit.get("categories").cloned().unwrap_or(Value::Array(Vec::new())),
                "versions": hit.get("versions").cloned().unwrap_or(Value::Array(Vec::new())),
                "projectType": text(hit.get("project_type"), &project_type),
                "source": "modrinth"
            })
        })
        .collect())
}

fn modrinth_versions(project_id: &str, game_version: &str) -> Result<Vec<Value>, String> {
    if project_id.trim().is_empty() {
        return Err(String::from("缺少模组 ID"));
    }
    let mut url = format!(
        "{MODRINTH_API}/project/{}/version",
        urlencoding::encode(project_id)
    );
    if !game_version.trim().is_empty() {
        url.push_str(&format!(
            "?game_versions={}",
            urlencoding::encode(&format!("[\"{}\"]", game_version.trim()))
        ));
    }
    let data = crate::http::get_json_with(&url, &[("User-Agent", MODRINTH_UA)])?;
    let list = data.as_array().cloned().unwrap_or_default();
    Ok(list
        .iter()
        .map(|version| {
            let files = version
                .get("files")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let file = files
                .iter()
                .find(|item| item.get("primary").and_then(Value::as_bool) == Some(true))
                .or_else(|| files.first())
                .cloned()
                .unwrap_or(Value::Null);
            json!({
                "id": text(version.get("id"), ""),
                "name": text(version.get("name"), ""),
                "versionNumber": text(version.get("version_number"), ""),
                "gameVersions": version.get("game_versions").cloned().unwrap_or(Value::Array(Vec::new())),
                "loaders": version.get("loaders").cloned().unwrap_or(Value::Array(Vec::new())),
                "fileName": text(file.get("filename"), ""),
                "fileUrl": text(file.get("url"), ""),
                "fileSize": number(file.get("size")),
                "datePublished": text(version.get("date_published"), "")
            })
        })
        .collect())
}

fn curse_get(path: &str, params: &[(String, String)], api_key: &str) -> Result<Value, String> {
    let mut url = format!("{CURSEFORGE_API}{path}");
    if !params.is_empty() {
        let query = params
            .iter()
            .map(|(key, value)| format!("{key}={}", urlencoding::encode(value)))
            .collect::<Vec<_>>()
            .join("&");
        url.push('?');
        url.push_str(&query);
    }
    let key = if api_key.trim().is_empty() {
        CURSEFORGE_KEY
    } else {
        api_key.trim()
    };
    let (status, bytes) = crate::http::request(
        "GET",
        &url,
        &[("x-api-key", key), ("Accept", "application/json")],
        None,
    )?;
    if !(200..300).contains(&status) {
        return Err(match status {
            401 | 403 => String::from("CurseForge API Key 无效或额度已用完，请在设置里填写自己的 Key"),
            404 => String::from("CurseForge 上找不到该项目"),
            other => format!("CurseForge 请求失败 HTTP {other}"),
        });
    }
    serde_json::from_slice(&bytes).map_err(|error| format!("解析 CurseForge 响应失败：{error}"))
}

fn curse_file_url(file: &Value) -> String {
    let download = text(file.get("downloadUrl"), "");
    if download.starts_with("http") {
        return download.replace("://mediafilez.", "://edge.");
    }
    let id = text(file.get("id"), "");
    let name = text(file.get("fileName"), "");
    if id.len() < 5 || name.is_empty() {
        return String::new();
    }
    let head: u64 = id[..4].parse().unwrap_or(0);
    let tail: u64 = id[4..].parse().unwrap_or(0);
    format!(
        "https://edge.forgecdn.net/files/{head}/{tail}/{}",
        urlencoding::encode(&name)
    )
}

fn curse_search(query: &str, options: &Value) -> Result<Vec<Value>, String> {
    let project_type = text(options.get("projectType"), "mod");
    let class_id = match project_type.as_str() {
        "mod" => "6",
        "modpack" => "4471",
        "datapack" => "6945",
        "shader" => "6552",
        "resourcepack" => "12",
        "world" => "17",
        _ => "6",
    };
    let sort_field = match text(options.get("sort"), "downloads").as_str() {
        "relevance" => "4",
        "follows" | "popularity" => "2",
        "newest" => "11",
        "updated" => "3",
        _ => "6",
    };
    let mut params: Vec<(String, String)> = vec![
        ("gameId".into(), "432".into()),
        ("sortOrder".into(), "desc".into()),
        ("pageSize".into(), number(options.get("limit")).max(20).min(50).to_string()),
        ("sortField".into(), sort_field.into()),
        ("classId".into(), class_id.into()),
    ];
    let game_version = text(options.get("gameVersion"), "");
    if !game_version.is_empty() {
        params.push(("gameVersion".into(), game_version));
    }
    if !query.trim().is_empty() {
        params.push(("searchFilter".into(), query.trim().to_string()));
    }
    let offset = number(options.get("offset"));
    if offset > 0 {
        params.push(("index".into(), offset.to_string()));
    }
    let api_key = text(options.get("apiKey"), "");
    let data = curse_get("/mods/search", &params, &api_key)?;
    let list = data
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(list
        .iter()
        .map(|project| {
            let logo = project.get("logo").cloned().unwrap_or(Value::Null);
            let authors: Vec<String> = project
                .get("authors")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.get("name").and_then(Value::as_str))
                        .map(|name| name.to_string())
                        .collect()
                })
                .unwrap_or_default();
            let categories: Vec<String> = project
                .get("categories")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.get("name").and_then(Value::as_str))
                        .map(|name| name.to_string())
                        .collect()
                })
                .unwrap_or_default();
            json!({
                "id": project.get("id").map(|value| value.to_string()).unwrap_or_default().trim_matches('"').to_string(),
                "slug": text(project.get("slug"), ""),
                "title": text(project.get("name"), ""),
                "author": authors.join(", "),
                "description": text(project.get("summary"), ""),
                "downloads": number(project.get("downloadCount")),
                "iconUrl": text(logo.get("thumbnailUrl"), &text(logo.get("url"), "")),
                "categories": categories,
                "versions": Vec::<String>::new(),
                "projectType": project_type,
                "source": "curseforge",
                "webUrl": text(project.get("links").and_then(|value| value.get("websiteUrl")), "")
            })
        })
        .collect())
}

fn curse_files(project_id: &str, game_version: &str, api_key: &str) -> Result<Vec<Value>, String> {
    if project_id.trim().is_empty() {
        return Err(String::from("缺少项目 ID"));
    }
    let mut params: Vec<(String, String)> = vec![("pageSize".into(), "100".into())];
    if !game_version.trim().is_empty() {
        params.push(("gameVersion".into(), game_version.trim().to_string()));
    }
    let data = curse_get(
        &format!("/mods/{}/files", urlencoding::encode(project_id)),
        &params,
        api_key,
    )?;
    let mut out: Vec<Value> = data
        .get("data")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|file| {
                    json!({
                        "id": file.get("id").map(|value| value.to_string()).unwrap_or_default().trim_matches('"').to_string(),
                        "name": text(file.get("displayName"), &text(file.get("fileName"), "")),
                        "versionNumber": text(file.get("displayName"), &text(file.get("fileName"), "")),
                        "gameVersions": file.get("gameVersions").cloned().unwrap_or(Value::Array(Vec::new())),
                        "loaders": file.get("modLoader").map(|value| json!([value])).unwrap_or(Value::Array(Vec::new())),
                        "fileName": text(file.get("fileName"), ""),
                        "fileUrl": curse_file_url(file),
                        "fileSize": number(file.get("fileSize")),
                        "datePublished": text(file.get("fileDate"), ""),
                        "releaseType": file.get("releaseType").cloned().unwrap_or(Value::Null),
                        "source": "curseforge"
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| {
        b.get("datePublished")
            .and_then(Value::as_str)
            .unwrap_or("")
            .cmp(a.get("datePublished").and_then(Value::as_str).unwrap_or(""))
    });
    Ok(out)
}

/// 按来源聚合搜索；CurseForge 失败时自动回退到 Modrinth。
pub fn search_projects(query: &str, options: &Value) -> Result<Vec<Value>, String> {
    if text(options.get("source"), "curseforge") == "modrinth" {
        return modrinth_search(query, options);
    }
    match curse_search(query, options) {
        Ok(list) => Ok(list),
        Err(error) => {
            let lower = error.to_lowercase();
            if lower.contains("403") || lower.contains("401") || lower.contains("无效") {
                modrinth_search(query, options)
            } else {
                Err(error)
            }
        }
    }
}

pub fn project_files(
    source: &str,
    project_id: &str,
    game_version: &str,
    api_key: &str,
) -> Result<Vec<Value>, String> {
    if source == "modrinth" {
        modrinth_versions(project_id, game_version)
    } else {
        curse_files(project_id, game_version, api_key)
    }
}

/// 安装项目文件到对应目录（模组 / 资源包 / 光影 / 数据包）。
pub fn install_mod(
    file_url: &str,
    file_name: &str,
    game_dir: &Path,
    project_type: &str,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<Value, String> {
    if file_url.trim().is_empty() || file_name.trim().is_empty() {
        return Err(String::from("文件信息不完整"));
    }
    let dir_name = crate::tools::project_dir_name(project_type);
    let target_dir = game_dir.join(dir_name);
    std::fs::create_dir_all(&target_dir).map_err(|error| format!("创建目录失败：{error}"))?;
    let safe_name = Path::new(file_name)
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| String::from("download.bin"));
    let dest = target_dir.join(safe_name);
    let size = crate::http::download(file_url, &dest, &[], progress)?;
    Ok(json!({
        "path": dest.to_string_lossy(),
        "size": size,
        "type": if project_type.is_empty() { "mod" } else { project_type }
    }))
}
