//! 版本安装器：根据版本 JSON 生成下载清单并执行下载。

use crate::manifest::{candidate_urls, source};
use crate::rules;
use serde::Serialize;
use serde_json::Value;
use sha1::{Digest, Sha1};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanFile {
    pub url: String,
    pub urls: Vec<String>,
    pub path: String,
    pub sha1: String,
    pub size: u64,
    pub kind: String,
}

pub struct Plan {
    pub files: Vec<PlanFile>,
    pub natives: Vec<(String, String)>,
    pub asset_base: String,
    pub asset_index_id: String,
}

pub fn sha1_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha1::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

/// `group:artifact:version[:classifier][@ext]` → Maven 相对路径。
pub fn library_path(name: &str) -> String {
    let (body, ext) = match name.split_once('@') {
        Some((body, ext)) => (body, ext),
        None => (name, "jar"),
    };
    let parts: Vec<&str> = body.split(':').collect();
    if parts.len() < 3 {
        return String::new();
    }
    let group = parts[0].replace('.', "/");
    let artifact = parts[1];
    let version = parts[2];
    let classifier = parts.get(3).copied().unwrap_or("");
    let file = if classifier.is_empty() {
        format!("{artifact}-{version}.{ext}")
    } else {
        format!("{artifact}-{version}-{classifier}.{ext}")
    };
    format!("{group}/{artifact}/{version}/{file}")
}

fn text(value: Option<&Value>) -> String {
    value.and_then(Value::as_str).unwrap_or("").to_string()
}

fn number(value: Option<&Value>) -> u64 {
    value.and_then(Value::as_u64).unwrap_or(0)
}

fn make_file(url: &str, path: &Path, sha1: &str, size: u64, kind: &str, src: &str) -> PlanFile {
    PlanFile {
        url: url.to_string(),
        urls: candidate_urls(url, src),
        path: path.to_string_lossy().to_string(),
        sha1: sha1.to_string(),
        size,
        kind: kind.to_string(),
    }
}

/// 生成下载计划。
pub fn build_plan(
    json: &Value,
    versions_dir: &Path,
    libraries_dir: &Path,
    assets_dir: &Path,
    src: &str,
    version_id: &str,
) -> Plan {
    let ctx = rules::detect();
    let asset_base = source(src).asset_base.to_string();
    let version_dir = versions_dir.join(version_id);
    let mut files: Vec<PlanFile> = Vec::new();
    let mut natives: Vec<(String, String)> = Vec::new();

    if let Some(client) = json.get("downloads").and_then(|value| value.get("client")) {
        files.push(make_file(
            &text(client.get("url")),
            &version_dir.join(format!("{version_id}.jar")),
            &text(client.get("sha1")),
            number(client.get("size")),
            "client",
            src,
        ));
    }

    if let Some(logging) = json
        .get("logging")
        .and_then(|value| value.get("client"))
        .and_then(|value| value.get("file"))
    {
        files.push(make_file(
            &text(logging.get("url")),
            &version_dir.join("log4j.xml"),
            &text(logging.get("sha1")),
            number(logging.get("size")),
            "logging",
            src,
        ));
    }

    let libraries = json
        .get("libraries")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for lib in &libraries {
        if !rules::allowed(lib.get("rules"), &ctx) {
            continue;
        }
        let artifact = lib.get("downloads").and_then(|value| value.get("artifact"));
        let name = text(lib.get("name"));
        match artifact {
            Some(artifact) if !text(artifact.get("url")).is_empty() => {
                let relative = {
                    let given = text(artifact.get("path"));
                    if given.is_empty() {
                        library_path(&name)
                    } else {
                        given
                    }
                };
                files.push(make_file(
                    &text(artifact.get("url")),
                    &libraries_dir.join(relative),
                    &text(artifact.get("sha1")),
                    number(artifact.get("size")),
                    "library",
                    src,
                ));
            }
            _ => {
                // 只给 name + url 的 Maven 布局库（Fabric、部分 Forge 元数据）
                let base = text(lib.get("url"));
                if !base.is_empty() && !name.is_empty() {
                    let relative = library_path(&name);
                    let url = format!("{}/{}", base.trim_end_matches('/'), relative);
                    files.push(make_file(
                        &url,
                        &libraries_dir.join(relative),
                        "",
                        0,
                        "library-maven",
                        src,
                    ));
                }
            }
        }

        // 旧版 natives（classifiers 形式）
        let native_key = lib
            .get("natives")
            .and_then(|value| value.get(ctx.name))
            .and_then(Value::as_str)
            .map(|value| {
                value
                    .replace("${arch}", if ctx.arch == "x86" { "32" } else { "64" })
            });
        if let Some(native_key) = native_key {
            if let Some(classifier) = lib
                .get("downloads")
                .and_then(|value| value.get("classifiers"))
                .and_then(|value| value.get(&native_key))
            {
                let url = text(classifier.get("url"));
                if !url.is_empty() {
                    let relative = {
                        let given = text(classifier.get("path"));
                        if given.is_empty() {
                            let parts: Vec<&str> = name.split(':').collect();
                            if parts.len() >= 3 {
                                let group = parts[0].replace('.', "/");
                                format!(
                                    "{group}/{}/{}/{}-{}-{}.jar",
                                    parts[1], parts[2], parts[1], parts[2], native_key
                                )
                            } else {
                                String::new()
                            }
                        } else {
                            given
                        }
                    };
                    if !relative.is_empty() {
                        let lib_path = libraries_dir.join(relative);
                        files.push(make_file(
                            &url,
                            &lib_path,
                            &text(classifier.get("sha1")),
                            number(classifier.get("size")),
                            "natives",
                            src,
                        ));
                        natives.push((
                            lib_path.to_string_lossy().to_string(),
                            version_dir
                                .join("natives")
                                .to_string_lossy()
                                .to_string(),
                        ));
                    }
                }
            }
        }
    }

    let mut asset_index_id = String::new();
    if let Some(index) = json.get("assetIndex") {
        asset_index_id = text(index.get("id"));
        let url = text(index.get("url"));
        if !url.is_empty() {
            files.push(make_file(
                &url,
                &assets_dir.join("indexes").join(format!("{asset_index_id}.json")),
                &text(index.get("sha1")),
                number(index.get("size")),
                "asset-index",
                src,
            ));
        }
    }

    Plan {
        files,
        natives,
        asset_base,
        asset_index_id,
    }
}

