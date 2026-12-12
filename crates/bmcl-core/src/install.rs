//! 版本安装：原版、Fabric、Forge / NeoForge、OptiFine。

use crate::installer;
use crate::java::{self, JavaInfo};
use crate::manifest;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub struct Dirs {
    pub versions: PathBuf,
    pub libraries: PathBuf,
    pub assets: PathBuf,
}

pub fn dirs(game_dir: &Path) -> Dirs {
    Dirs {
        versions: game_dir.join("versions"),
        libraries: game_dir.join("libraries"),
        assets: game_dir.join("assets"),
    }
}

fn write_json(file: &Path, json: &Value) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("创建目录失败：{error}"))?;
    }
    let text = serde_json::to_string_pretty(json).map_err(|error| error.to_string())?;
    std::fs::write(file, text).map_err(|error| format!("写入失败：{error}"))
}

fn base_installed(game_dir: &Path, version_id: &str) -> bool {
    game_dir
        .join("versions")
        .join(version_id)
        .join(format!("{version_id}.json"))
        .is_file()
}

/// 安装原版（含资源文件与运行库）。
pub fn install_version(
    game_dir: &Path,
    version_id: &str,
    source: &str,
    progress: &(dyn Fn(&str, usize, usize) + Sync),
) -> Result<Value, String> {
    progress("获取版本清单", 0, 0);
    let remote = manifest::fetch_manifest(source)?;
    let version = manifest::find_version(&remote, version_id)
        .ok_or_else(|| format!("版本清单中没有 {version_id}"))?;
    progress("下载版本描述文件", 0, 0);
    let url = version
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let (json, active_source) = manifest::fetch_version_json(&url, &remote.source)?;
    let target = dirs(game_dir);
    let file = target.versions.join(version_id).join(format!("{version_id}.json"));
    write_json(&file, &json)?;

    let plan = installer::build_plan(
        &json,
        &target.versions,
        &target.libraries,
        &target.assets,
        &active_source,
        version_id,
    );
    progress("下载核心文件", 0, plan.files.len());
    let (failed, errors) = installer::run_plan(&plan.files, 6, 3, &|done, total, _, failed| {
        progress("下载核心文件", done, total);
        let _ = failed;
    });
    if failed > 0 {
        return Err(format!(
            "有 {failed} 个文件下载失败：{}",
            errors.first().cloned().unwrap_or_default()
        ));
    }

    for (archive, dest) in &plan.natives {
        let archive = PathBuf::from(archive);
        if archive.is_file() {
            progress("解压运行库", 0, plan.natives.len());
            installer::extract_zip(&archive, &PathBuf::from(dest))?;
        }
    }

    if !plan.asset_index_id.is_empty() {
        let index_file = target
            .assets
            .join("indexes")
            .join(format!("{}.json", plan.asset_index_id));
        if let Ok(text) = std::fs::read_to_string(&index_file) {
            if let Ok(index) = serde_json::from_str::<Value>(&text) {
                let assets = installer::build_asset_plan(
                    &index,
                    &target.assets,
                    &plan.asset_base,
                    &active_source,
                );
                if !assets.is_empty() {
                    progress("下载游戏资源", 0, assets.len());
                    let _ = installer::run_plan(&assets, 8, 2, &|done, total, _, _| {
                        progress("下载游戏资源", done, total);
                    });
                }
            }
        }
    }
    progress("完成", 1, 1);
    Ok(json!({ "versionId": version_id, "files": plan.files.len() }))
}

