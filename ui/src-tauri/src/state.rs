use bmcl_core::{paths, settings, Settings};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{AppHandle, Manager};

pub struct AppState {
    pub settings: Mutex<Settings>,
    /// 正在运行的游戏进程号；进程退出后由等待线程清空。
    pub game_pid: Arc<Mutex<Option<u32>>>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            settings: Mutex::new(Settings::default()),
            game_pid: Arc::new(Mutex::new(None)),
        }
    }
}

/// 拿到锁；即使之前有线程 panic 也不让整个启动器卡住。
pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

/// 数据目录。优先沿用 Electron 版（Better MC Launcher）的目录，
/// 这样老玩家升级后设置、账号、皮肤都还在。
pub fn data_dir(app: &AppHandle) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            let legacy = PathBuf::from(appdata).join("Better MC Launcher");
            if legacy.is_dir() {
                return legacy;
            }
        }
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
}

pub fn settings_file(data: &PathBuf) -> PathBuf {
    data.join("settings.json")
}

pub fn read_settings(data: &PathBuf) -> Settings {
    settings::load(&settings_file(data))
}

pub fn write_settings(data: &PathBuf, value: &Settings) -> Result<Settings, String> {
    settings::save(&settings_file(data), value).map_err(|error| format!("保存设置失败：{error}"))
}

/// 当前实际生效的游戏目录：先看设置，再看自动探测，最后退回数据目录下的 game。
pub fn resolve_game_dir(app: &AppHandle, settings: &Settings) -> PathBuf {
    if !settings.game_dir.trim().is_empty() {
        let normalized = paths::normalize_game_dir(&settings.game_dir);
        if paths::is_valid_game_dir(&normalized.to_string_lossy()) {
            return normalized;
        }
    }
    for (path, _) in paths::candidate_dirs(&settings.extra_game_dirs) {
        if paths::is_valid_game_dir(&path.to_string_lossy()) {
            return path;
        }
    }
    if !settings.game_dir.trim().is_empty() {
        return paths::normalize_game_dir(&settings.game_dir);
    }
    data_dir(app).join("game")
}
