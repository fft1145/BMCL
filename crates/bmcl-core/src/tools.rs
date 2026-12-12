//! 工具函数：清理垃圾、启动计数、快捷方式、存档列表、通用下载。

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

fn is_dir(path: &Path) -> bool {
    path.is_dir()
}

fn walk_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => walk_files(&path, out),
            Ok(kind) if kind.is_file() => out.push(path),
            _ => {}
        }
    }
}

/// 清理游戏垃圾：logs、crash-reports、temp 与残留的 .part 文件。
pub fn clean_junk(game_dir: &Path) -> Value {
    let mut freed = 0u64;
    let mut removed = 0usize;
    let mut errors = 0usize;
    for name in ["logs", "crash-reports", "temp"] {
        let dir = game_dir.join(name);
        if !is_dir(&dir) {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            errors += 1;
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            if let Ok(meta) = entry.metadata() {
                freed += meta.len();
            }
            match fs::remove_file(&path) {
                Ok(_) => removed += 1,
                Err(_) => errors += 1,
            }
        }
    }
    let mut files = Vec::new();
    if is_dir(game_dir) {
        walk_files(game_dir, &mut files);
    }
    for path in files {
        if path.extension().and_then(|value| value.to_str()) != Some("part") {
            continue;
        }
        let size = fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
        match fs::remove_file(&path) {
            Ok(_) => {
                freed += size;
                removed += 1;
            }
            Err(_) => errors += 1,
        }
    }
    json!({ "freed": freed, "removed": removed, "errors": errors })
}

fn launch_count_file(data_dir: &Path) -> PathBuf {
    data_dir.join("launch-count.json")
}

pub fn get_launch_count(data_dir: &Path) -> u64 {
    let text = fs::read_to_string(launch_count_file(data_dir)).unwrap_or_default();
    serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|data| data.get("count").and_then(Value::as_u64))
        .unwrap_or(0)
}

pub fn increment_launch_count(data_dir: &Path) -> u64 {
    let count = get_launch_count(data_dir) + 1;
    let _ = fs::create_dir_all(data_dir);
    let _ = fs::write(
        launch_count_file(data_dir),
        serde_json::to_string_pretty(&json!({ "count": count })).unwrap_or_default(),
    );
    count
}

fn desktop_dir() -> Option<PathBuf> {
    let home = if cfg!(windows) {
        std::env::var("USERPROFILE").ok()
    } else {
        std::env::var("HOME").ok()
    }
    .map(PathBuf::from)?;
    let desktop = home.join("Desktop");
    if desktop.is_dir() {
        return Some(desktop);
    }
    let chinese = home.join("桌面");
    if chinese.is_dir() {
        return Some(chinese);
    }
    Some(desktop)
}

/// 创建桌面快捷方式。
pub fn create_shortcut(app_dir: &str) -> Result<Value, String> {
    let desktop = desktop_dir().ok_or_else(|| String::from("找不到桌面目录"))?;
    if !desktop.is_dir() {
        return Err(String::from("找不到桌面目录"));
    }
    let exe = std::env::current_exe().map_err(|error| format!("读取程序路径失败：{error}"))?;
    #[cfg(target_os = "windows")]
    {
        use std::process::Command;
        let lnk = desktop.join("BMCL.lnk");
        let work_dir = exe.parent().map(|path| path.to_path_buf()).unwrap_or_default();
        let script = format!(
            "$s=(New-Object -ComObject WScript.Shell).CreateShortcut('{}');$s.TargetPath='{}';$s.WorkingDirectory='{}';$s.Description='BMCL 启动器';$s.Save()",
            lnk.to_string_lossy().replace('\'', "''"),
            exe.to_string_lossy().replace('\'', "''"),
            work_dir.to_string_lossy().replace('\'', "''")
        );
        let output = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output()
            .map_err(|error| format!("创建快捷方式失败：{error}"))?;
        if !output.status.success() {
            return Err(String::from("创建快捷方式失败，请检查系统权限"));
        }
        return Ok(json!({ "path": lnk.to_string_lossy() }));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let file = desktop.join("BMCL.desktop");
        let icon = PathBuf::from(app_dir).join("icons").join("icon.png");
        let content = format!(
            "[Desktop Entry]\nType=Application\nName=BMCL\nExec=\"{}\"\nIcon={}\nTerminal=false\nCategories=Game;\n",
            exe.to_string_lossy(),
            icon.to_string_lossy()
        );
        fs::write(&file, content).map_err(|error| format!("创建快捷方式失败：{error}"))?;
        Ok(json!({ "path": file.to_string_lossy() }))
    }
}

