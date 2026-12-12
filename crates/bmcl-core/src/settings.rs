use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs;
use std::path::Path;

/// 启动器设置。
///
/// 与 2.7.4（Electron 版）写出的 settings.json 保持兼容：已知字段按类型读出，
/// 其余字段通过 `extra` 原样保留，写回时不会丢数据。
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub source: String,
    pub version_id: String,
    pub player_name: String,
    pub memory_mb: u32,
    pub java_path: String,
    pub game_dir: String,
    pub extra_game_dirs: Vec<String>,
    pub auto_update: bool,
    pub version_isolation: String,
    pub crash_watch: bool,
    pub check_downloads: bool,
    pub ui_theme: String,
    pub language: String,
    pub java_dirs: Vec<String>,
    pub java_list: Vec<Value>,
    /// 旧版启动器里的其余设置（主题、壁纸、AI、音乐……）原样保留。
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            source: "bmclapi".into(),
            version_id: String::new(),
            player_name: "fft1145".into(),
            memory_mb: 2048,
            java_path: String::new(),
            game_dir: String::new(),
            extra_game_dirs: Vec::new(),
            auto_update: true,
            version_isolation: "all".into(),
            crash_watch: true,
            check_downloads: true,
            ui_theme: "pcl".into(),
            language: "auto".into(),
            java_dirs: Vec::new(),
            java_list: Vec::new(),
            extra: Map::new(),
        }
    }
}

impl Settings {
    /// 把数值和枚举收敛到合法范围，行为与 `src/core/settings.js` 一致。
    pub fn normalize(mut self) -> Self {
        self.memory_mb = self.memory_mb.clamp(512, 32768);
        if self.source != "official" {
            self.source = "bmclapi".into();
        }
        if !matches!(self.version_isolation.as_str(), "off" | "version") {
            self.version_isolation = "all".into();
        }
        if self.ui_theme != "bmcl" {
            self.ui_theme = "pcl".into();
        }
        self.player_name = self.player_name.trim().chars().take(16).collect();
        self.extra_game_dirs = clean_dirs(self.extra_game_dirs);
        self.java_dirs = clean_dirs(self.java_dirs);
        self
    }
}

fn clean_dirs(dirs: Vec<String>) -> Vec<String> {
    dirs.into_iter()
        .map(|dir| dir.trim().to_string())
        .filter(|dir| !dir.is_empty())
        .collect()
}

/// 读取设置；文件不存在或解析失败时返回默认值（与旧版行为一致，不让启动失败）。
pub fn load(file: &Path) -> Settings {
    match fs::read_to_string(file) {
        Ok(text) => serde_json::from_str::<Settings>(&text)
            .map(Settings::normalize)
            .unwrap_or_else(|_| Settings::default().normalize()),
        Err(_) => Settings::default().normalize(),
    }
}

/// 写回设置，父目录不存在时自动创建。
pub fn save(file: &Path, settings: &Settings) -> std::io::Result<Settings> {
    let normalized = settings.clone().normalize();
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent)?;
    }
    let text = serde_json::to_string_pretty(&normalized)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    fs::write(file, text)?;
    Ok(normalized)
}
