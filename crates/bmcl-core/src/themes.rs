//! 主题预设：只覆盖配色变量，不碰核心样式。

use serde_json::{json, Value};

const PRESETS: &[(&str, &str, bool, [&str; 12])] = &[
    (
        "default",
        "默认（PCL 白蓝）",
        false,
        [
            "#fbfbfb", "#eaf2fe", "#e0eafd", "#ffffff", "#f7fafd", "#dde6f0", "#343d4a", "#737373",
            "#1370f3", "#0b5bcb", "#e0eafd", "#1370f3",
        ],
    ),
    (
        "midnight",
        "午夜黑",
        true,
        [
            "#0f1115", "#151922", "#1b2130", "#171b24", "#1d222d", "#2a3040", "#e6e9ef", "#9aa3b2",
            "#6c8cff", "#4f6ef7", "#1e2740", "#202637",
        ],
    ),
    (
        "ocean",
        "深海蓝",
        false,
        [
            "#eef6fb", "#dff0fa", "#cfe7f6", "#ffffff", "#f2f9fe", "#cfe1ee", "#22384a", "#5f7688",
            "#0f8bb8", "#0a6d92", "#d8eefb", "#0f9ec9",
        ],
    ),
    (
        "sakura",
        "樱花粉",
        false,
        [
            "#fff7fa", "#ffeaf2", "#ffdce8", "#ffffff", "#fff5f8", "#f5d5e2", "#4a2f3a", "#8a6d79",
            "#e05a8a", "#c23f6d", "#ffe1ec", "#f07ba3",
        ],
    ),
    (
        "forest",
        "森野绿",
        false,
        [
            "#f4faf4", "#e6f4e6", "#d6ecd6", "#ffffff", "#f3faf3", "#d3e6d3", "#2c4130", "#647a68",
            "#2f8f4e", "#226e3b", "#dff0e3", "#3fa862",
        ],
    ),
];

fn vars(colors: [&str; 12], title_to: &str) -> Value {
    json!({
        "bg": colors[0],
        "side": colors[1],
        "side2": colors[2],
        "card": colors[3],
        "card2": colors[4],
        "line": colors[5],
        "text": colors[6],
        "muted": colors[7],
        "accent": colors[8],
        "accentStrong": colors[9],
        "accentSoft": colors[10],
        "titleFrom": colors[11],
        "titleTo": title_to
    })
}

pub fn list() -> Vec<Value> {
    PRESETS
        .iter()
        .map(|(key, label, dark, colors)| {
            let title_to = match *key {
                "midnight" => "#151a24",
                "ocean" => "#086a90",
                "sakura" => "#d24d7c",
                "forest" => "#237a42",
                _ => "#0b5bcb",
            };
            json!({
                "key": key,
                "label": label,
                "dark": dark,
                "vars": vars(*colors, title_to)
            })
        })
        .collect()
}

pub fn resolve(preset: &str, custom: &Value) -> Value {
    if preset == "custom" {
        let pick = |key: &str, fallback: &str| {
            custom
                .get(key)
                .and_then(Value::as_str)
                .filter(|text| text.starts_with('#'))
                .unwrap_or(fallback)
                .to_string()
        };
        return json!({
            "label": "自定义",
            "dark": false,
            "vars": {
                "bg": pick("bg", "#fbfbfb"),
                "side": pick("bg", "#fbfbfb"),
                "side2": pick("card", "#ffffff"),
                "card": pick("card", "#ffffff"),
                "card2": pick("card", "#ffffff"),
                "line": pick("muted", "#737373"),
                "text": pick("text", "#343d4a"),
                "muted": pick("muted", "#737373"),
                "accent": pick("accent", "#1370f3"),
                "accentStrong": pick("accent", "#1370f3"),
                "accentSoft": pick("card", "#ffffff"),
                "titleFrom": pick("titleFrom", "#1370f3"),
                "titleTo": pick("titleTo", "#0b5bcb")
            }
        });
    }
    list()
        .into_iter()
        .find(|item| item.get("key").and_then(Value::as_str) == Some(preset))
        .unwrap_or_else(|| {
            let item = &PRESETS[0];
            json!({
                "label": item.1,
                "dark": item.2,
                "vars": vars(item.3, "#0b5bcb")
            })
        })
}
