use crate::state::{self, AppState};
use bmcl_core::java::{self, JavaInfo};
use bmcl_core::{install, java_download, paths, versions};
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

fn as_value(info: &JavaInfo) -> Value {
    serde_json::to_value(info).unwrap_or(Value::Null)
}

fn cached(settings: &bmcl_core::Settings) -> Vec<JavaInfo> {
    settings
        .java_list
        .iter()
        .filter_map(|value| serde_json::from_value::<JavaInfo>(value.clone()).ok())
        .filter(|info| info.ok)
        .collect()
}

/// 合并多次扫描结果，按路径去重。
fn merge(existing: &[JavaInfo], incoming: &[JavaInfo]) -> Vec<JavaInfo> {
    let mut out: Vec<JavaInfo> = Vec::new();
    for item in existing.iter().chain(incoming.iter()) {
        let key = item.path.to_lowercase();
        if let Some(index) = out.iter().position(|value| value.path.to_lowercase() == key) {
            out[index] = item.clone();
        } else if !key.is_empty() {
            out.push(item.clone());
        }
    }
    out.sort_by(|a, b| b.major.cmp(&a.major).then(a.path.cmp(&b.path)));
    out
}

fn persist(app: &AppHandle, state: &State<'_, AppState>, list: &[JavaInfo], extra_dirs: &[String], java_path: Option<&str>) -> Result<(), String> {
    let mut settings = state::lock(&state.settings).clone();
    settings.java_list = list.iter().map(as_value).collect();
    for dir in extra_dirs {
        if !settings.java_dirs.iter().any(|item| item == dir) {
            settings.java_dirs.push(dir.clone());
        }
    }
    if let Some(path) = java_path {
        settings.java_path = path.to_string();
    }
    let saved = state::write_settings(&state::data_dir(app), &settings)?;
    *state::lock(&state.settings) = saved;
    Ok(())
}

#[tauri::command]
pub fn java_probe(path: String) -> Result<JavaInfo, String> {
    if path.trim().is_empty() {
        return Err(String::from("Java 路径不能为空"));
    }
    Ok(java::probe(&path))
}

#[tauri::command]
pub fn java_list(state: State<'_, AppState>) -> Result<Vec<JavaInfo>, String> {
    let settings = state::lock(&state.settings).clone();
    Ok(cached(&settings))
}

#[tauri::command]
pub async fn java_scan(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<JavaInfo>, String> {
    let settings = state::lock(&state.settings).clone();
    let found = java::scan(&settings.java_dirs);
    let merged = merge(&cached(&settings), &found);
    persist(&app, &state, &merged, &[], None)?;
    Ok(merged)
}

#[tauri::command]
pub async fn java_pick_dirs(app: AppHandle) -> Result<Value, String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title("选择存放 Java 的目录（会自动找出目录下所有 Java）")
        .pick_folders(move |folders| {
            let _ = sender.send(folders);
        });
    let picked = receiver
        .recv()
        .map_err(|error| format!("等待目录选择失败：{error}"))?;
    let added: Vec<String> = picked
        .unwrap_or_default()
        .into_iter()
        .filter_map(|file| file.into_path().ok())
        .map(|path| path.to_string_lossy().to_string())
        .collect();
    Ok(json!({ "canceled": added.is_empty(), "added": added }))
}

#[tauri::command]
pub async fn java_scan_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    dir: String,
) -> Result<Value, String> {
    let target = dir.trim();
    if target.is_empty() {
        return Err(String::from("目录不能为空"));
    }
    let settings = state::lock(&state.settings).clone();
    let found = java::scan(&[target.to_string()]);
    let merged = merge(&cached(&settings), &found);
    persist(&app, &state, &merged, &[target.to_string()], None)?;
    Ok(json!({ "found": found.len(), "list": merged }))
}