/// 根据资源索引生成对象下载清单。
pub fn build_asset_plan(
    index: &Value,
    assets_dir: &Path,
    asset_base: &str,
    src: &str,
) -> Vec<PlanFile> {
    let mut files = Vec::new();
    if let Some(objects) = index.get("objects").and_then(Value::as_object) {
        for (_, object) in objects {
            let hash = text(object.get("hash"));
            if hash.len() < 2 {
                continue;
            }
            let prefix = &hash[..2];
            let url = format!("{asset_base}/{prefix}/{hash}");
            files.push(make_file(
                &url,
                &assets_dir.join("objects").join(prefix).join(&hash),
                &hash,
                number(object.get("size")),
                "asset",
                src,
            ));
        }
    }
    files
}

fn download_one(file: &PlanFile) -> Result<u64, String> {
    let path = PathBuf::from(&file.path);
    if !file.sha1.is_empty() && path.is_file() {
        if let Ok(existing) = fs::read(&path) {
            if sha1_hex(&existing) == file.sha1 {
                return Ok(0);
            }
        }
    }
    let urls: Vec<String> = if file.urls.is_empty() {
        vec![file.url.clone()]
    } else {
        file.urls.clone()
    };
    let mut last = format!("下载失败：{}", file.url);
    for url in urls {
        match crate::http::download(&url, &path, &[], &mut |_, _| {}) {
            Ok(size) => {
                if file.sha1.is_empty() {
                    return Ok(size);
                }
                match fs::read(&path) {
                    Ok(data) => {
                        if sha1_hex(&data) == file.sha1 {
                            return Ok(size);
                        }
                        last = format!("文件校验失败：{}", path.display());
                    }
                    Err(error) => last = format!("读取失败：{error}"),
                }
            }
            Err(error) => last = error,
        }
    }
    Err(last)
}

/// 并发下载，带失败重试。返回（失败数量，错误信息）。
pub fn run_plan(
    files: &[PlanFile],
    concurrency: usize,
    retry: usize,
    progress: &(dyn Fn(usize, usize, u64, usize) + Sync),
) -> (usize, Vec<String>) {
    let total = files.len();
    if total == 0 {
        return (0, Vec::new());
    }
    let cursor = AtomicUsize::new(0);
    let done = AtomicUsize::new(0);
    let bytes = AtomicU64::new(0);
    let failed = AtomicUsize::new(0);
    let errors: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let workers = concurrency.clamp(1, 16).min(total);
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let index = cursor.fetch_add(1, Ordering::SeqCst);
                if index >= total {
                    break;
                }
                let file = &files[index];
                let mut last = String::new();
                let mut ok = false;
                for attempt in 0..=retry {
                    match download_one(file) {
                        Ok(written) => {
                            bytes.fetch_add(written, Ordering::SeqCst);
                            ok = true;
                            break;
                        }
                        Err(error) => {
                            last = error;
                            if attempt < retry {
                                std::thread::sleep(std::time::Duration::from_millis(
                                    800 * (attempt as u64 + 1),
                                ));
                            }
                        }
                    }
                }
                if !ok {
                    failed.fetch_add(1, Ordering::SeqCst);
                    if let Ok(mut list) = errors.lock() {
                        list.push(format!("{}：{last}", file.path));
                    }
                }
                let finished = done.fetch_add(1, Ordering::SeqCst) + 1;
                progress(
                    finished,
                    total,
                    bytes.load(Ordering::SeqCst),
                    failed.load(Ordering::SeqCst),
                );
            });
        }
    });
    let failed_count = failed.load(Ordering::SeqCst);
    let list = errors.into_inner().unwrap_or_default();
    (failed_count, list)
}

/// 解压 zip（只解常规文件，忽略目录项）。
pub fn extract_zip(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let file = fs::File::open(zip_path).map_err(|error| format!("打开压缩包失败：{error}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|error| format!("读取压缩包失败：{error}"))?;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|error| format!("读取压缩包条目失败：{error}"))?;
        let Some(relative) = entry.enclosed_name() else {
            continue;
        };
        let out = dest.join(relative);
        if entry.is_dir() {
            let _ = fs::create_dir_all(&out);
            continue;
        }
        if let Some(parent) = out.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let mut target = fs::File::create(&out).map_err(|error| format!("写入失败：{error}"))?;
        std::io::copy(&mut entry, &mut target).map_err(|error| format!("解压失败：{error}"))?;
    }
    Ok(())
}
