//! 内置音乐播放器的音源：B 站搜索 + 音频流解析，以及网易云搜索。

use serde_json::{json, Value};

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
const REFERER: &str = "https://www.bilibili.com/";
const MIXIN_KEY_ENC_TAB: [usize; 64] = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29,
    28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22,
    25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

fn get_cookie() -> Result<String, String> {
    let data = crate::http::get_json_with(
        "https://api.bilibili.com/x/frontend/finger/spi",
        &[("User-Agent", UA), ("Referer", REFERER)],
    )?;
    let body = data.get("data").cloned().unwrap_or(Value::Null);
    let b3 = body.get("b_3").and_then(Value::as_str).unwrap_or("");
    let b4 = body.get("b_4").and_then(Value::as_str).unwrap_or("");
    Ok(format!("buvid3={b3}; buvid4={b4}"))
}

fn api_get(url: &str) -> Result<Value, String> {
    let cookie = get_cookie()?;
    let (status, bytes) = crate::http::request(
        "GET",
        url,
        &[
            ("User-Agent", UA),
            ("Referer", REFERER),
            ("Cookie", cookie.as_str()),
        ],
        None,
    )?;
    serde_json::from_slice(&bytes)
        .map_err(|_| format!("B 站接口返回异常（HTTP {status}），可能是风控拦截，稍后再试"))
}

