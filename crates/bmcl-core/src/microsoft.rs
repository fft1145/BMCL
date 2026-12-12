//! 微软正版登录（设备代码流）。
//! 链路：Microsoft Entra ID → Xbox Live 用户认证 → XSTS → Minecraft Services。

use serde_json::{json, Value};

const DEFAULT_CLIENT_ID: &str = "c14b0370-8d75-42f8-b329-5b60d39e319f";
const AUTHORITY: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
const SCOPE: &str = "XboxLive.signin offline_access";
const XBL_USER_AUTH: &str = "https://user.auth.xboxlive.com/user/authenticate";
const XSTS_AUTH: &str = "https://xsts.auth.xboxlive.com/xsts/authorize";
const MC_LOGIN: &str = "https://api.minecraftservices.com/authentication/login_with_xbox";
const MC_PROFILE: &str = "https://api.minecraftservices.com/minecraft/profile";
const MC_ENTITLEMENTS: &str = "https://api.minecraftservices.com/entitlements/mcstore";
const MC_SKIN: &str = "https://api.minecraftservices.com/minecraft/profile/skins";

pub fn default_client_id() -> &'static str {
    DEFAULT_CLIENT_ID
}

fn client_id(custom: &str) -> String {
    let trimmed = custom.trim();
    if trimmed.is_empty() {
        DEFAULT_CLIENT_ID.to_string()
    } else {
        trimmed.to_string()
    }
}

fn expires_at(seconds: u64) -> String {
    (chrono::Utc::now() + chrono::Duration::seconds(seconds as i64)).to_rfc3339()
}

fn error_message(data: &Value, fallback: &str) -> String {
    for key in ["error_description", "error", "errorMessage", "Message"] {
        if let Some(text) = data.get(key).and_then(Value::as_str) {
            if !text.trim().is_empty() {
                return text.to_string();
            }
        }
    }
    fallback.to_string()
}

/// 申请设备代码。
pub fn request_device_code(custom_client_id: &str) -> Result<Value, String> {
    let id = client_id(custom_client_id);
    let (status, data) = crate::http::post_form(
        &format!("{AUTHORITY}/devicecode"),
        &[("client_id", id.as_str()), ("scope", SCOPE)],
    )?;
    let device_code = data
        .get("device_code")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if !(200..300).contains(&status) || device_code.is_empty() {
        return Err(error_message(
            &data,
            &format!("微软设备代码请求失败 HTTP {status}"),
        ));
    }
    Ok(json!({
        "clientId": id,
        "deviceCode": device_code,
        "userCode": data.get("user_code").and_then(Value::as_str).unwrap_or(""),
        "verificationUri": data.get("verification_uri").and_then(Value::as_str).unwrap_or("https://microsoft.com/devicelogin"),
        "expiresIn": data.get("expires_in").and_then(Value::as_u64).unwrap_or(900),
        "interval": data.get("interval").and_then(Value::as_u64).unwrap_or(5),
        "message": data.get("message").and_then(Value::as_str).unwrap_or("")
    }))
}

/// 轮询设备代码（单次）。pending=true 表示还没授权。
pub fn poll_device_code(
    custom_client_id: &str,
    device_code: &str,
    interval: u64,
) -> Result<Value, String> {
    let id = client_id(custom_client_id);
    let (status, data) = crate::http::post_form(
        &format!("{AUTHORITY}/token"),
        &[
            ("client_id", id.as_str()),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ("device_code", device_code),
        ],
    )?;
    if (200..300).contains(&status) {
        if let Some(token) = data.get("access_token").and_then(Value::as_str) {
            return Ok(json!({
                "pending": false,
                "accessToken": token,
                "refreshToken": data.get("refresh_token").and_then(Value::as_str).unwrap_or(""),
                "expiresIn": data.get("expires_in").and_then(Value::as_u64).unwrap_or(0)
            }));
        }
    }
    let code = data.get("error").and_then(Value::as_str).unwrap_or("");
    match code {
        "authorization_pending" => Ok(json!({ "pending": true })),
        "slow_down" => Ok(json!({
            "pending": true,
            "slowDown": true,
            "interval": interval + 5
        })),
        "expired_token" => Err(String::from("设备代码已过期，请重新发起登录")),
        "authorization_declined" | "access_denied" => {
            Err(String::from("你已在浏览器里拒绝授权"))
        }
        _ => Err(error_message(&data, "微软登录失败")),
    }
}

