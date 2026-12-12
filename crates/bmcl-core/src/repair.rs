//! 一键修复：只修启动器自身的数据目录，绝不进入游戏存档与模组目录。

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

pub const OK: &str = "ok";
pub const FIXED: &str = "fixed";
pub const FAIL: &str = "fail";
pub const SKIP: &str = "skip";

pub struct Context {
    pub user_data: PathBuf,
    pub app_dir: PathBuf,
    pub settings_file: PathBuf,
    pub session_file: PathBuf,
    pub game_dir: Option<String>,
    pub app_files: Vec<String>,
}

fn item(id: &str, title: &str, status: &str, detail: &str) -> Value {
    json!({ "id": id, "title": title, "status": status, "detail": detail })
}

fn writable(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".bmcl-write-test");
    if fs::write(&probe, "ok").is_err() {
        return false;
    }
    let _ = fs::remove_file(probe);
    true
}

fn read_settings(ctx: &Context) -> crate::Settings {
    crate::settings::load(&ctx.settings_file)
}

/// 只检查，不修改任何文件。
pub fn scan(ctx: &Context) -> Value {
    let mut issues: Vec<Value> = Vec::new();

    if !ctx.app_files.is_empty() {
        let missing: Vec<String> = ctx
            .app_files
            .iter()
            .filter(|name| !ctx.app_dir.join(name).exists())
            .cloned()
            .collect();
        issues.push(if missing.is_empty() {
            item("app-files", "启动器程序文件完整", OK, "全部存在")
        } else {
            item(
                "app-files",
                "启动器程序文件完整",
                FAIL,
                &format!("缺少：{}（请重新下载便携版，游戏文件不受影响）", missing.join("、")),
            )
        });
    }

    let user_ok = writable(&ctx.user_data);
    issues.push(if user_ok {
        item("user-data", "数据目录可写", OK, &ctx.user_data.to_string_lossy())
    } else {
        item(
            "user-data",
            "数据目录可写",
            FAIL,
            &format!("无法写入：{}，请检查权限或更换安装位置", ctx.user_data.display()),
        )
    });

    let settings_exist = ctx.settings_file.exists();
    let raw = fs::read_to_string(&ctx.settings_file);
    let mut broken = false;
    if settings_exist {
        match raw {
            Ok(text) => match serde_json::from_str::<Value>(&text) {
                Ok(_) => {
                    let loaded = crate::settings::load(&ctx.settings_file);
                    let original: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                    let original_memory = original
                        .get("memoryMB")
                        .and_then(Value::as_u64)
                        .unwrap_or(loaded.memory_mb as u64);
                    let changed = original_memory != loaded.memory_mb as u64;
                    issues.push(if changed {
                        item(
                            "settings-json",
                            "配置文件可解析",
                            SKIP,
                            "配置值越界（内存或下载源），修复时会归一为合法值",
                        )
                    } else {
                        item("settings-json", "配置文件可解析", OK, "正常")
                    });
                }
                Err(error) => {
                    broken = true;
                    issues.push(item(
                        "settings-json",
                        "配置文件可解析",
                        SKIP,
                        &format!("settings.json 已损坏（{error}），修复时会用默认配置重建"),
                    ));
                }
            },
            Err(_) => {
                broken = true;
                issues.push(item(
                    "settings-json",
                    "配置文件可解析",
                    SKIP,
                    "settings.json 无法读取，修复时会用默认配置重建",
                ));
            }
        }
    } else {
        broken = true;
        issues.push(item(
            "settings-json",
            "配置文件可解析",
            SKIP,
            "settings.json 不存在，修复时会生成默认配置",
        ));
    }
    let effective = read_settings(ctx);
    let game_dir = ctx
        .game_dir
        .clone()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| effective.game_dir.clone());
    let game_path = PathBuf::from(&game_dir);
    issues.push(if game_dir.trim().is_empty() {
        item("game-dir", "游戏目录可用", SKIP, "未配置游戏目录，修复时会指向默认目录")
    } else if !game_path.is_dir() {
        item("game-dir", "游戏目录可用", SKIP, "目录不存在，修复时会创建")
    } else if !writable(&game_path) {
        item(
            "game-dir",
            "游戏目录可用",
            FAIL,
            &format!("目录不可写：{game_dir}"),
        )
    } else {
        item("game-dir", "游戏目录可用", OK, &game_dir)
    });

    if effective.java_path.trim().is_empty() {
        issues.push(item("java-path", "Java 路径有效", OK, "留空，使用自动探测"));
    } else if !Path::new(&effective.java_path).exists() {
        issues.push(item(
            "java-path",
            "Java 路径有效",
            SKIP,
            "配置的 Java 已不存在，修复时会清空并改为自动探测",
        ));
    } else {
        issues.push(item("java-path", "Java 路径有效", OK, &effective.java_path));
    }

    if effective.version_id.trim().is_empty() {
        issues.push(item("selected-version", "上次选择的版本存在", OK, "未设置"));
    } else if game_dir.trim().is_empty() {
        issues.push(item(
            "selected-version",
            "上次选择的版本存在",
            SKIP,
            "游戏目录未配置，修复时会清空版本选择",
        ));
    } else {
        let version_dir = game_path.join("versions").join(&effective.version_id);
        issues.push(if version_dir.exists() {
            item("selected-version", "上次选择的版本存在", OK, &effective.version_id)
        } else {
            item(
                "selected-version",
                "上次选择的版本存在",
                SKIP,
                &format!("版本 {} 已不存在，修复时会清空选择", effective.version_id),
            )
        });
    }

    if ctx.session_file.exists() {
        let prev = crate::crash::detect_previous_crash(&ctx.session_file);
        let crashed = prev.get("crashed").and_then(Value::as_bool).unwrap_or(false);
        issues.push(if crashed {
            item("session", "上次会话状态正常", SKIP, "上次异常退出，修复时会标记为已结束")
        } else {
            item("session", "上次会话状态正常", OK, "正常")
        });
    } else {
        issues.push(item("session", "上次会话状态正常", OK, "无会话记录"));
    }

    let tmp_dir = ctx.user_data.join("update-tmp");
    issues.push(if tmp_dir.exists() {
        item("update-tmp", "无更新残留", SKIP, "存在 update-tmp 目录，修复时会清理")
    } else {
        item("update-tmp", "无更新残留", OK, "正常")
    });

    let probe_file = ctx.user_data.join(".write-test");
    issues.push(if probe_file.exists() {
        item("probe", "无探针残留", SKIP, "存在 .write-test 文件，修复时会删除")
    } else {
        item("probe", "无探针残留", OK, "正常")
    });

    let log_file = ctx.user_data.join("latest.log");
    let log_size = fs::metadata(&log_file).map(|meta| meta.len()).unwrap_or(0);
    issues.push(if log_size > 8 * 1024 * 1024 {
        item("log-size", "日志体积正常", SKIP, "日志超过 8 MB，修复时会归档")
    } else {
        item("log-size", "日志体积正常", OK, "正常")
    });

    let all_ok = issues
        .iter()
        .all(|issue| issue.get("status").and_then(Value::as_str) == Some(OK));
    let need_fix = issues
        .iter()
        .any(|issue| issue.get("status").and_then(Value::as_str) == Some(SKIP));
    let settings_value = serde_json::to_value(&effective).unwrap_or(Value::Null);
    let _ = broken;
    json!({
        "ok": all_ok,
        "needFix": need_fix,
        "issues": issues,
        "settings": settings_value
    })
}

