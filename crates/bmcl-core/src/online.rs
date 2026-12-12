//! 陶瓦联机：房号编解码 + EasyTier 内核管理。

use rand::Rng;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};

const ALPHABET: &[u8] = b"0123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const RELAY: &str = "tcp://public.easytier.top:11010";
const HOST_IP: &str = "10.144.144.1";
const ET_VERSION: &str = "2.6.4";
const ET_URL: &str = "https://github.com/EasyTier/EasyTier/releases/download/v2.6.4/easytier-windows-x86_64-v2.6.4.zip";

struct State {
    status: String,
    mode: String,
    progress: u32,
    message: String,
    code: String,
    address: String,
    port: u16,
    child: Option<Child>,
    base_dir: String,
    machine_id: String,
}

fn shared() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(|| {
        Mutex::new(State {
            status: String::from("idle"),
            mode: String::new(),
            progress: 0,
            message: String::new(),
            code: String::new(),
            address: String::new(),
            port: 0,
            child: None,
            base_dir: String::from("."),
            machine_id: String::from("bmcl"),
        })
    })
}

pub fn configure(base_dir: &str, machine_id: &str) {
    if let Ok(mut state) = shared().lock() {
        if !base_dir.trim().is_empty() {
            state.base_dir = base_dir.to_string();
        }
        if !machine_id.trim().is_empty() {
            state.machine_id = machine_id.to_string();
        }
    }
}

fn snapshot(state: &State) -> Value {
    json!({
        "status": state.status,
        "mode": state.mode,
        "progress": state.progress,
        "message": state.message,
        "code": state.code,
        "address": state.address,
        "port": state.port
    })
}

pub fn status() -> Value {
    match shared().lock() {
        Ok(state) => snapshot(&state),
        Err(_) => json!({ "status": "idle" }),
    }
}

fn set_status(status: &str, mode: &str, progress: u32, message: &str) {
    if let Ok(mut state) = shared().lock() {
        state.status = status.to_string();
        state.mode = mode.to_string();
        state.progress = progress;
        state.message = message.to_string();
        if status == "idle" || status == "error" {
            state.code.clear();
            state.address.clear();
            state.port = 0;
        }
    }
}

pub fn stop() {
    if let Ok(mut state) = shared().lock() {
        if let Some(mut child) = state.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        state.status = String::from("idle");
        state.mode.clear();
        state.code.clear();
        state.address.clear();
        state.port = 0;
        state.progress = 0;
        state.message.clear();
    }
}

fn format_code(raw: &str) -> String {
    let chars: Vec<char> = raw.chars().collect();
    chars
        .chunks(5)
        .map(|chunk| chunk.iter().collect::<String>())
        .collect::<Vec<_>>()
        .join("-")
}

/// 34 的幂对 65536 取模。
fn pow_mod() -> [u128; 24] {
    let mut table = [0u128; 24];
    let mut value: u128 = 1;
    for index in 0..24 {
        table[index] = value % 65536;
        value = (value * 34) % 65536 * 1; // 保持 u128，避免溢出
        value %= 65536;
    }
    table
}

fn invalid(message: &str) -> Value {
    json!({ "ok": false, "message": message })
}

/// 解析陶瓦房号。
pub fn parse_room_code(input: &str) -> Value {
    let upper = input.trim().to_uppercase();
    let cleaned: String = upper
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .map(|ch| match ch {
            'I' => '1',
            'O' => '0',
            other => other,
        })
        .collect();
    if cleaned.chars().count() != 25 {
        return invalid("大厅编号格式不正确，应形如 XXXXX-XXXXX-XXXXX-XXXXX-XXXXX");
    }
    let chars: Vec<char> = cleaned.chars().collect();
    let mut sum: u32 = 0;
    for (index, ch) in chars.iter().take(24).enumerate() {
        let Some(value) = ALPHABET.iter().position(|item| *item as char == *ch) else {
            return invalid(&format!("大厅编号包含无效字符：{ch}"));
        };
        let _ = index;
        sum = (sum + value as u32) % 34;
    }
    let Some(check) = ALPHABET.iter().position(|item| *item as char == chars[24]) else {
        return invalid(&format!("大厅编号包含无效字符：{}", chars[24]));
    };
    if check as u32 != sum {
        return invalid("大厅编号校验失败，请确认没有输错或漏字符");
    }

    let table = pow_mod();
    let mut value: u128 = 0;
    for (index, ch) in chars.iter().take(24).enumerate() {
        if let Some(digit) = ALPHABET.iter().position(|item| *item as char == *ch) {
            value = (value + digit as u128 * table[index]) % 65536;
        }
    }
    let port = (value % 65536) as u32;
    if port < 100 {
        return invalid("大厅编号中的端口无效");
    }
    json!({
        "ok": true,
        "code": format_code(&cleaned),
        "networkName": chars[..15].iter().collect::<String>().to_lowercase(),
        "networkSecret": chars[15..].iter().collect::<String>().to_lowercase(),
        "port": port
    })
}