pub fn refresh_oauth(refresh_token: &str, custom_client_id: &str) -> Result<Value, String> {
    let id = client_id(custom_client_id);
    let (status, data) = crate::http::post_form(
        &format!("{AUTHORITY}/token"),
        &[
            ("client_id", id.as_str()),
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
            ("scope", SCOPE),
        ],
    )?;
    let token = data
        .get("access_token")
        .and_then(Value::as_str)
        .unwrap_or("");
    if !(200..300).contains(&status) || token.is_empty() {
        return Err(error_message(
            &data,
            &format!("微软令牌刷新失败 HTTP {status}"),
        ));
    }
    Ok(json!({
        "accessToken": token,
        "refreshToken": data.get("refresh_token").and_then(Value::as_str).unwrap_or(refresh_token),
        "expiresIn": data.get("expires_in").and_then(Value::as_u64).unwrap_or(0)
    }))
}

fn authenticate_xbox_live(access_token: &str) -> Result<(String, String), String> {
    let body = json!({
        "Properties": {
            "AuthMethod": "RPS",
            "SiteName": "user.auth.xboxlive.com",
            "RpsTicket": format!("d={access_token}")
        },
        "RelyingParty": "http://auth.xboxlive.com",
        "TokenType": "JWT"
    });
    let (status, data) = crate::http::post_json(XBL_USER_AUTH, &body, &[("Accept", "application/json")])?;
    if !(200..300).contains(&status) {
        return Err(error_message(&data, &format!("Xbox Live 认证失败 HTTP {status}")));
    }
    let token = data
        .get("Token")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if token.is_empty() {
        return Err(String::from("Xbox Live 没有返回 Token"));
    }
    let hash = data
        .get("DisplayClaims")
        .and_then(|value| value.get("xui"))
        .and_then(Value::as_array)
        .and_then(|list| list.first())
        .and_then(|item| item.get("uhs"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Ok((token, hash))
}

fn authorize_xsts(xbl_token: &str) -> Result<(String, String), String> {
    let body = json!({
        "Properties": { "SandboxId": "RETAIL", "UserTokens": [xbl_token] },
        "RelyingParty": "rp://api.minecraftservices.com/",
        "TokenType": "JWT"
    });
    let (status, data) = crate::http::post_json(XSTS_AUTH, &body, &[("Accept", "application/json")])?;
    if !(200..300).contains(&status) {
        let hint = match data.get("XErr").and_then(Value::as_i64).unwrap_or(0) {
            2148916233 => "这个微软账号还没有注册 Xbox 账号，请先在 xbox.com 创建",
            2148916235 => "所在地区不支持 Xbox Live",
            2148916236 | 2148916237 => "需要先完成 Xbox 家长验证",
            2148916238 => "未成年人账号需要家长批准",
            _ => "",
        };
        return Err(if hint.is_empty() {
            error_message(&data, &format!("XSTS 授权失败 HTTP {status}"))
        } else {
            hint.to_string()
        });
    }
    let token = data
        .get("Token")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if token.is_empty() {
        return Err(String::from("XSTS 没有返回 Token"));
    }
    let hash = data
        .get("DisplayClaims")
        .and_then(|value| value.get("xui"))
        .and_then(Value::as_array)
        .and_then(|list| list.first())
        .and_then(|item| item.get("uhs"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Ok((token, hash))
}

fn login_minecraft(xsts_token: &str, user_hash: &str) -> Result<Value, String> {
    let body = json!({ "identityToken": format!("XBL3.0 x={user_hash};{xsts_token}") });
    let (status, data) = crate::http::post_json(MC_LOGIN, &body, &[("Accept", "application/json")])?;
    let token = data
        .get("access_token")
        .and_then(Value::as_str)
        .unwrap_or("");
    if !(200..300).contains(&status) || token.is_empty() {
        return Err(error_message(
            &data,
            &format!("Minecraft 登录失败 HTTP {status}"),
        ));
    }
    Ok(json!({
        "accessToken": token,
        "tokenType": data.get("token_type").and_then(Value::as_str).unwrap_or("Bearer"),
        "expiresIn": data.get("expires_in").and_then(Value::as_u64).unwrap_or(0)
    }))
}

fn fetch_profile(token: &str) -> Result<Value, String> {
    let (status, bytes) = crate::http::request(
        "GET",
        MC_PROFILE,
        &[
            ("Authorization", &format!("Bearer {token}")),
            ("Accept", "application/json"),
        ],
        None,
    )?;
    let data: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    if !(200..300).contains(&status) {
        return Err(error_message(&data, &format!("读取 Minecraft 档案失败 HTTP {status}")));
    }
    if data.get("id").and_then(Value::as_str).is_none()
        || data.get("name").and_then(Value::as_str).is_none()
    {
        return Err(String::from("无法读取 Minecraft 档案，请检查账号"));
    }
    Ok(data)
}

fn check_entitlements(token: &str) -> Result<(), String> {
    let (status, bytes) = crate::http::request(
        "GET",
        MC_ENTITLEMENTS,
        &[
            ("Authorization", &format!("Bearer {token}")),
            ("Accept", "application/json"),
        ],
        None,
    )?;
    let data: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    if !(200..300).contains(&status) {
        return Err(error_message(&data, &format!("读取账号权益失败 HTTP {status}")));
    }
    let owns = data
        .get("items")
        .and_then(Value::as_array)
        .map(|items| {
            items.iter().any(|item| {
                item.get("name")
                    .and_then(Value::as_str)
                    .map(|name| name.contains("game_minecraft"))
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false);
    if !owns {
        return Err(String::from("这个微软账号没有购买 Minecraft Java 版"));
    }
    Ok(())
}

/// 完整链路：OAuth 结果 → 可保存的正版账号。
pub fn complete_login(oauth: &Value) -> Result<Value, String> {
    let access_token = oauth
        .get("accessToken")
        .and_then(Value::as_str)
        .unwrap_or("");
    if access_token.is_empty() {
        return Err(String::from("缺少微软访问令牌"));
    }
    let (xbl_token, xbl_hash) = authenticate_xbox_live(access_token)?;
    let (xsts_token, xsts_hash) = authorize_xsts(&xbl_token)?;
    let user_hash = if xsts_hash.is_empty() { xbl_hash } else { xsts_hash };
    if user_hash.is_empty() {
        return Err(String::from("XSTS 没有返回用户哈希"));
    }
    let mc = login_minecraft(&xsts_token, &user_hash)?;
    let mc_token = mc
        .get("accessToken")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    check_entitlements(&mc_token)?;
    let profile = fetch_profile(&mc_token)?;
    let expires_in = mc.get("expiresIn").and_then(Value::as_u64).unwrap_or(0);
    Ok(json!({
        "type": "microsoft",
        "name": profile.get("name").cloned().unwrap_or(Value::Null),
        "uuid": profile.get("id").cloned().unwrap_or(Value::Null),
        "accessToken": mc_token,
        "refreshToken": oauth.get("refreshToken").cloned().unwrap_or(Value::String(String::new())),
        "tokenType": mc.get("tokenType").cloned().unwrap_or(Value::String(String::from("Bearer"))),
        "expiresAt": if expires_in > 0 { expires_at(expires_in) } else { String::new() },
        "skins": profile.get("skins").cloned().unwrap_or(Value::Array(Vec::new())),
        "capes": profile.get("capes").cloned().unwrap_or(Value::Array(Vec::new())),
        "updatedAt": chrono::Utc::now().to_rfc3339()
    }))
}

/// 刷新已保存的正版账号。
pub fn refresh_account(account: &Value, custom_client_id: &str) -> Result<Value, String> {
    let refresh_token = account
        .get("refreshToken")
        .and_then(Value::as_str)
        .unwrap_or("");
    if refresh_token.is_empty() {
        return Err(String::from("账号没有 refresh token，请重新登录"));
    }
    let oauth = refresh_oauth(refresh_token, custom_client_id)?;
    let fresh = complete_login(&oauth)?;
    let mut merged = account.clone();
    if let (Some(target), Some(source)) = (merged.as_object_mut(), fresh.as_object()) {
        for (key, value) in source {
            target.insert(key.clone(), value.clone());
        }
        if let Some(created) = account.get("createdAt").cloned() {
            target.insert("createdAt".into(), created);
        }
        if let Some(id) = account.get("id").cloned() {
            target.insert("id".into(), id);
        }
    }
    Ok(merged)
}

fn multipart_skin(boundary: &str, file_name: &str, bytes: &[u8], variant: &str) -> Vec<u8> {
    let mut body: Vec<u8> = Vec::new();
    body.extend_from_slice(
        format!("--{boundary}\r\nContent-Disposition: form-data; name=\"variant\"\r\n\r\n{variant}\r\n")
            .as_bytes(),
    );
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{file_name}\"\r\nContent-Type: image/png\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

/// 上传皮肤（variant: classic | slim）。
pub fn upload_skin(
    token: &str,
    file_path: &str,
    variant: &str,
) -> Result<Value, String> {
    if token.is_empty() {
        return Err(String::from("请先登录正版账号"));
    }
    let path = std::path::Path::new(file_path);
    if !path.is_file() {
        return Err(String::from("皮肤文件不存在"));
    }
    let meta = std::fs::metadata(path).map_err(|error| error.to_string())?;
    if meta.len() > 5 * 1024 * 1024 {
        return Err(String::from("皮肤文件不能超过 5 MB"));
    }
    let bytes = std::fs::read(path).map_err(|error| format!("读取皮肤失败：{error}"))?;
    let file_name = path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| String::from("skin.png"));
    let boundary = format!("----bmcl{}", chrono::Utc::now().timestamp_millis());
    let body = multipart_skin(
        &boundary,
        &file_name,
        &bytes,
        if variant == "slim" { "slim" } else { "classic" },
    );
    let content_type = format!("multipart/form-data; boundary={boundary}");
    let (status, raw) = crate::http::request(
        "POST",
        MC_SKIN,
        &[("Authorization", &format!("Bearer {token}"))],
        Some((content_type, body)),
    )?;
    let data: Value = serde_json::from_slice(&raw).unwrap_or(Value::Null);
    if !(200..300).contains(&status) {
        return Err(error_message(
            &data,
            &format!("皮肤上传失败 HTTP {status}"),
        ));
    }
    Ok(json!({ "ok": true }))
}

pub fn reset_skin(token: &str) -> Result<Value, String> {
    if token.is_empty() {
        return Err(String::from("请先登录正版账号"));
    }
    let (status, raw) = crate::http::request(
        "DELETE",
        &format!("{MC_SKIN}/active"),
        &[("Authorization", &format!("Bearer {token}"))],
        None,
    )?;
    if !(200..300).contains(&status) && status != 204 {
        let data: Value = serde_json::from_slice(&raw).unwrap_or(Value::Null);
        return Err(error_message(
            &data,
            &format!("恢复默认皮肤失败 HTTP {status}"),
        ));
    }
    Ok(json!({ "ok": true }))
}

/// 读取账号拥有的披风列表（含当前启用状态）。
pub fn list_capes(token: &str) -> Result<Vec<Value>, String> {
    if token.is_empty() {
        return Err(String::from("请先登录正版账号"));
    }
    let profile = fetch_profile(token)?;
    let capes = profile
        .get("capes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(capes
        .iter()
        .map(|cape| {
            json!({
                "id": cape.get("id").and_then(Value::as_str).unwrap_or(""),
                "alias": cape.get("alias").and_then(Value::as_str).unwrap_or(""),
                "url": cape.get("url").and_then(Value::as_str).unwrap_or("").replace("http://", "https://"),
                "active": cape.get("state").and_then(Value::as_str) == Some("ACTIVE")
            })
        })
        .collect())
}

pub fn set_cape(token: &str, cape_id: &str) -> Result<Value, String> {
    if token.is_empty() {
        return Err(String::from("请先登录正版账号"));
    }
    if cape_id.trim().is_empty() {
        return Err(String::from("缺少披风 ID"));
    }
    let (status, raw) = crate::http::request(
        "PUT",
        &format!("{MC_PROFILE}/capes/active"),
        &[
            ("Authorization", &format!("Bearer {token}")),
            ("Content-Type", "application/json"),
        ],
        Some((
            String::from("application/json"),
            serde_json::to_vec(&json!({ "capeId": cape_id })).unwrap_or_default(),
        )),
    )?;
    if !(200..300).contains(&status) {
        let data: Value = serde_json::from_slice(&raw).unwrap_or(Value::Null);
        return Err(error_message(
            &data,
            &format!("启用披风失败 HTTP {status}"),
        ));
    }
    Ok(json!({ "ok": true, "capeId": cape_id }))
}

pub fn clear_cape(token: &str) -> Result<Value, String> {
    if token.is_empty() {
        return Err(String::from("请先登录正版账号"));
    }
    let (status, _) = crate::http::request(
        "DELETE",
        &format!("{MC_PROFILE}/capes/active"),
        &[("Authorization", &format!("Bearer {token}"))],
        None,
    )?;
    if !(200..300).contains(&status) && status != 204 {
        return Err(format!("关闭披风失败 HTTP {status}"));
    }
    Ok(json!({ "ok": true }))
}