fn mixin_key() -> Result<String, String> {
    let data = api_get("https://api.bilibili.com/x/web-interface/nav")?;
    let img = data
        .get("data")
        .and_then(|value| value.get("wbi_img"))
        .and_then(|value| value.get("img_url"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("")
        .split('.')
        .next()
        .unwrap_or("")
        .to_string();
    let sub = data
        .get("data")
        .and_then(|value| value.get("wbi_img"))
        .and_then(|value| value.get("sub_url"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("")
        .split('.')
        .next()
        .unwrap_or("")
        .to_string();
    if img.is_empty() || sub.is_empty() {
        return Err(String::from("获取 B 站签名失败，请稍后再试"));
    }
    let raw = format!("{img}{sub}");
    let chars: Vec<char> = raw.chars().collect();
    let key: String = MIXIN_KEY_ENC_TAB
        .iter()
        .filter_map(|index| chars.get(*index))
        .take(32)
        .collect();
    Ok(key)
}

fn signed_query(params: &[(&str, String)]) -> Result<String, String> {
    let mixin = mixin_key()?;
    let mut items: Vec<(String, String)> = params
        .iter()
        .map(|(key, value)| (key.to_string(), value.clone()))
        .collect();
    items.push((
        String::from("wts"),
        chrono::Utc::now().timestamp().to_string(),
    ));
    items.sort_by(|a, b| a.0.cmp(&b.0));
    let query = items
        .iter()
        .map(|(key, value)| {
            format!(
                "{}={}",
                urlencoding::encode(key),
                urlencoding::encode(value.trim_matches(|ch| "!'()*".contains(ch)))
            )
        })
        .collect::<Vec<_>>()
        .join("&");
    let mut hasher = md5::Md5::new();
    use md5::Digest;
    hasher.update(format!("{query}{mixin}").as_bytes());
    let w_rid = format!("{:x}", hasher.finalize());
    Ok(format!("{query}&w_rid={w_rid}"))
}

fn strip_html(text: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for ch in text.chars() {
        match ch {
            '<' => inside = true,
            '>' => inside = false,
            _ if !inside => out.push(ch),
            _ => {}
        }
    }
    out.replace("&quot;", "\"")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .trim()
        .to_string()
}

fn format_duration(seconds: u64) -> String {
    format!("{}:{:02}", seconds / 60, seconds % 60)
}

fn netease_headers() -> Vec<(&'static str, &'static str)> {
    vec![
        ("User-Agent", UA),
        ("Referer", "https://music.163.com/"),
    ]
}

fn search_netease(keyword: &str, page: u64) -> Result<Vec<Value>, String> {
    let word = keyword.trim();
    if word.is_empty() {
        return Err(String::from("请输入要搜索的歌名"));
    }
    let offset = page.saturating_sub(1) * 20;
    let url = format!(
        "https://music.163.com/api/search/get/web?csrf_token=&s={}&type=1&offset={offset}&limit=20",
        urlencoding::encode(word)
    );
    let (status, bytes) = crate::http::request("GET", &url, &netease_headers(), None)?;
    if !(200..300).contains(&status) {
        return Err(String::from("网易云搜索失败"));
    }
    let data: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    if data.get("code").and_then(Value::as_u64) != Some(200) {
        return Err(String::from("网易云搜索失败"));
    }
    let songs = data
        .get("result")
        .and_then(|value| value.get("songs"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(songs
        .iter()
        .map(|song| {
            let artists: Vec<String> = song
                .get("artists")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.get("name").and_then(Value::as_str))
                        .map(|name| name.to_string())
                        .collect()
                })
                .unwrap_or_default();
            let duration = song
                .get("duration")
                .or_else(|| song.get("dt"))
                .and_then(Value::as_u64)
                .unwrap_or(0)
                / 1000;
            json!({
                "id": song.get("id").map(|value| value.to_string()).unwrap_or_default().trim_matches('"').to_string(),
                "source": "netease",
                "title": song.get("name").and_then(Value::as_str).unwrap_or(""),
                "author": artists.join(" / "),
                "cover": song.get("album").and_then(|value| value.get("picUrl")).or_else(|| song.get("al").and_then(|value| value.get("picUrl"))).and_then(Value::as_str).unwrap_or(""),
                "duration": format_duration(duration),
                "play": 0,
                "pubdate": 0
            })
        })
        .collect())
}

/// 搜索音乐（支持 B 站 / 网易云）。
pub fn search(keyword: &str, page: u64, source: &str) -> Result<Vec<Value>, String> {
    if source == "netease" {
        return search_netease(keyword, page);
    }
    let word = keyword.trim();
    if word.is_empty() {
        return Err(String::from("请输入要搜索的歌名"));
    }
    let query = signed_query(&[
        ("search_type", String::from("video")),
        ("keyword", word.to_string()),
        ("page", page.clamp(1, 20).to_string()),
        ("page_size", String::from("20")),
    ])?;
    let data = api_get(&format!(
        "https://api.bilibili.com/x/web-interface/search/type?{query}"
    ))?;
    if data.get("code").and_then(Value::as_i64) != Some(0) {
        return Err(data
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("B 站搜索失败")
            .to_string());
    }
    let list = data
        .get("data")
        .and_then(|value| value.get("result"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(list
        .iter()
        .map(|item| {
            json!({
                "id": item.get("bvid").and_then(Value::as_str).unwrap_or(""),
                "source": "bilibili",
                "title": strip_html(item.get("title").and_then(Value::as_str).unwrap_or("")),
                "author": item.get("author").and_then(Value::as_str).unwrap_or(""),
                "cover": item.get("pic").and_then(Value::as_str).unwrap_or("").replacen("//", "https://", 1),
                "duration": item.get("duration").and_then(Value::as_str).unwrap_or(""),
                "play": item.get("play").and_then(Value::as_u64).unwrap_or(0),
                "pubdate": item.get("pubdate").and_then(Value::as_u64).unwrap_or(0)
            })
        })
        .collect())
}

fn resolve_netease(id: &str) -> Result<Value, String> {
    if !id.chars().all(|ch| ch.is_ascii_digit()) || id.is_empty() {
        return Err(String::from("无效的网易云歌曲 ID"));
    }
    let url = format!("https://music.163.com/api/song/detail/?id={id}&ids=[{id}]");
    let (_, bytes) = crate::http::request("GET", &url, &netease_headers(), None)?;
    let detail: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    let song = detail
        .get("songs")
        .and_then(Value::as_array)
        .and_then(|list| list.first())
        .cloned()
        .unwrap_or(Value::Null);
    let artists: Vec<String> = song
        .get("artists")
        .or_else(|| song.get("ar"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("name").and_then(Value::as_str))
                .map(|name| name.to_string())
                .collect()
        })
        .unwrap_or_default();
    let duration = song
        .get("duration")
        .or_else(|| song.get("dt"))
        .and_then(Value::as_u64)
        .unwrap_or(0)
        / 1000;
    Ok(json!({
        "id": id,
        "source": "netease",
        "url": format!("https://music.163.com/song/media/outer/url?id={id}.mp3"),
        "backupUrls": Vec::<String>::new(),
        "title": song.get("name").and_then(Value::as_str).unwrap_or("未知歌曲"),
        "author": artists.join(" / "),
        "cover": song.get("album").and_then(|value| value.get("picUrl")).or_else(|| song.get("al").and_then(|value| value.get("picUrl"))).and_then(Value::as_str).unwrap_or(""),
        "duration": duration,
        "quality": 0
    }))
}

/// 解析为可播放的音频直链。
pub fn resolve_audio(id: &str, source: &str) -> Result<Value, String> {
    if source == "netease" {
        return resolve_netease(id);
    }
    let bvid = id.trim();
    if !bvid.starts_with("BV")
        || !bvid
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric())
        || bvid.len() < 10
    {
        return Err(String::from("无效的 BV 号"));
    }
    let view = api_get(&format!(
        "https://api.bilibili.com/x/web-interface/view?bvid={bvid}"
    ))?;
    if view.get("code").and_then(Value::as_i64) != Some(0) {
        return Err(view
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("无法读取视频信息")
            .to_string());
    }
    let body = view.get("data").cloned().unwrap_or(Value::Null);
    let cid = body.get("cid").and_then(Value::as_u64).unwrap_or(0);
    let title = body.get("title").and_then(Value::as_str).unwrap_or("");
    let author = body
        .get("owner")
        .and_then(|value| value.get("name"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let cover = body.get("pic").and_then(Value::as_str).unwrap_or("");
    let duration = body.get("duration").and_then(Value::as_u64).unwrap_or(0);

    let play = api_get(&format!(
        "https://api.bilibili.com/x/player/playurl?bvid={bvid}&cid={cid}&fnval=16&fourk=1&platform=pc"
    ))?;
    if play.get("code").and_then(Value::as_i64) != Some(0) {
        return Err(play
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("无法解析音频流")
            .to_string());
    }
    let data = play.get("data").cloned().unwrap_or(Value::Null);
    let mut audios = data
        .get("dash")
        .and_then(|value| value.get("audio"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if audios.is_empty() {
        let durl = data
            .get("durl")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let Some(first) = durl.first() else {
            return Err(String::from("这个视频没有可用的音频流"));
        };
        return Ok(json!({
            "id": bvid,
            "source": "bilibili",
            "url": first.get("url").and_then(Value::as_str).unwrap_or(""),
            "backupUrls": first.get("backup_url").cloned().unwrap_or(Value::Array(Vec::new())),
            "title": title,
            "author": author,
            "cover": cover,
            "duration": duration
        }));
    }
    audios.sort_by_key(|item| {
        std::cmp::Reverse(item.get("bandwidth").and_then(Value::as_u64).unwrap_or(0))
    });
    let best = audios.first().cloned().unwrap_or(Value::Null);
    let url = best
        .get("baseUrl")
        .or_else(|| best.get("base_url"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Ok(json!({
        "id": bvid,
        "source": "bilibili",
        "url": url,
        "backupUrls": best.get("backupUrl").or_else(|| best.get("backup_url")).cloned().unwrap_or(Value::Array(Vec::new())),
        "title": title,
        "author": author,
        "cover": cover,
        "duration": duration,
        "quality": best.get("id").cloned().unwrap_or(Value::Null)
    }))
}
