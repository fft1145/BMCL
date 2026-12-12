use serde_json::Value;

/// 当前系统的规则上下文，对应版本 JSON 里 `rules[].os` 的匹配条件。
pub struct OsContext {
    pub name: &'static str,
    pub arch: &'static str,
    pub version: String,
}

pub fn detect() -> OsContext {
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x86_64",
        "x86" => "x86",
        "aarch64" => "arm64",
        other => other,
    };
    #[cfg(target_os = "windows")]
    let name = "windows";
    #[cfg(target_os = "macos")]
    let name = "osx";
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let name = "linux";
    OsContext {
        name,
        arch,
        version: String::new(),
    }
}

fn os_matches(os: &Value, ctx: &OsContext) -> bool {
    if let Some(name) = os.get("name").and_then(Value::as_str) {
        if name != ctx.name {
            return false;
        }
    }
    if let Some(arch) = os.get("arch").and_then(Value::as_str) {
        // Mojang 用 x86 表示 32 位；arm64 在老版本里写作 arm64。
        let ok = match arch {
            "x86" => ctx.arch == "x86",
            "x86_64" => ctx.arch == "x86_64",
            "arm64" => ctx.arch == "arm64",
            other => other == ctx.arch,
        };
        if !ok {
            return false;
        }
    }
    if let Some(version) = os.get("version").and_then(Value::as_str) {
        if !version.is_empty() && !ctx.version.is_empty() && !ctx.version.starts_with(version) {
            return false;
        }
    }
    true
}

/// 与官方启动器一致的规则判定：没有 rules 视为允许；
/// 有 rules 时按顺序覆盖，最后一条匹配的 action 决定结果，默认不允许。
pub fn allowed(rules: Option<&Value>, ctx: &OsContext) -> bool {
    let list = match rules.and_then(Value::as_array) {
        Some(list) if !list.is_empty() => list,
        _ => return true,
    };
    let mut result = false;
    for rule in list {
        let matched = match rule.get("os") {
            Some(os) => os_matches(os, ctx),
            None => true,
        };
        if !matched {
            continue;
        }
        result = rule.get("action").and_then(Value::as_str) == Some("allow");
    }
    result
}