fn random_chars(count: usize) -> String {
    let mut rng = rand::thread_rng();
    (0..count)
        .map(|_| {
            let index: usize = rng.gen_range(0..ALPHABET.len());
            ALPHABET[index] as char
        })
        .collect()
}

/// 生成指定端口的陶瓦房号。
pub fn generate_room_code(port: u16) -> Result<String, String> {
    if port < 100 {
        return Err(String::from("端口必须是 100-65535 之间的整数"));
    }
    let table = pow_mod();
    let target = port as u128;
    for _ in 0..400_000 {
        let name = random_chars(15);
        let mut base: u128 = 0;
        for (index, ch) in name.chars().enumerate() {
            if let Some(digit) = ALPHABET.iter().position(|item| *item as char == ch) {
                base = (base + digit as u128 * table[index]) % 65536;
            }
        }
        let need = (target + 65536 - base) % 65536;
        if need != 0 && need != 32768 {
            continue;
        }
        let first = random_chars(1);
        let mut first_index = ALPHABET
            .iter()
            .position(|item| *item as char == first.chars().next().unwrap_or('0'))
            .unwrap_or(0);
        let wanted_parity = if need == 32768 { 1 } else { 0 };
        if first_index % 2 != wanted_parity {
            first_index = (first_index + 1) % 34;
        }
        let secret = format!("{}{}", ALPHABET[first_index] as char, random_chars(8));
        let raw = format!("{name}{secret}");
        let mut sum: u32 = 0;
        for ch in raw.chars() {
            if let Some(digit) = ALPHABET.iter().position(|item| *item as char == ch) {
                sum = (sum + digit as u32) % 34;
            }
        }
        let check = ALPHABET[sum as usize] as char;
        return Ok(format_code(&format!("{raw}{check}")));
    }
    Err(String::from("生成大厅编号失败，请重试"))
}

fn find_file(dir: &Path, name: &str) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_file(&path, name) {
                return Some(found);
            }
        } else if entry
            .file_name()
            .to_string_lossy()
            .eq_ignore_ascii_case(name)
        {
            return Some(path);
        }
    }
    None
}

fn core_name() -> &'static str {
    if cfg!(windows) {
        "easytier-core.exe"
    } else {
        "easytier-core"
    }
}

fn ensure_core() -> Result<PathBuf, String> {
    if !cfg!(windows) {
        return Err(String::from("陶瓦联机目前仅支持 Windows"));
    }
    let base_dir = match shared().lock() {
        Ok(state) => state.base_dir.clone(),
        Err(_) => String::from("."),
    };
    let version_dir = PathBuf::from(base_dir).join(ET_VERSION);
    if let Some(found) = find_file(&version_dir, core_name()) {
        return Ok(found
            .parent()
            .map(|path| path.to_path_buf())
            .unwrap_or(version_dir));
    }
    std::fs::create_dir_all(&version_dir).map_err(|error| error.to_string())?;
    set_status("preparing", "", 0, "正在下载陶瓦联机组件（首次使用）…");
    let zip_path = version_dir.join("easytier.zip");
    crate::http::download(ET_URL, &zip_path, &[], &mut |_, _| {})?;
    set_status("preparing", "", 100, "正在解压陶瓦联机组件…");
    crate::installer::extract_zip(&zip_path, &version_dir)?;
    let _ = std::fs::remove_file(&zip_path);
    let core = find_file(&version_dir, core_name())
        .ok_or_else(|| String::from("EasyTier 解压后未找到 easytier-core.exe"))?;
    Ok(core
        .parent()
        .map(|path| path.to_path_buf())
        .unwrap_or(version_dir))
}

fn free_port() -> Result<u16, String> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|error| format!("分配端口失败：{error}"))?;
    listener
        .local_addr()
        .map(|address| address.port())
        .map_err(|error| error.to_string())
}

fn launch(dir: &Path, args: &[String]) -> Result<(), String> {
    let exe = dir.join(core_name());
    let mut command = Command::new(&exe);
    command
        .args(args)
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let child = command
        .spawn()
        .map_err(|error| format!("启动陶瓦联机组件失败：{error}"))?;
    if let Ok(mut state) = shared().lock() {
        state.child = Some(child);
    }
    std::thread::sleep(std::time::Duration::from_millis(1200));
    Ok(())
}

