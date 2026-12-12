use crate::state::{self, AppState};
use bmcl_core::launch::{self, LaunchRequest};
use bmcl_core::{java, paths, versions, Settings};
use serde::Serialize;
use serde_json::Value;
use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Stdio};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_opener::OpenerExt;

/// Windows 下不要弹出控制台窗口。
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchResult {
    pub pid: u32,
    pub version_id: String,
    pub command: String,
}

/// 选 Java：优先玩家指定，其次缓存里版本满足的，最后现场扫描。
fn pick_java(settings: &Settings, required: u32) -> String {
    if !settings.java_path.trim().is_empty() {
        return settings.java_path.trim().to_string();
    }
    let cached = settings
        .java_list
        .iter()
        .filter_map(|value| serde_json::from_value::<java::JavaInfo>(value.clone()).ok())
        .filter(|info| info.ok && info.major >= required)
        .min_by_key(|info| info.major);
    if let Some(info) = cached {
        return info.path;
    }
    let scanned = java::scan(&settings.java_dirs);
    if let Some(info) = scanned.into_iter().find(|info| info.major >= required) {
        return info.path;
    }
    String::from(if cfg!(windows) { "javaw" } else { "java" })
}

fn spawn_logger<R: Read + Send + 'static>(app: AppHandle, stream: R) {
    std::thread::spawn(move || {
        let reader = BufReader::new(stream);
        for line in reader.lines() {
            match line {
                Ok(line) => {
                    let _ = app.emit("game:log", line);
                }
                Err(_) => break,
            }
        }
    });
}

fn spawn_waiter(
    app: AppHandle,
    mut child: Child,
    pid_slot: std::sync::Arc<std::sync::Mutex<Option<u32>>>,
    session_file: std::path::PathBuf,
) {
    std::thread::spawn(move || {
        let status = child.wait();
        *pid_slot.lock().unwrap_or_else(|error| error.into_inner()) = None;
        bmcl_core::crash::mark_session_end(&session_file);
        let message = match status {
            Ok(status) => format!("游戏进程已退出（{status}）"),
            Err(error) => format!("等待游戏进程失败：{error}"),
        };
        let _ = app.emit("game:log", message);
        let _ = app.emit("game:state", "stopped");
    });
}

#[tauri::command]
pub fn game_launch(
    app: AppHandle,
    state: State<'_, AppState>,
    version_id: String,
) -> Result<LaunchResult, String> {
    if state::lock(&state.game_pid).is_some() {
        return Err(String::from("已经有一个游戏在运行，请先停止它"));
    }
    let settings = state::lock(&state.settings).clone();
    let game_dir = state::resolve_game_dir(&app, &settings);
    let versions_dir = paths::versions_dir(&game_dir);
    let resolved = versions::resolve(&versions_dir, &version_id)?;

    let java_major = resolved
        .json
        .get("javaVersion")
        .and_then(|value| value.get("majorVersion"))
        .and_then(serde_json::Value::as_u64)
        .unwrap_or(8) as u32;
    let java_path = pick_java(&settings, java_major);

    let instance = paths::instance_dir(&game_dir, &version_id, &settings.version_isolation);
    std::fs::create_dir_all(&instance)
        .map_err(|error| format!("创建实例目录失败：{error}"))?;
    let natives = game_dir.join("natives").join(&version_id);

    let player = if settings.player_name.trim().is_empty() {
        String::from("Player")
    } else {
        settings.player_name.trim().to_string()
    };
    // 有正版账号就用它的 UUID 与令牌，否则按离线账号生成
    let mut uuid = launch::offline_uuid(&player);
    let mut player_name = player.clone();
    let mut access_token = String::from("0");
    let mut user_type = String::from("legacy");
    if let Some(account) = bmcl_core::accounts::active(&state::data_dir(&app)) {
        let account_type = account
            .get("type")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("offline");
        let account_name = account
            .get("name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string();
        if !account_name.is_empty() {
            player_name = account_name;
        }
        if account_type == "microsoft" {
            if let Some(token) = account.get("accessToken").and_then(serde_json::Value::as_str) {
                if !token.is_empty() {
                    access_token = token.to_string();
                    user_type = String::from("msa");
                }
            }
            if let Some(id) = account.get("uuid").and_then(serde_json::Value::as_str) {
                if !id.is_empty() {
                    uuid = id.to_string();
                }
            }
        } else if let Some(id) = account.get("uuid").and_then(serde_json::Value::as_str) {
            if !id.is_empty() {
                uuid = id.to_string();
            }
        }
    }
    let request = LaunchRequest {
        version: resolved,
        game_dir: instance.clone(),
        assets_dir: game_dir.join("assets"),
        libraries_dir: game_dir.join("libraries"),
        natives_dir: natives,
        java_path,
        uuid,
        player_name,
        access_token,
        user_type,
        memory_mb: settings.memory_mb,
        extra_jvm_args: Vec::new(),
        launcher_version: env!("CARGO_PKG_VERSION").to_string(),
    };
    let built = launch::build_command(&request)?;

    let _ = app.emit("game:log", format!("$ {}", built.display()));

    let mut command = std::process::Command::new(&built.program);
    command
        .args(&built.args)
        .current_dir(&instance)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command.spawn().map_err(|error| {
        let _ = app.emit("game:state", "stopped");
        format!("启动 Java 失败（{}）：{error}", built.program)
    })?;
    let pid = child.id();
    *state::lock(&state.game_pid) = Some(pid);
    let session_file = state::data_dir(&app).join("session.json");
    bmcl_core::crash::mark_session_start(&session_file, &version_id);
    let _ = app.emit("game:state", "running");

    if let Some(stdout) = child.stdout.take() {
        spawn_logger(app.clone(), stdout);
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_logger(app.clone(), stderr);
    }
    spawn_waiter(app, child, state.game_pid.clone(), session_file);

    Ok(LaunchResult {
        pid,
        version_id,
        command: built.display(),
    })
}

#[tauri::command]
pub fn game_stop(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let pid = *state::lock(&state.game_pid);
    let Some(pid) = pid else {
        return Err(String::from("当前没有正在运行的游戏"));
    };

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|error| format!("结束进程失败：{error}"))?;
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status()
            .map_err(|error| format!("结束进程失败：{error}"))?;
    }

    let _ = app.emit("game:state", "stopping");
    let _ = app.emit("game:log", String::from("已请求停止游戏"));
    Ok(())
}

/// 打开当前实例目录（开启版本隔离时就是版本自己的文件夹）。
#[tauri::command]
pub fn game_open_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    version_id: Option<String>,
) -> Result<String, String> {
    let settings = state::lock(&state.settings).clone();
    let game_dir = state::resolve_game_dir(&app, &settings);
    let id = version_id
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| settings.version_id.clone());
    let target = if id.trim().is_empty() {
        game_dir.clone()
    } else {
        paths::instance_dir(&game_dir, &id, &settings.version_isolation)
    };
    std::fs::create_dir_all(&target).map_err(|error| format!("创建目录失败：{error}"))?;
    let text = target.to_string_lossy().to_string();
    app.opener()
        .open_path(text.clone(), None::<&str>)
        .map_err(|error| format!("打开目录失败：{error}"))?;
    Ok(text)
}

/// 崩溃诊断：读取 crash-reports 与 latest.log 给出可读结论。
#[tauri::command]
pub async fn crash_diagnose(
    app: AppHandle,
    state: State<'_, AppState>,
    exit_code: Option<i32>,
) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let game_dir = state::resolve_game_dir(&app, &settings);
    Ok(bmcl_core::crash::diagnose_game_dir(&game_dir, exit_code))
}
