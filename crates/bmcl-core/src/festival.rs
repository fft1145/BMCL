//! 节日彩蛋：愚人节与春节。只做界面层面的装饰，不改动任何游戏文件。

use chrono::{Datelike, Local, NaiveDate};
use serde_json::{json, Value};

const SPRING_FESTIVAL: &[&str] = &[
    "2023-01-22",
    "2024-02-10",
    "2025-01-29",
    "2026-02-17",
    "2027-02-06",
    "2028-01-26",
    "2029-02-13",
    "2030-02-03",
    "2031-01-23",
    "2032-02-11",
    "2033-01-31",
    "2034-02-19",
    "2035-02-08",
    "2036-01-28",
    "2037-02-15",
];

const GREETINGS: &[&str] = &[
    "新春快乐，愿红石永远不炸",
    "愿你今年的存档永不崩溃",
    "祝你挖到钻石，也挖到好运",
    "红灯笼高挂，方块世界也要热闹",
    "除夕夜，先备份存档再吃饺子",
    "愿你每一次落地，脚下都刚好有水",
    "新春吉庆，愿苦力怕离你远远的",
    "祝你今年附魔全是神级词条",
    "愿末影龙也给你让一条路",
    "灯笼亮起，愿你在服务器里被温柔对待",
    "愿你的帧数稳，延迟低，队友不坑",
    "新年第一镐，挖到的都是远古残骸",
];

const APRIL_BUGS: &[(&str, &str)] = &[
    ("jitter", "按钮好像挪了一下"),
    ("navSwap", "导航文字短暂串门"),
    ("avatarFlip", "头像被悄悄照了镜子"),
    ("versionSuffix", "版本号多了个小尾巴"),
    ("toast", "弹出一句没头没尾的话"),
    ("titleGlitch", "标题栏闪了一下"),
    ("progressTwist", "进度文字自己改了台词"),
    ("cursorGhost", "鼠标旁边多了个影子"),
];

const APRIL_TOASTS: &[&str] = &[
    "刚才那个按钮是不是动了一下？",
    "你的鼠标没有坏，真的。",
    "别慌，只是愚人节。",
    "今天所有 bug 都是特意的。",
    "这个提示没有含义，就像今天。",
    "如果哪里不对，明天就对了。",
];

const TRIBUTE: &str = "81192，请你返航 · 犯我中华者，虽远必诛";
const MARTYR: &str = "王伟烈士";
const SPRING_VIDEO: &str = "https://search.bilibili.com/all?keyword=%E6%8B%9C%E5%B9%B4%E7%A5%AD";

fn chinese_locale(locale: &str) -> bool {
    let lower = locale.to_lowercase();
    lower == "zh" || lower.starts_with("zh-") || lower.starts_with("zh_")
}

struct SpringWindow {
    start: NaiveDate,
    end: NaiveDate,
    first_day: NaiveDate,
    day: i64,
}

fn spring_window(date: NaiveDate) -> Option<SpringWindow> {
    for offset in [-1i32, 0, 1] {
        let year = date.year() + offset;
        let Some(entry) = SPRING_FESTIVAL
            .iter()
            .find(|item| item.starts_with(&year.to_string()))
        else {
            continue;
        };
        let first_day = NaiveDate::parse_from_str(entry, "%Y-%m-%d").ok()?;
        let start = first_day - chrono::Duration::days(1);
        let end = first_day + chrono::Duration::days(14);
        let day = (date - start).num_days();
        if (0..=15).contains(&day) {
            return Some(SpringWindow {
                start,
                end,
                first_day,
                day,
            });
        }
    }
    None
}

fn fmt(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

fn inactive(mode: &str, date: NaiveDate, spring: Option<&SpringWindow>, reason: &str) -> Value {
    json!({
        "id": "",
        "active": false,
        "mode": mode,
        "name": "",
        "greeting": "",
        "greetings": Vec::<String>::new(),
        "bugs": Vec::<String>::new(),
        "toasts": Vec::<String>::new(),
        "tribute": "",
        "martyr": "",
        "videoUrl": "",
        "reason": reason,
        "locale": "",
        "date": fmt(date),
        "springWindow": spring.map(|window| json!({ "start": fmt(window.start), "end": fmt(window.end) }))
    })
}

/// 解析当前应展示的节日。mode: auto | april | spring | off
pub fn resolve(mode: &str, locale: &str) -> Value {
    let now = Local::now().naive_local().date();
    let setting = match mode {
        "april" | "spring" | "off" | "auto" => mode,
        _ => "auto",
    };
    let spring = spring_window(now);
    let april = now.month() == 4 && now.day() == 1;

    let mut id = "";
    if setting == "april" {
        id = "april";
    } else if setting == "spring" {
        id = "spring";
    } else if setting == "auto" {
        if !locale.is_empty() && !chinese_locale(locale) {
            return inactive(setting, now, spring.as_ref(), "region");
        }
        if spring.is_some() {
            id = "spring";
        } else if april {
            id = "april";
        }
    }

    if id.is_empty() {
        return inactive(setting, now, spring.as_ref(), "");
    }

    if id == "april" {
        return json!({
            "id": "april",
            "active": true,
            "mode": setting,
            "name": "愚人节",
            "greeting": "今天的一切都可能是假的，除了这个提示。",
            "greetings": APRIL_TOASTS,
            "bugs": APRIL_BUGS.iter().map(|(key, _)| *key).collect::<Vec<_>>(),
            "toasts": APRIL_TOASTS,
            "font": "wang",
            "tribute": TRIBUTE,
            "martyr": MARTYR,
            "videoUrl": "",
            "reason": "",
            "locale": locale,
            "date": fmt(now),
            "springWindow": Value::Null
        });
    }

    let day = spring.as_ref().map(|window| window.day).unwrap_or(0);
    let offset = ((day % GREETINGS.len() as i64) + GREETINGS.len() as i64) as usize % GREETINGS.len();
    let mut rotated: Vec<String> = GREETINGS[offset..]
        .iter()
        .chain(GREETINGS[..offset].iter())
        .map(|item| item.to_string())
        .collect();
    let greeting = rotated.first().cloned().unwrap_or_default();
    if rotated.is_empty() {
        rotated.push(greeting.clone());
    }
    json!({
        "id": "spring",
        "active": true,
        "mode": setting,
        "name": "春节",
        "greeting": greeting,
        "greetings": rotated,
        "bugs": Vec::<String>::new(),
        "toasts": Vec::<String>::new(),
        "tribute": "",
        "martyr": "",
        "videoUrl": SPRING_VIDEO,
        "reason": "",
        "locale": locale,
        "date": fmt(now),
        "springWindow": spring.as_ref().map(|window| json!({ "start": fmt(window.start), "end": fmt(window.end) })),
        "day": spring.as_ref().map(|window| window.day)
    })
}