fn join_args(room: &Value, local_port: u16, rpc_port: u16, username: &str, machine_id: &str) -> Vec<String> {
    let name = format!(
        "terracotta-mc-{}",
        room.get("networkName").and_then(Value::as_str).unwrap_or("")
    );
    let secret = room.get("networkSecret").and_then(Value::as_str).unwrap_or("");
    let port = room.get("port").and_then(Value::as_u64).unwrap_or(0);
    vec![
        "--no-tun".into(),
        format!("--network-name={name}"),
        format!("--network-secret={secret}"),
        format!("--relay-network-whitelist={name}"),
        "--private-mode=true".into(),
        "-d".into(),
        "--tcp-whitelist=0".into(),
        "--udp-whitelist=0".into(),
        format!("--port-forward=tcp://127.0.0.1:{local_port}/{HOST_IP}:{port}"),
        format!("--port-forward=udp://127.0.0.1:{local_port}/{HOST_IP}:{port}"),
        "-p".into(),
        RELAY.into(),
        format!("--rpc-portal=127.0.0.1:{rpc_port}"),
        format!("--hostname=J|{username}"),
        format!("--machine-id={machine_id}"),
        "--enable-quic-proxy".into(),
        "--enable-kcp-proxy".into(),
        "--encryption-algorithm=chacha20".into(),
        "--compression=zstd".into(),
        "--multi-thread".into(),
    ]
}

fn host_args(
    port: u16,
    network_name: &str,
    network_secret: &str,
    rpc_port: u16,
    username: &str,
    machine_id: &str,
) -> Vec<String> {
    let name = format!("terracotta-mc-{network_name}");
    vec![
        "--no-tun".into(),
        format!("--network-name={name}"),
        format!("--network-secret={network_secret}"),
        format!("--relay-network-whitelist={name}"),
        "--private-mode=true".into(),
        "-i".into(),
        HOST_IP.into(),
        format!("--tcp-whitelist={port}"),
        format!("--udp-whitelist={port}"),
        "-p".into(),
        RELAY.into(),
        format!("--rpc-portal=127.0.0.1:{rpc_port}"),
        format!("--hostname=H|{username}"),
        format!("--machine-id={machine_id}"),
        "--enable-quic-proxy".into(),
        "--enable-kcp-proxy".into(),
        "--encryption-algorithm=chacha20".into(),
        "--compression=zstd".into(),
        "--multi-thread".into(),
    ]
}

/// 加入陶瓦大厅，返回本地转发端口。
pub fn join(code: &str, username: &str) -> Result<Value, String> {
    let room = parse_room_code(code);
    if room.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(room
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("大厅编号无效")
            .to_string());
    }
    stop();
    set_status("preparing", "join", 0, "正在准备陶瓦联机…");
    let dir = ensure_core()?;
    let local_port = free_port()?;
    let rpc_port = free_port()?;
    let machine_id = shared()
        .lock()
        .map(|state| state.machine_id.clone())
        .unwrap_or_else(|_| String::from("bmcl"));
    let args = join_args(&room, local_port, rpc_port, username, &machine_id);
    launch(&dir, &args)?;
    let address = format!("127.0.0.1:{local_port}");
    if let Ok(mut state) = shared().lock() {
        state.status = String::from("running");
        state.mode = String::from("join");
        state.progress = 100;
        state.message = String::from("已加入大厅");
        state.code = room
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        state.address = address.clone();
        state.port = local_port;
    }
    Ok(json!({
        "code": room.get("code").cloned().unwrap_or(Value::Null),
        "address": address,
        "port": local_port
    }))
}

/// 创建陶瓦大厅，返回房号与局域网端口。
pub fn host(port: u16, username: &str) -> Result<Value, String> {
    if port < 100 {
        return Err(String::from("端口必须是 100-65535 之间的整数"));
    }
    let code = generate_room_code(port)?;
    let room = parse_room_code(&code);
    if room.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(String::from("生成大厅编号失败"));
    }
    stop();
    set_status("preparing", "host", 0, "正在准备陶瓦联机…");
    let dir = ensure_core()?;
    let rpc_port = free_port()?;
    let machine_id = shared()
        .lock()
        .map(|state| state.machine_id.clone())
        .unwrap_or_else(|_| String::from("bmcl"));
    let network_name = room
        .get("networkName")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let network_secret = room
        .get("networkSecret")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let args = host_args(
        port,
        &network_name,
        &network_secret,
        rpc_port,
        username,
        &machine_id,
    );
    launch(&dir, &args)?;
    let address = format!("{HOST_IP}:{port}");
    if let Ok(mut state) = shared().lock() {
        state.status = String::from("running");
        state.mode = String::from("host");
        state.progress = 100;
        state.message = String::from("大厅已创建");
        state.code = code.clone();
        state.address = address.clone();
        state.port = port;
    }
    Ok(json!({ "code": code, "address": address, "port": port }))
}