/// 执行修复：只处理 scan 中标记为 SKIP 的项。
pub fn repair(ctx: &Context) -> Value {
    let before = scan(ctx);
    let issues_before = before
        .get("issues")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let find = |id: &str| {
        issues_before
            .iter()
            .find(|issue| issue.get("id").and_then(Value::as_str) == Some(id))
            .cloned()
    };
    let status_of = |issue: &Value| {
        issue
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };

    let mut settings = read_settings(ctx);
    let mut changed = false;
    let mut results: Vec<Value> = Vec::new();

    if let Some(issue) = find("app-files") {
        let status = if status_of(&issue) == OK { OK } else { FAIL };
        results.push(item(
            "app-files",
            "启动器程序文件完整",
            status,
            issue.get("detail").and_then(Value::as_str).unwrap_or(""),
        ));
    }

    if let Some(issue) = find("user-data") {
        if status_of(&issue) == OK {
            results.push(issue);
        } else {
            let ok = writable(&ctx.user_data);
            results.push(item(
                "user-data",
                "数据目录可写",
                if ok { FIXED } else { FAIL },
                if ok { "已创建并可写" } else { "无法写入，请检查权限" },
            ));
        }
    }

    if let Some(issue) = find("settings-json") {
        if status_of(&issue) == OK {
            results.push(issue);
        } else {
            settings = settings.clone().normalize();
            changed = true;
            results.push(item(
                "settings-json",
                "配置文件可解析",
                FIXED,
                "已用默认配置重建 / 归一非法值",
            ));
        }
    }

    if let Some(issue) = find("game-dir") {
        if status_of(&issue) == OK {
            results.push(issue);
        } else if ctx.game_dir.as_deref().unwrap_or("").trim().is_empty() {
            let fallback = ctx.user_data.join("game");
            settings.game_dir = fallback.to_string_lossy().to_string();
            changed = true;
            let ok = writable(&fallback);
            results.push(item(
                "game-dir",
                "游戏目录可用",
                if ok { FIXED } else { FAIL },
                &format!(
                    "{}：{}",
                    if ok { "已改为默认目录" } else { "默认目录也无法创建" },
                    fallback.display()
                ),
            ));
        } else {
            let target = ctx.game_dir.clone().unwrap_or_default();
            let ok = writable(Path::new(&target));
            results.push(item(
                "game-dir",
                "游戏目录可用",
                if ok { FIXED } else { FAIL },
                &format!("{}：{target}", if ok { "已创建游戏目录" } else { "目录不可写" }),
            ));
        }
    }

    if let Some(issue) = find("java-path") {
        if status_of(&issue) == OK {
            results.push(issue);
        } else {
            settings.java_path = String::new();
            changed = true;
            results.push(item(
                "java-path",
                "Java 路径有效",
                FIXED,
                "已清空配置，改为自动探测",
            ));
        }
    }

    if let Some(issue) = find("selected-version") {
        if status_of(&issue) == OK {
            results.push(issue);
        } else {
            settings.version_id = String::new();
            changed = true;
            results.push(item(
                "selected-version",
                "上次选择的版本存在",
                FIXED,
                "已清空失效的版本选择",
            ));
        }
    }

    if let Some(issue) = find("session") {
        if status_of(&issue) == OK {
            results.push(issue);
        } else {
            crate::crash::mark_session_end(&ctx.session_file);
            results.push(item(
                "session",
                "上次会话状态正常",
                FIXED,
                "已标记为正常结束",
            ));
        }
    }

    if let Some(issue) = find("update-tmp") {
        if status_of(&issue) == OK {
            results.push(issue);
        } else {
            let target = ctx.user_data.join("update-tmp");
            let status = if fs::remove_dir_all(&target).is_ok() { FIXED } else { FAIL };
            results.push(item("update-tmp", "无更新残留", status, "已清理 update-tmp"));
        }
    }

    if let Some(issue) = find("probe") {
        if status_of(&issue) == OK {
            results.push(issue);
        } else {
            let target = ctx.user_data.join(".write-test");
            let status = if fs::remove_file(&target).is_ok() { FIXED } else { FAIL };
            results.push(item("probe", "无探针残留", status, "已删除 .write-test"));
        }
    }

    if let Some(issue) = find("log-size") {
        if status_of(&issue) == OK {
            results.push(issue);
        } else {
            let log = ctx.user_data.join("latest.log");
            let old = ctx.user_data.join("latest.old.log");
            let _ = fs::remove_file(&old);
            let status = match fs::rename(&log, &old) {
                Ok(_) => {
                    let _ = fs::write(&log, "");
                    FIXED
                }
                Err(_) => FAIL,
            };
            results.push(item(
                "log-size",
                "日志体积正常",
                status,
                "已归档为 latest.old.log",
            ));
        }
    }

    if changed {
        if let Err(error) = crate::settings::save(&ctx.settings_file, &settings) {
            results.push(item(
                "settings-write",
                "配置写回",
                FAIL,
                &format!("写入失败：{error}"),
            ));
        }
    }

    let fixed = results
        .iter()
        .filter(|item| item.get("status").and_then(Value::as_str) == Some(FIXED))
        .count();
    let failed = results
        .iter()
        .filter(|item| item.get("status").and_then(Value::as_str) == Some(FAIL))
        .count();
    let ok = results.iter().all(|item| {
        matches!(
            item.get("status").and_then(Value::as_str),
            Some(OK) | Some(FIXED)
        )
    });
    json!({
        "ok": ok,
        "changedSettings": changed,
        "fixed": fixed,
        "failed": failed,
        "issues": results,
        "settings": serde_json::to_value(&settings).unwrap_or(Value::Null)
    })
}
