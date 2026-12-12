//! 统一的 HTTP 访问层。
//!
//! 启动器所有联网请求都从这里走，便于统一超时、User-Agent 与错误提示。

use serde_json::Value;
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;

pub const UA: &str = "BMCL/2.8.1 (Tauri)";

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(90))
        .user_agent(UA)
        .redirects(6)
        .build()
}

/// 发一次请求；HTTP 4xx / 5xx 也当作正常返回，由调用方判断状态码。
pub fn request(
    method: &str,
    url: &str,
    headers: &[(&str, &str)],
    body: Option<(String, Vec<u8>)>,
) -> Result<(u16, Vec<u8>), String> {
    let agent = agent();
    let mut req = agent.request(method, url);
    for (key, value) in headers {
        req = req.set(key, value);
    }
    let response = match body {
        Some((content_type, bytes)) => req.set("Content-Type", &content_type).send_bytes(&bytes),
        None => req.call(),
    };
    match response {
        Ok(res) => {
            let status = res.status();
            let mut bytes = Vec::new();
            res.into_reader()
                .take(64 * 1024 * 1024)
                .read_to_end(&mut bytes)
                .map_err(|error| format!("读取响应失败：{error}"))?;
            Ok((status, bytes))
        }
        Err(ureq::Error::Status(status, res)) => {
            let mut bytes = Vec::new();
            let _ = res.into_reader().take(1024 * 1024).read_to_end(&mut bytes);
            Ok((status, bytes))
        }
        Err(ureq::Error::Transport(error)) => Err(format!("网络请求失败：{error}")),
    }
}

fn parse_json(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes).unwrap_or(Value::Null)
}

pub fn get_text(url: &str) -> Result<String, String> {
    let (status, bytes) = request("GET", url, &[], None)?;
    if !(200..300).contains(&status) {
        return Err(format!("请求失败 HTTP {status} · {url}"));
    }
    Ok(String::from_utf8_lossy(&bytes).to_string())
}

pub fn get_json(url: &str) -> Result<Value, String> {
    let text = get_text(url)?;
    serde_json::from_str(&text).map_err(|error| format!("解析响应失败：{error}"))
}

pub fn get_json_with(url: &str, headers: &[(&str, &str)]) -> Result<Value, String> {
    let (status, bytes) = request("GET", url, headers, None)?;
    if !(200..300).contains(&status) {
        return Err(format!("请求失败 HTTP {status} · {url}"));
    }
    serde_json::from_slice(&bytes).map_err(|error| format!("解析响应失败：{error}"))
}

pub fn get_bytes(url: &str, headers: &[(&str, &str)]) -> Result<Vec<u8>, String> {
    let (status, bytes) = request("GET", url, headers, None)?;
    if !(200..300).contains(&status) {
        return Err(format!("请求失败 HTTP {status} · {url}"));
    }
    Ok(bytes)
}

/// POST JSON；返回状态码与解析后的响应，便于处理 4xx 里的错误详情。
pub fn post_json(
    url: &str,
    body: &Value,
    headers: &[(&str, &str)],
) -> Result<(u16, Value), String> {
    let payload = serde_json::to_vec(body).map_err(|error| error.to_string())?;
    let (status, bytes) = request(
        "POST",
        url,
        headers,
        Some((String::from("application/json"), payload)),
    )?;
    Ok((status, parse_json(&bytes)))
}

/// POST 表单（application/x-www-form-urlencoded）。
pub fn post_form(url: &str, form: &[(&str, &str)]) -> Result<(u16, Value), String> {
    let body = form
        .iter()
        .map(|(key, value)| format!("{}={}", urlencoding::encode(key), urlencoding::encode(value)))
        .collect::<Vec<_>>()
        .join("&");
    let (status, bytes) = request(
        "POST",
        url,
        &[],
        Some((String::from("application/x-www-form-urlencoded"), body.into_bytes())),
    )?;
    Ok((status, parse_json(&bytes)))
}

/// 下载到文件，返回写入的字节数。先写 `.part`，成功后再改名。
pub fn download(
    url: &str,
    dest: &Path,
    headers: &[(&str, &str)],
    on_progress: &mut dyn FnMut(u64, u64),
) -> Result<u64, String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建目录失败：{error}"))?;
    }
    let agent = agent();
    let mut req = agent.get(url);
    for (key, value) in headers {
        req = req.set(key, value);
    }
    let res = req
        .call()
        .map_err(|error| format!("下载失败（{url}）：{error}"))?;
    let total = res
        .header("content-length")
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);
    let tmp = format!("{}.part", dest.to_string_lossy());
    let mut file = fs::File::create(&tmp).map_err(|error| format!("写入失败：{error}"))?;
    let mut reader = res.into_reader();
    let mut buffer = vec![0u8; 64 * 1024];
    let mut received = 0u64;
    loop {
        let read = reader
            .read(&mut buffer)
            .map_err(|error| format!("下载中断：{error}"))?;
        if read == 0 {
            break;
        }
        file.write_all(&buffer[..read])
            .map_err(|error| format!("写入失败：{error}"))?;
        received += read as u64;
        on_progress(received, total);
    }
    file.flush().ok();
    drop(file);
    fs::rename(&tmp, dest).map_err(|error| format!("保存失败：{error}"))?;
    Ok(received)
}

/// 直接下载到内存（皮肤、音频转存等小文件）。
pub fn download_bytes(
    url: &str,
    headers: &[(&str, &str)],
    on_progress: &mut dyn FnMut(u64, u64),
) -> Result<Vec<u8>, String> {
    let agent = agent();
    let mut req = agent.get(url);
    for (key, value) in headers {
        req = req.set(key, value);
    }
    let res = req
        .call()
        .map_err(|error| format!("下载失败（{url}）：{error}"))?;
    let total = res
        .header("content-length")
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);
    let mut reader = res.into_reader();
    let mut buffer = vec![0u8; 64 * 1024];
    let mut out = Vec::new();
    let mut received = 0u64;
    loop {
        let read = reader.read(&mut buffer).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        out.extend_from_slice(&buffer[..read]);
        received += read as u64;
        on_progress(received, total);
    }
    Ok(out)
}