#[tauri::command]
pub async fn java_rescan(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<JavaInfo>, String> {
    let settings = state::lock(&state.settings).clone();
    let mut merged: Vec<JavaInfo> = Vec::new();
    for dir in &settings.java_dirs {
        let found = java::scan(&[dir.clone()]);
        merged = merge(&merged, &found);
    }
    persist(&app, &state, &merged, &[], None)?;
    Ok(merged)
}

#[tauri::command]
pub fn java_remove_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    dir: String,
) -> Result<Value, String> {
    let target = dir.trim().to_lowercase();
    let mut settings = state::lock(&state.settings).clone();
    settings.java_dirs.retain(|item| item.to_lowercase() != target);
    let list: Vec<JavaInfo> = settings
        .java_list
        .iter()
        .filter_map(|value| serde_json::from_value::<JavaInfo>(value.clone()).ok())
        .filter(|info| !info.path.to_lowercase().starts_with(&target))
        .collect();
    settings.java_list = list.iter().map(as_value).collect();
    let saved = state::write_settings(&state::data_dir(&app), &settings)?;
    *state::lock(&state.settings) = saved.clone();
    Ok(json!({ "javaDirs": saved.java_dirs, "javaList": list }))
}

#[tauri::command]
pub fn java_set_default(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<Value, String> {
    let mut settings = state::lock(&state.settings).clone();
    settings.java_path = path.trim().to_string();
    let saved = state::write_settings(&state::data_dir(&app), &settings)?;
    *state::lock(&state.settings) = saved.clone();
    Ok(serde_json::to_value(&saved).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn java_runtimes(state: State<'_, AppState>) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    let list = java_download::list_runtimes(&settings.source)?;
    Ok(serde_json::to_value(list).unwrap_or(Value::Null))
}

#[tauri::command]
pub fn java_default_dir(app: AppHandle) -> Result<String, String> {
    Ok(state::data_dir(&app)
        .join("java")
        .to_string_lossy()
        .to_string())
}

fn needs_plan(app: &AppHandle, settings: &bmcl_core::Settings) -> Value {
    let game_dir = state::resolve_game_dir(app, settings);
    let versions_dir = paths::versions_dir(&game_dir);
    let mut groups: std::collections::BTreeMap<u32, Vec<String>> = std::collections::BTreeMap::new();
    let entries = std::fs::read_dir(&versions_dir).map(|items| {
        items
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .collect::<Vec<_>>()
    });
    let ids = entries.unwrap_or_default();
    for id in &ids {
        if !versions_dir.join(id).join(format!("{id}.json")).is_file() {
            continue;
        }
        let major = versions::resolve(&versions_dir, id)
            .ok()
            .and_then(|resolved| {
                resolved
                    .json
                    .get("javaVersion")
                    .and_then(|value| value.get("majorVersion"))
                    .and_then(Value::as_u64)
            })
            .unwrap_or(8) as u32;
        groups.entry(major).or_default().push(id.clone());
    }
    let runtimes = java_download::list_runtimes(&settings.source).unwrap_or_default();
    let usable = cached(settings);
    let mut needed: Vec<Value> = Vec::new();
    let mut satisfied: Vec<Value> = Vec::new();
    for (major, list) in groups {
        match install::pick_java_for_major(&usable, major) {
            Some(info) if info.major >= major => satisfied.push(json!({
                "major": major,
                "versions": list,
                "java": info
            })),
            _ => needed.push(json!({
                "major": major,
                "versions": list,
                "runtime": java_download::pick_runtime_for_major(&runtimes, major)
            })),
        }
    }
    json!({ "totalVersions": ids.len(), "needed": needed, "satisfied": satisfied })
}

#[tauri::command]
pub async fn java_autofill_plan(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let settings = state::lock(&state.settings).clone();
    Ok(needs_plan(&app, &settings))
}

#[tauri::command]
pub async fn java_download(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: Value,
) -> Result<Value, String> {
    let dir = payload
        .get("dir")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if dir.is_empty() {
        return Err(String::from("请先选择 Java 下载目录"));
    }
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建目录失败：{error}"))?;
    let settings = state::lock(&state.settings).clone();
    let source = settings.source.clone();
    let before = java::scan(&[dir.clone()]);
    let want_major = payload
        .get("major")
        .and_then(Value::as_u64)
        .unwrap_or(0) as u32;
    let usable: Vec<JavaInfo> = before.iter().filter(|info| info.ok).cloned().collect();
    let existing = if want_major > 0 {
        usable.iter().find(|info| info.major == want_major).cloned()
    } else {
        usable.first().cloned()
    };
    if let Some(info) = existing {
        let merged = merge(&cached(&settings), &before);
        persist(&app, &state, &merged, &[dir.clone()], Some(&info.path))?;
        return Ok(json!({
            "reused": true,
            "java": info,
            "list": merged,
            "javaPath": info.path
        }));
    }
    let name = payload
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let handle = app.clone();
    java_download::install_runtime(&name, PathBuf::from(&dir).as_path(), &source, &mut |done, total, bytes| {
        let _ = handle.emit(
            "java:progress",
            json!({ "stage": "download", "name": name.clone(), "done": done, "total": total, "bytes": bytes, "percent": if total > 0 { done * 100 / total } else { 0 } }),
        );
    })?;
    let after = java::scan(&[dir.clone()]);
    let merged = merge(&cached(&settings), &after);
    let pick = if want_major > 0 {
        after
            .iter()
            .find(|info| info.ok && info.major == want_major)
            .cloned()
    } else {
        after.iter().find(|info| info.ok).cloned()
    };
    persist(
        &app,
        &state,
        &merged,
        &[dir],
        pick.as_ref().map(|info| info.path.as_str()),
    )?;
    Ok(json!({
        "reused": false,
        "java": pick,
        "list": merged,
        "javaPath": pick.map(|info| info.path).unwrap_or_default()
    }))
}

#[tauri::command]
pub async fn java_autofill(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: Value,
) -> Result<Value, String> {
    let dir = payload
        .get("dir")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if dir.is_empty() {
        return Err(String::from("请先选择 Java 安装目录"));
    }
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建目录失败：{error}"))?;
    let settings = state::lock(&state.settings).clone();
    let source = settings.source.clone();
    let plan = needs_plan(&app, &settings);
    let needed = plan
        .get("needed")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let before = java::scan(&[dir.clone()]);
    let install_dir = PathBuf::from(&dir);
    let mut results: Vec<Value> = Vec::new();
    let mut index = 0usize;
    for need in &needed {
        index += 1;
        let major = need.get("major").and_then(Value::as_u64).unwrap_or(0) as u32;
        if let Some(info) = install::pick_java_for_major(&before, major) {
            if info.major >= major {
                results.push(json!({ "major": major, "ok": true, "reused": true, "path": info.path }));
                continue;
            }
        }
        let runtime = need.get("runtime").cloned().unwrap_or(Value::Null);
        let name = runtime
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if name.is_empty() {
            results.push(json!({
                "major": major,
                "ok": false,
                "message": format!("Mojang 没有为 Java {major} 提供官方运行时，请手动安装")
            }));
            continue;
        }
        let handle = app.clone();
        let label = runtime
            .get("label")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        match java_download::install_runtime(&name, &install_dir, &source, &mut |done, total, bytes| {
            let _ = handle.emit(
                "java:autofillProgress",
                json!({ "stage": "download", "name": name.clone(), "label": label.clone(), "major": major, "index": index, "total": needed.len(), "done": done, "totalFiles": total, "bytes": bytes, "percent": if total > 0 { done * 100 / total } else { 0 } }),
            );
        }) {
            Ok(_) => results.push(json!({ "major": major, "ok": true, "runtime": name })),
            Err(error) => results.push(json!({ "major": major, "ok": false, "message": error })),
        }
    }
    let after = java::scan(&[dir.clone()]);
    let merged = merge(&cached(&settings), &after);
    let first_major = needed
        .first()
        .and_then(|item| item.get("major"))
        .and_then(Value::as_u64)
        .unwrap_or(8) as u32;
    let pick = install::pick_java_for_major(
        &after.iter().filter(|info| info.ok).cloned().collect::<Vec<_>>(),
        first_major,
    );
    persist(
        &app,
        &state,
        &merged,
        &[dir],
        pick.as_ref().map(|info| info.path.as_str()),
    )?;
    let latest = needs_plan(&app, &state::lock(&state.settings).clone());
    Ok(json!({
        "results": results,
        "list": merged,
        "javaPath": pick.map(|info| info.path).unwrap_or_default(),
        "plan": latest
    }))
}
