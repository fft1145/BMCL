use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct JavaInfo {
    pub path: String,
    pub version: String,
    pub major: u32,
    pub vendor: String,
    pub ok: bool,
    pub message: String,
}

fn blank(path: &str, message: &str) -> JavaInfo {
    JavaInfo {
        path: path.to_string(),
        version: String::new(),
        major: 0,
        vendor: String::new(),
        ok: false,
        message: message.to_string(),
    }
}

fn parse_first_version(text: &str) -> Option<(String, String)> {
    for line in text.lines() {
        let Some(position) = line.find("version") else {
            continue;
        };
        let rest = &line[position..];
        let start = rest.find('"')? + 1;
        let end = rest[start..].find('"')? + start;
        let version = rest[start..end].to_string();
        let vendor = if line.contains("GraalVM") {
            "GraalVM"
        } else if line.contains("OpenJDK") {
            "OpenJDK"
        } else if line.contains("Java(TM)") || line.contains("Java HotSpot") {
            "Oracle"
        } else if line.contains("Eclipse") {
            "Eclipse"
        } else {
            "Java"
        };
        return Some((version, vendor.to_string()));
    }
    None
}

/// 版本号前缀对应的大版本，`1.8.0_402` → 8，`17.0.8` → 17。
fn major_of(version: &str) -> u32 {
    let mut parts = version.split(['.', '_', '-']);
    let first = parts.next().unwrap_or("");
    if first == "1" {
        parts.next().and_then(|item| item.parse().ok()).unwrap_or(0)
    } else {
        first.parse().unwrap_or(0)
    }
}

/// 调用 `<java> -version` 探测一个 Java 可执行文件。
pub fn probe(path: &str) -> JavaInfo {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return blank(path, "未指定 Java 路径");
    }
    let output = Command::new(trimmed).arg("-version").output();
    match output {
        Ok(output) => {
            let text = format!(
                "{}\n{}",
                String::from_utf8_lossy(&output.stderr),
                String::from_utf8_lossy(&output.stdout)
            );
            match parse_first_version(&text) {
                Some((version, vendor)) => JavaInfo {
                    path: trimmed.to_string(),
                    major: major_of(&version),
                    version,
                    vendor,
                    ok: output.status.success() || text.contains("version"),
                    message: String::new(),
                },
                None => blank(trimmed, "无法识别 Java 版本输出"),
            }
        }
        Err(error) => blank(trimmed, &format!("无法执行：{error}")),
    }
}

fn java_binary(dir: &Path) -> Option<PathBuf> {
    let name = if cfg!(windows) { "java.exe" } else { "java" };
    let candidate = dir.join("bin").join(name);
    candidate.is_file().then_some(candidate)
}

fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth == 0 {
        return;
    }
    if let Some(binary) = java_binary(dir) {
        out.push(binary);
        return;
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        if !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
            continue;
        }
        walk(&entry.path(), depth - 1, out);
    }
}

fn candidate_roots(extra: &[String]) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(home) = std::env::var("JAVA_HOME") {
        if !home.trim().is_empty() {
            roots.push(PathBuf::from(home));
        }
    }
    for dir in extra {
        if !dir.trim().is_empty() {
            roots.push(PathBuf::from(dir.trim()));
        }
    }

    #[cfg(target_os = "windows")]
    {
        for base in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
            if let Ok(value) = std::env::var(base) {
                let base = PathBuf::from(value);
                roots.push(base.join("Java"));
                roots.push(base.join("Eclipse Adoptium"));
                roots.push(base.join("Zulu"));
                roots.push(base.join("Microsoft").join("jdk"));
                roots.push(base.join("Programs").join("Eclipse Adoptium"));
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        roots.push(PathBuf::from("/usr/lib/jvm"));
        roots.push(PathBuf::from("/Library/Java/JavaVirtualMachines"));
        if let Ok(home) = std::env::var("HOME") {
            roots.push(PathBuf::from(home).join(".jdks"));
        }
    }
    roots
}

/// 扫描常见安装位置，去重后返回可用的 Java。
pub fn scan(extra: &[String]) -> Vec<JavaInfo> {
    let mut binaries: Vec<PathBuf> = Vec::new();
    for root in candidate_roots(extra) {
        walk(&root, 4, &mut binaries);
    }
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for binary in binaries {
        let key = binary.to_string_lossy().to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let info = probe(&binary.to_string_lossy());
        if info.ok {
            out.push(info);
        }
    }
    out.sort_by(|a, b| b.major.cmp(&a.major).then(a.path.cmp(&b.path)));
    out
}