/// 安装 Fabric（原版 + Loader 继承）。
pub fn install_fabric(
    game_dir: &Path,
    game_version: &str,
    loader_version: &str,
    source: &str,
    progress: &(dyn Fn(&str, usize, usize) + Sync),
) -> Result<Value, String> {
    let game = game_version.trim();
    if game.is_empty() {
        return Err(String::from("请先选择要安装 Fabric 的游戏版本"));
    }
    if !base_installed(game_dir, game) {
        progress("安装原版", 0, 0);
        install_version(game_dir, game, source, progress)?;
    }
    let mut loader = loader_version.trim().to_string();
    if loader.is_empty() {
        progress("获取 Fabric Loader 版本", 0, 0);
        let list = crate::http::get_json(&format!(
            "https://meta.fabricmc.net/v2/versions/loader/{}",
            urlencoding::encode(game)
        ))?;
        let entries = list.as_array().cloned().unwrap_or_default();
        let stable = entries.iter().find(|item| {
            item.get("loader")
                .and_then(|value| value.get("stable"))
                .and_then(Value::as_bool)
                == Some(true)
        });
        loader = (stable.or_else(|| entries.first()))
            .and_then(|item| item.get("loader"))
            .and_then(|value| value.get("version"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
    }
    if loader.is_empty() {
        return Err(String::from("没有找到可用的 Fabric Loader 版本"));
    }
    progress("下载 Fabric 配置", 0, 0);
    let mut profile = crate::http::get_json(&format!(
        "https://meta.fabricmc.net/v2/versions/loader/{}/{}/profile/json",
        urlencoding::encode(game),
        urlencoding::encode(&loader)
    ))?;
    if !profile.is_object() {
        return Err(String::from("Fabric 返回的配置格式不正确"));
    }
    let id = format!("{game}-Fabric {loader}");
    if let Some(map) = profile.as_object_mut() {
        map.insert("id".into(), Value::String(id.clone()));
        map.insert("inheritsFrom".into(), Value::String(game.to_string()));
    }
    let target = dirs(game_dir);
    write_json(
        &target.versions.join(&id).join(format!("{id}.json")),
        &profile,
    )?;
    let plan = installer::build_plan(
        &profile,
        &target.versions,
        &target.libraries,
        &target.assets,
        source,
        &id,
    );
    progress("下载 Fabric 运行库", 0, plan.files.len());
    let (failed, errors) = installer::run_plan(&plan.files, 6, 3, &|done, total, _, _| {
        progress("下载 Fabric 运行库", done, total);
    });
    if failed > 0 {
        return Err(format!(
            "有 {failed} 个 Fabric 运行库下载失败：{}",
            errors.first().cloned().unwrap_or_default()
        ));
    }
    progress("完成", 1, 1);
    Ok(json!({
        "versionId": id,
        "loaderVersion": loader,
        "files": plan.files.len()
    }))
}

pub fn list_fabric_loaders(game_version: &str) -> Result<Vec<Value>, String> {
    let game = game_version.trim();
    if game.is_empty() {
        return Ok(Vec::new());
    }
    let list = crate::http::get_json(&format!(
        "https://meta.fabricmc.net/v2/versions/loader/{}",
        urlencoding::encode(game)
    ))?;
    let entries = list.as_array().cloned().unwrap_or_default();
    Ok(entries
        .iter()
        .take(30)
        .filter_map(|item| {
            let loader = item.get("loader")?;
            let version = loader.get("version").and_then(Value::as_str)?;
            if version.is_empty() {
                return None;
            }
            Some(json!({
                "version": version,
                "stable": loader.get("stable").and_then(Value::as_bool).unwrap_or(false)
            }))
        })
        .collect())
}

fn neo_forge_prefix(game_version: &str) -> Option<String> {
    let parts: Vec<&str> = game_version.trim().split('.').collect();
    if parts.len() < 3 || parts[0] != "1" {
        return None;
    }
    Some(format!("{}.{}.", parts[1], parts[2]))
}

pub fn list_forge_loaders(game_version: &str, loader: &str) -> Result<Vec<Value>, String> {
    let game = game_version.trim();
    if game.is_empty() {
        return Err(String::from("请先选择游戏版本"));
    }
    if loader == "neoforge" {
        let xml = crate::http::get_text(
            "https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml",
        )?;
        let prefix = neo_forge_prefix(game).ok_or_else(|| String::from("NeoForge 不支持该游戏版本"))?;
        let mut versions: Vec<String> = Vec::new();
        let mut rest = xml.as_str();
        while let Some(start) = rest.find("<version>") {
            let after = &rest[start + 9..];
            let Some(end) = after.find("</version>") else {
                break;
            };
            let version = after[..end].trim().to_string();
            if version.starts_with(&prefix) {
                versions.push(version);
            }
            rest = &after[end..];
        }
        versions.reverse();
        return Ok(versions
            .into_iter()
            .take(30)
            .map(|version| json!({ "version": version }))
            .collect());
    }
    let promo = crate::http::get_json(
        "https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json",
    )?;
    let promos = promo
        .get("promos")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::new();
    if let Some(value) = promos
        .get(&format!("{game}-recommended"))
        .and_then(Value::as_str)
    {
        out.push(json!({ "version": value, "tag": "recommended" }));
    }
    if let Some(value) = promos.get(&format!("{game}-latest")).and_then(Value::as_str) {
        let recommended = promos
            .get(&format!("{game}-recommended"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if value != recommended {
            out.push(json!({ "version": value, "tag": "latest" }));
        }
    }
    if out.is_empty() {
        return Err(format!("Forge 没有为 Minecraft {game} 提供安装器"));
    }
    Ok(out)
}

pub fn list_optifine_loaders(game_version: &str) -> Result<Vec<Value>, String> {
    let game = game_version.trim();
    if game.is_empty() {
        return Ok(Vec::new());
    }
    let list = crate::http::get_json("https://bmclapi2.bangbang93.com/optifine/versionList")?;
    let entries = list.as_array().cloned().unwrap_or_default();
    let mut matched: Vec<Value> = entries
        .into_iter()
        .filter(|item| item.get("mcversion").and_then(Value::as_str) == Some(game))
        .collect();
    if matched.is_empty() {
        return Err(format!("OptiFine 暂不支持 Minecraft {game}"));
    }
    let stable: Vec<Value> = matched
        .iter()
        .filter(|item| {
            !item
                .get("filename")
                .and_then(Value::as_str)
                .map(|name| name.to_lowercase().starts_with("preview_"))
                .unwrap_or(false)
        })
        .cloned()
        .collect();
    if !stable.is_empty() {
        matched = stable;
    }
    matched.sort_by(|a, b| {
        b.get("patch")
            .and_then(Value::as_str)
            .unwrap_or("")
            .cmp(a.get("patch").and_then(Value::as_str).unwrap_or(""))
    });
    Ok(matched
        .into_iter()
        .take(30)
        .map(|item| {
            json!({
                "version": format!(
                    "{} {}",
                    item.get("type").and_then(Value::as_str).unwrap_or(""),
                    item.get("patch").and_then(Value::as_str).unwrap_or("")
                ),
                "type": item.get("type").and_then(Value::as_str).unwrap_or(""),
                "patch": item.get("patch").and_then(Value::as_str).unwrap_or(""),
                "filename": item.get("filename").and_then(Value::as_str).unwrap_or(""),
                "forge": item.get("forge").and_then(Value::as_str).unwrap_or("")
            })
        })
        .collect())
}

fn detect_created(versions_dir: &Path, before: &[String], keyword: &str, game: &str) -> Option<String> {
    let after: Vec<String> = std::fs::read_dir(versions_dir)
        .ok()?
        .flatten()
        .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .collect();
    let created: Vec<&String> = after.iter().filter(|id| !before.contains(id)).collect();
    if let Some(found) = created
        .iter()
        .find(|id| id.to_lowercase().contains(&keyword.to_lowercase()))
    {
        return Some((*found).clone());
    }
    after.into_iter().find(|id| {
        let lower = id.to_lowercase();
        lower.contains(&game.to_lowercase()) && lower.contains(&keyword.to_lowercase())
    })
}

fn run_installer(
    java_path: &str,
    jar: &Path,
    game_dir: &Path,
    log: &dyn Fn(&str),
) -> Result<(), String> {
    let output = std::process::Command::new(java_path)
        .arg("-jar")
        .arg(jar)
        .arg("--installClient")
        .arg(game_dir)
        .current_dir(game_dir)
        .output()
        .map_err(|error| format!("运行安装器失败：{error}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    for line in stdout.lines().chain(stderr.lines()) {
        log(line);
    }
    if !output.status.success() {
        let tail: String = format!("{stdout}{stderr}")
            .chars()
            .rev()
            .take(600)
            .collect::<Vec<char>>()
            .into_iter()
            .rev()
            .collect();
        return Err(format!("安装器退出码 {}：{tail}", output.status));
    }
    Ok(())
}

/// 安装 Forge / NeoForge。
pub fn install_forge(
    game_dir: &Path,
    game_version: &str,
    loader: &str,
    loader_version: &str,
    java_path: &str,
    source: &str,
    progress: &(dyn Fn(&str, usize, usize) + Sync),
    log: &dyn Fn(&str),
) -> Result<Value, String> {
    let game = game_version.trim();
    if game.is_empty() {
        return Err(String::from("请先选择游戏版本"));
    }
    let kind = if loader == "neoforge" { "neoforge" } else { "forge" };
    if !base_installed(game_dir, game) {
        progress("安装原版", 0, 0);
        install_version(game_dir, game, source, progress)?;
    }
    let mut version = loader_version.trim().to_string();
    if version.is_empty() {
        version = list_forge_loaders(game, kind)?
            .first()
            .and_then(|item| item.get("version"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
    }
    let probe = java::probe(if java_path.trim().is_empty() {
        if cfg!(windows) {
            "javaw"
        } else {
            "java"
        }
    } else {
        java_path
    });
    if !probe.ok {
        return Err(format!("没有找到可用的 Java，无法运行安装器：{}", probe.message));
    }
    let target = dirs(game_dir);
    let jar_url = if kind == "neoforge" {
        format!(
            "https://maven.neoforged.net/releases/net/neoforged/neoforge/{version}/neoforge-{version}-installer.jar"
        )
    } else {
        format!(
            "https://maven.minecraftforge.net/net/minecraftforge/forge/{game}-{version}/forge-{game}-{version}-installer.jar"
        )
    };
    let tmp = std::env::temp_dir().join(format!("bmcl-{kind}-installer-{version}.jar"));
    progress(&format!("下载 {kind} 安装器"), 0, 0);
    crate::http::download(&jar_url, &tmp, &[], &mut |_, _| {})?;
    let before: Vec<String> = std::fs::read_dir(&target.versions)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| entry.file_name().to_string_lossy().to_string())
                .collect()
        })
        .unwrap_or_default();
    progress(&format!("运行 {kind} 安装器（可能需要几分钟）"), 0, 0);
    log(&format!("运行 {kind} 安装器：{version}"));
    let result = run_installer(&probe.path, &tmp, game_dir, log);
    let _ = std::fs::remove_file(&tmp);
    result?;
    let matched = detect_created(&target.versions, &before, kind, game)
        .ok_or_else(|| format!("{kind} 安装器运行完成，但没有找到生成的新版本，请查看日志"))?;
    progress("完成", 1, 1);
    Ok(json!({ "versionId": matched, "loaderVersion": version }))
}

/// 安装 OptiFine（官方安装器）。
pub fn install_optifine(
    game_dir: &Path,
    game_version: &str,
    loader_version: &str,
    java_path: &str,
    source: &str,
    progress: &(dyn Fn(&str, usize, usize) + Sync),
    log: &dyn Fn(&str),
) -> Result<Value, String> {
    let game = game_version.trim();
    if game.is_empty() {
        return Err(String::from("请先选择游戏版本"));
    }
    if !base_installed(game_dir, game) {
        progress("安装原版", 0, 0);
        install_version(game_dir, game, source, progress)?;
    }
    let trimmed = loader_version.trim();
    let (mut kind, mut patch) = (String::new(), String::new());
    if let Some(index) = trimmed.rfind(' ') {
        kind = trimmed[..index].trim().to_string();
        patch = trimmed[index + 1..].trim().to_string();
    } else if !trimmed.is_empty() {
        patch = trimmed.to_string();
    }
    if kind.is_empty() || patch.is_empty() {
        let first = list_optifine_loaders(game)?
            .first()
            .cloned()
            .ok_or_else(|| format!("OptiFine 暂不支持 Minecraft {game}"))?;
        kind = first.get("type").and_then(Value::as_str).unwrap_or("").to_string();
        patch = first.get("patch").and_then(Value::as_str).unwrap_or("").to_string();
    }
    let probe = java::probe(if java_path.trim().is_empty() {
        if cfg!(windows) {
            "javaw"
        } else {
            "java"
        }
    } else {
        java_path
    });
    if !probe.ok {
        return Err(format!("没有找到可用的 Java，无法运行安装器：{}", probe.message));
    }
    let jar_url = format!(
        "https://bmclapi2.bangbang93.com/optifine/{}/{}/{}",
        urlencoding::encode(game),
        urlencoding::encode(&kind),
        urlencoding::encode(&patch)
    );
    let target = dirs(game_dir);
    let tmp = std::env::temp_dir().join(format!(
        "bmcl-optifine-{game}-{kind}-{patch}.jar"
    ));
    progress("下载 OptiFine 安装器", 0, 0);
    crate::http::download(&jar_url, &tmp, &[], &mut |_, _| {})?;
    let before: Vec<String> = std::fs::read_dir(&target.versions)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| entry.file_name().to_string_lossy().to_string())
                .collect()
        })
        .unwrap_or_default();
    progress("运行 OptiFine 安装器（可能需要几分钟）", 0, 0);
    log(&format!("运行 OptiFine 安装器：{kind} {patch}"));
    let result = run_installer(&probe.path, &tmp, game_dir, log);
    let _ = std::fs::remove_file(&tmp);
    result?;
    let matched = detect_created(&target.versions, &before, "OptiFine", game)
        .ok_or_else(|| String::from("OptiFine 安装器运行完成，但没有找到生成的新版本，请查看日志"))?;
    progress("完成", 1, 1);
    Ok(json!({
        "versionId": matched,
        "loaderVersion": format!("{kind} {patch}")
    }))
}

/// 从已安装版本里挑最合适的 Java。
pub fn pick_java_for_major(list: &[JavaInfo], major: u32) -> Option<JavaInfo> {
    let usable: Vec<&JavaInfo> = list.iter().filter(|item| item.ok).collect();
    if let Some(exact) = usable.iter().find(|item| item.major == major) {
        return Some((*exact).clone());
    }
    if let Some(newer) = usable
        .iter()
        .filter(|item| item.major >= major)
        .min_by_key(|item| item.major)
    {
        return Some((*newer).clone());
    }
    usable.iter().max_by_key(|item| item.major).map(|item| (*item).clone())
}
