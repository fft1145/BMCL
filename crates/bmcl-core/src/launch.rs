use crate::rules::{allowed, OsContext};
use crate::versions::ResolvedVersion;
use md5::{Digest, Md5};
use serde_json::Value;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};

/// 一次启动所需的全部输入。
pub struct LaunchRequest {
    pub version: ResolvedVersion,
    pub game_dir: PathBuf,
    pub assets_dir: PathBuf,
    pub libraries_dir: PathBuf,
    pub natives_dir: PathBuf,
    pub java_path: String,
    pub player_name: String,
    pub uuid: String,
    pub access_token: String,
    pub user_type: String,
    pub memory_mb: u32,
    pub extra_jvm_args: Vec<String>,
    pub launcher_version: String,
}

/// 组装完成的启动命令。
pub struct BuiltCommand {
    pub program: String,
    pub args: Vec<String>,
}

impl BuiltCommand {
    /// 用于日志与「复制启动命令」的可读形式。
    pub fn display(&self) -> String {
        let mut out = String::new();
        out.push_str(&self.program);
        for arg in &self.args {
            out.push(' ');
            if arg.contains(' ') {
                out.push('"');
                out.push_str(arg);
                out.push('"');
            } else {
                out.push_str(arg);
            }
        }
        out
    }
}