/// 通用文件下载（将进度通过回调交给调用方）。
pub fn download_file(
    url: &str,
    dest_dir: &Path,
    file_name: &str,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<Value, String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(String::from("下载地址无效，必须以 http(s):// 开头"));
    }
    let name = if file_name.trim().is_empty() {
        url.split('/')
            .next_back()
            .filter(|item| !item.is_empty())
            .unwrap_or("download.bin")
            .split('?')
            .next()
            .unwrap_or("download.bin")
            .to_string()
    } else {
        file_name.trim().to_string()
    };
    let dest = dest_dir.join(&name);
    let bytes = crate::http::download(url, &dest, &[], progress)?;
    Ok(json!({ "path": dest.to_string_lossy(), "bytes": bytes }))
}

pub fn download_skin(player_name: &str, dest: &Path) -> Result<Value, String> {
    let url = format!(
        "https://mc-heads.net/skin/{}",
        urlencoding::encode(player_name.trim())
    );
    let bytes = crate::http::download(&url, dest, &[], &mut |_, _| {})?;
    Ok(json!({ "path": dest.to_string_lossy(), "bytes": bytes }))
}

/// 列出存档目录。
pub fn list_saves(game_dir: &Path) -> Vec<Value> {
    let dir = game_dir.join("saves");
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        if !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        let last_played = fs::metadata(path.join("level.dat"))
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0);
        out.push(json!({
            "name": entry.file_name().to_string_lossy(),
            "lastPlayed": last_played,
            "dir": path.to_string_lossy()
        }));
    }
    out.sort_by(|a, b| {
        b.get("lastPlayed")
            .and_then(Value::as_u64)
            .unwrap_or(0)
            .cmp(&a.get("lastPlayed").and_then(Value::as_u64).unwrap_or(0))
    });
    out
}

/// 删除一个版本目录。
pub fn delete_version(versions_dir: &Path, version_id: &str) -> Result<Value, String> {
    let id = version_id.trim();
    if id.is_empty()
        || id.contains("..")
        || id.chars().any(|ch| "\\/:*?\"<>|".contains(ch))
    {
        return Err(String::from("版本名不合法"));
    }
    let dir = versions_dir.join(id);
    if !dir.is_dir() {
        return Err(format!("版本不存在：{id}"));
    }
    fs::remove_dir_all(&dir).map_err(|error| format!("删除失败：{error}"))?;
    Ok(json!({ "ok": true, "id": id }))
}

pub fn project_dir_name(kind: &str) -> &'static str {
    match kind {
        "resourcepack" => "resourcepacks",
        "shader" => "shaderpacks",
        "datapack" => "datapacks",
        "world" => "saves",
        "modpack" => "modpacks",
        _ => "mods",
    }
}

/// 列出已安装的模组 / 资源包 / 光影 / 数据包。
pub fn list_installed_mods(game_dir: &Path, kind: &str) -> Vec<Value> {
    let dir = game_dir.join(project_dir_name(kind));
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let lower = name.to_lowercase();
        if !(lower.ends_with(".jar") || lower.ends_with(".zip")) {
            continue;
        }
        let meta = entry.metadata().ok();
        let size = meta.as_ref().map(|item| item.len()).unwrap_or(0);
        let modified = meta
            .and_then(|item| item.modified().ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0);
        out.push(json!({ "name": name, "size": size, "modifiedAt": modified }));
    }
    out.sort_by(|a, b| {
        b.get("modifiedAt")
            .and_then(Value::as_u64)
            .unwrap_or(0)
            .cmp(&a.get("modifiedAt").and_then(Value::as_u64).unwrap_or(0))
    });
    out
}
