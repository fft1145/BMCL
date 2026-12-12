use serde::Serialize;
use std::path::{Path, PathBuf};

/// 归一化游戏目录：允许玩家填 versions 目录或单个版本目录。
pub fn normalize_game_dir(dir: &str) -> PathBuf {
    let input = dir.trim();
    if input.is_empty() {
        return PathBuf::new();
    }
    let root = PathBuf::from(input);
    if !root.is_dir() {
        return root;
    }
    let name = root
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default();
    // 单个版本目录 → 回到 versions 容器
    if root.join(format!("{name}.json")).is_file() {
        let parent = root.parent().map(Path::to_path_buf).unwrap_or_default();
        let parent_is_versions = parent
            .file_name()
            .map(|value| value.to_string_lossy().to_lowercase() == "versions")
            .unwrap_or(false);
        return if parent_is_versions {
            parent.parent().map(Path::to_path_buf).unwrap_or(parent)
        } else {
            parent
        };
    }
    // versions 目录本身 → 回到游戏根目录
    if name.to_lowercase() == "versions" {
        return root.parent().map(Path::to_path_buf).unwrap_or(root);
    }
    root
}

/// 版本隔离后的实际游戏数据目录。
pub fn instance_dir(game_dir: &Path, version_id: &str, isolation: &str) -> PathBuf {
    if isolation == "all" && !version_id.is_empty() {
        return game_dir.join("versions").join(version_id);
    }
    game_dir.to_path_buf()
}

pub fn versions_dir(game_dir: &Path) -> PathBuf {
    game_dir.join("versions")
}

/// 目录里是否至少存在一个可识别的版本。
pub fn is_valid_game_dir(dir: &str) -> bool {
    let root = normalize_game_dir(dir);
    if root.as_os_str().is_empty() {
        return false;
    }
    let entries = match std::fs::read_dir(versions_dir(&root)) {
        Ok(entries) => entries,
        Err(_) => return false,
    };
    for entry in entries.flatten() {
        if !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
            continue;
        }
        let id = entry.file_name().to_string_lossy().to_string();
        let dir = entry.path();
        if dir.join(format!("{id}.json")).is_file() || dir.join(format!("{id}.jar")).is_file() {
            return true;
        }
    }
    false
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameDirCandidate {
    pub path: String,
    pub label: String,
    pub versions: usize,
}

fn push_candidate(out: &mut Vec<(PathBuf, String)>, dir: Option<PathBuf>, label: &'static str) {
    if let Some(dir) = dir {
        out.push((dir, label.to_string()));
    }
}

/// 候选安装目录，按优先级排列（与旧版 tools.candidateDirs 对齐）。
pub fn candidate_dirs(extra: &[String]) -> Vec<(PathBuf, String)> {
    let mut out: Vec<(PathBuf, String)> = Vec::new();
    for dir in extra {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            out.push((PathBuf::from(trimmed), String::from("自定义目录")));
        }
    }

    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()
        .map(PathBuf::from);

    #[cfg(target_os = "windows")]
    {
        let appdata = std::env::var("APPDATA").ok().map(PathBuf::from);
        push_candidate(
            &mut out,
            appdata.map(|dir| dir.join(".minecraft")),
            "官方启动器（%APPDATA%\\\\.minecraft）",
        );
        push_candidate(
            &mut out,
            home.clone().map(|dir| dir.join("AppData").join("Roaming").join(".minecraft")),
            "官方启动器（Roaming）",
        );
        push_candidate(
            &mut out,
            home.clone().map(|dir| dir.join(".minecraft")),
            "用户目录",
        );
        push_candidate(
            &mut out,
            Some(PathBuf::from("C:\\Program Files (x86)\\Minecraft Launcher\\.minecraft")),
            "官方启动器（Program Files）",
        );
    }

    #[cfg(target_os = "macos")]
    {
        push_candidate(
            &mut out,
            home.clone().map(|dir| dir.join("Library").join("Application Support").join("minecraft")),
            "官方启动器",
        );
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        push_candidate(
            &mut out,
            home.clone().map(|dir| dir.join(".minecraft")),
            "用户目录",
        );
        push_candidate(
            &mut out,
            home.clone().map(|dir| dir.join(".local").join("share").join("minecraft")),
            "XDG 数据目录",
        );
    }

    let mut seen = std::collections::HashSet::new();
    out.into_iter()
        .filter(|(path, _)| seen.insert(path.to_string_lossy().to_lowercase()))
        .collect()
}