/// 离线账户 UUID，等价于 `UUID.nameUUIDFromBytes("OfflinePlayer:<name>")`。
pub fn offline_uuid(name: &str) -> String {
    let mut hasher = Md5::new();
    hasher.update(format!("OfflinePlayer:{name}").as_bytes());
    let mut bytes = hasher.finalize().to_vec();
    bytes[6] = (bytes[6] & 0x0f) | 0x30;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

fn apply_tokens(input: &str, values: &HashMap<String, String>) -> String {
    if !input.contains("${") {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        match rest[start + 2..].find('}') {
            Some(end) => {
                let key = &rest[start + 2..start + 2 + end];
                match values.get(key) {
                    Some(value) => out.push_str(value),
                    None => {
                        out.push_str("${");
                        out.push_str(key);
                        out.push('}');
                    }
                }
                rest = &rest[start + 2 + end + 1..];
            }
            None => {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

fn collect_args(list: Option<&Value>, ctx: &OsContext, values: &HashMap<String, String>) -> Vec<String> {
    let mut out = Vec::new();
    let items = match list.and_then(Value::as_array) {
        Some(items) => items,
        None => return out,
    };
    for item in items {
        match item {
            Value::String(text) => out.push(apply_tokens(text, values)),
            Value::Object(map) => {
                if !allowed(map.get("rules"), ctx) {
                    continue;
                }
                match map.get("value") {
                    Some(Value::String(text)) => out.push(apply_tokens(text, values)),
                    Some(Value::Array(list)) => {
                        for value in list {
                            if let Some(text) = value.as_str() {
                                out.push(apply_tokens(text, values));
                            }
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    out
}

fn artifact_path(libraries_dir: &Path, lib: &Value) -> Option<PathBuf> {
    if let Some(path) = lib
        .get("downloads")
        .and_then(|downloads| downloads.get("artifact"))
        .and_then(|artifact| artifact.get("path"))
        .and_then(Value::as_str)
    {
        return Some(libraries_dir.join(path));
    }
    let name = lib.get("name").and_then(Value::as_str).unwrap_or("");
    let parts: Vec<&str> = name.split(':').collect();
    if parts.len() < 3 || lib.get("natives").is_some() {
        return None;
    }
    let group = parts[0].replace('.', "/");
    let file = match parts.get(3) {
        Some(classifier) => format!("{}-{}-{}.jar", parts[1], parts[2], classifier),
        None => format!("{}-{}.jar", parts[1], parts[2]),
    };
    Some(libraries_dir.join(group).join(parts[1]).join(parts[2]).join(file))
}

fn natives_jar(libraries_dir: &Path, lib: &Value, ctx: &OsContext) -> Option<PathBuf> {
    let classifiers = lib
        .get("downloads")
        .and_then(|downloads| downloads.get("classifiers"))
        .and_then(Value::as_object);
    let classifiers = classifiers?;
    let arch = if ctx.arch == "x86" { "32" } else { "64" };
    if let Some(natives) = lib.get("natives").and_then(Value::as_object) {
        if let Some(template) = natives.get(ctx.name).and_then(Value::as_str) {
            let key = template.replace("${arch}", arch);
            if let Some(path) = classifiers
                .get(&key)
                .and_then(|entry| entry.get("path"))
                .and_then(Value::as_str)
            {
                return Some(libraries_dir.join(path));
            }
        }
    }
    let prefix = format!("natives-{}", ctx.name);
    for (key, entry) in classifiers {
        if !key.starts_with(&prefix) {
            continue;
        }
        if let Some(path) = entry.get("path").and_then(Value::as_str) {
            return Some(libraries_dir.join(path));
        }
    }
    None
}

fn extract_zip(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let file = std::fs::File::open(zip_path)
        .map_err(|error| format!("打开 {} 失败：{error}", zip_path.display()))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|error| format!("读取 {} 失败：{error}", zip_path.display()))?;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|error| format!("解压 {index} 失败：{error}"))?;
        if entry.is_dir() {
            continue;
        }
        let Some(name) = entry.enclosed_name() else {
            continue;
        };
        let name_text = name.to_string_lossy().to_string();
        if name_text.starts_with("META-INF/") || name_text == "META-INF" {
            continue;
        }
        let target = dest.join(&name);
        if target.is_file() {
            continue;
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("创建 {} 失败：{error}", parent.display()))?;
        }
        let mut buffer = Vec::new();
        entry
            .read_to_end(&mut buffer)
            .map_err(|error| format!("读取 {name_text} 失败：{error}"))?;
        std::fs::write(&target, buffer)
            .map_err(|error| format!("写入 {} 失败：{error}", target.display()))?;
    }
    Ok(())
}

/// 把 natives 解压到隔离目录；已存在的文件不重复写。
pub fn prepare_natives(
    libraries: &[Value],
    libraries_dir: &Path,
    natives_dir: &Path,
    ctx: &OsContext,
) -> Result<(), String> {
    std::fs::create_dir_all(natives_dir)
        .map_err(|error| format!("创建 natives 目录失败：{error}"))?;
    for lib in libraries {
        if !allowed(lib.get("rules"), ctx) {
            continue;
        }
        if let Some(jar) = natives_jar(libraries_dir, lib, ctx) {
            if jar.is_file() {
                extract_zip(&jar, natives_dir)?;
            }
        }
    }
    Ok(())
}

fn collect_classpath(libraries: &[Value], libraries_dir: &Path, ctx: &OsContext) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for lib in libraries {
        if !allowed(lib.get("rules"), ctx) {
            continue;
        }
        if lib.get("natives").is_some() {
            continue;
        }
        if let Some(path) = artifact_path(libraries_dir, lib) {
            out.push(path);
        }
    }
    out
}

fn classpath_separator() -> char {
    if cfg!(windows) {
        ';'
    } else {
        ':'
    }
}

/// 组装完整启动命令（JVM 参数 + 主类 + 游戏参数）。
pub fn build_command(request: &LaunchRequest) -> Result<BuiltCommand, String> {
    let ctx = crate::rules::detect();
    let json = &request.version.json;
    if json.get("mainClass").and_then(Value::as_str).unwrap_or("").is_empty() {
        return Err(String::from("版本 JSON 缺少 mainClass，无法启动"));
    }

    let libraries = json
        .get("libraries")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    prepare_natives(&libraries, &request.libraries_dir, &request.natives_dir, &ctx)?;

    let mut classpath_entries = collect_classpath(&libraries, &request.libraries_dir, &ctx);
    if let Some(jar) = &request.version.client_jar {
        classpath_entries.push(jar.clone());
    }
    let classpath = classpath_entries
        .iter()
        .map(|path| path.to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join(&classpath_separator().to_string());

    let memory = request.memory_mb.clamp(512, 32768);
    let version_id = json
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or(&request.version.id)
        .to_string();
    let out = request;

    let values: HashMap<String, String> = HashMap::from([
        ("natives_directory".to_string(), out.natives_dir.to_string_lossy().to_string()),
        ("launcher_name".to_string(), "BMCL".to_string()),
        ("launcher_version".to_string(), out.launcher_version.clone()),
        ("classpath".to_string(), classpath.clone()),
        ("classpath_separator".to_string(), classpath_separator().to_string()),
        ("auth_player_name".to_string(), out.player_name.clone()),
        ("version_name".to_string(), version_id.clone()),
        ("game_directory".to_string(), out.game_dir.to_string_lossy().to_string()),
        ("assets_root".to_string(), out.assets_dir.to_string_lossy().to_string()),
        (
            "assets_index_name".to_string(),
            json.get("assetIndex")
                .and_then(|value| value.get("id"))
                .and_then(Value::as_str)
                .unwrap_or(&version_id)
                .to_string(),
        ),
        ("auth_uuid".to_string(), out.uuid.clone()),
        ("auth_access_token".to_string(), out.access_token.clone()),
        ("auth_session".to_string(), format!("token:{}", out.access_token)),
        ("user_type".to_string(), out.user_type.clone()),
        (
            "version_type".to_string(),
            json.get("type").and_then(Value::as_str).unwrap_or("release").to_string(),
        ),
        ("user_properties".to_string(), "{}".to_string()),
        ("clientid".to_string(), String::new()),
        ("auth_xuid".to_string(), String::new()),
        ("resolution_width".to_string(), String::new()),
        ("resolution_height".to_string(), String::new()),
    ]);

    let mut args: Vec<String> = vec![
        format!("-Xmx{memory}M"),
        format!("-Xms{}M", memory.min(512)),
        String::from("-Dminecraft.launcher.brand=BMCL"),
        format!("-Dminecraft.launcher.version={}", out.launcher_version),
    ];
    args.extend(out.extra_jvm_args.clone());

    let jvm_args = json.get("arguments").and_then(|value| value.get("jvm"));
    match jvm_args {
        Some(list) if list.as_array().map(|items| !items.is_empty()).unwrap_or(false) => {
            let mut built = collect_args(Some(list), &ctx, &values);
            let has_classpath = built
                .iter()
                .any(|arg| arg == "-cp" || arg == "-classpath" || arg == "--class-path");
            if !has_classpath {
                built.push(format!(
                    "-Djava.library.path={}",
                    out.natives_dir.to_string_lossy()
                ));
                built.push(String::from("-cp"));
                built.push(classpath.clone());
            }
            args.extend(built);
        }
        _ => {
            args.push(format!(
                "-Djava.library.path={}",
                out.natives_dir.to_string_lossy()
            ));
            args.push(String::from("-cp"));
            args.push(classpath.clone());
        }
    }

    args.push(
        json.get("mainClass")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    );

    let game_args = json.get("arguments").and_then(|value| value.get("game"));
    let game_args = match game_args {
        Some(list) if list.as_array().map(|items| !items.is_empty()).unwrap_or(false) => {
            collect_args(Some(list), &ctx, &values)
        }
        _ => match json.get("minecraftArguments").and_then(Value::as_str) {
            Some(legacy) => legacy
                .split_whitespace()
                .map(|token| apply_tokens(token, &values))
                .collect(),
            None => vec![
                String::from("--username"),
                out.player_name.clone(),
                String::from("--version"),
                version_id.clone(),
                String::from("--gameDir"),
                out.game_dir.to_string_lossy().to_string(),
                String::from("--assetsDir"),
                out.assets_dir.to_string_lossy().to_string(),
                String::from("--uuid"),
                out.uuid.clone(),
                String::from("--accessToken"),
                out.access_token.clone(),
                String::from("--userType"),
                out.user_type.clone(),
            ],
        },
    };
    args.extend(game_args);

    Ok(BuiltCommand {
        program: request.java_path.clone(),
        args,
    })
}
