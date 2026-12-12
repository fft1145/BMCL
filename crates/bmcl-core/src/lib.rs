//! BMCL 的核心逻辑。
//!
//! 这里只放「换个前端也能用」的能力：设置读写、版本管理、下载安装、
//! Java 探测、启动参数构造、账号、修复与工具函数。
//! 窗口、托盘、对话框等强绑定 Tauri 的东西放在 `ui/src-tauri`。

pub mod accounts;
pub mod admin;
pub mod ai;
pub mod crash;
pub mod festival;
pub mod http;
pub mod install;
pub mod installer;
pub mod java;
pub mod java_download;
pub mod launch;
pub mod manifest;
pub mod microsoft;
pub mod mods;
pub mod music;
pub mod notices;
pub mod online;
pub mod paths;
pub mod repair;
pub mod rules;
pub mod settings;
pub mod skin_store;
pub mod themes;
pub mod tools;
pub mod updater;
pub mod versions;

pub use settings::Settings;
