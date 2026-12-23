use plugin_action::Request;
use serde_json::{Value, json};

fn main() {
    plugin_action::run(copy);
}

fn copy(req: &Request) -> Result<Value, &'static str> {
    let paths: Vec<_> = req
        .entries
        .iter()
        .map(|e| e.path.replace('\\', "/"))
        .collect();
    let n = paths.len();
    let zh = req.zh();
    let (text, message) = match req.action_id.as_str() {
        "copy-posix" => {
            let quote = match req.settings["quoteStyle"].as_str() {
                Some("double") => "\"",
                Some("single") => "'",
                _ => "",
            };
            (
                paths
                    .iter()
                    .map(|p| format!("{quote}{p}{quote}"))
                    .collect::<Vec<_>>()
                    .join("\n"),
                if zh {
                    format!("已复制 {n} 条 POSIX 路径。")
                } else {
                    format!("Copied {n} POSIX path(s).")
                },
            )
        }
        "copy-json-array" => (
            serde_json::to_string_pretty(&paths).unwrap(),
            if zh {
                format!("已复制 {n} 条路径的 JSON 数组。")
            } else {
                format!("Copied JSON array of {n} path(s).")
            },
        ),
        "copy-markdown-list" => (
            req.entries
                .iter()
                .zip(paths)
                .map(|(e, p)| format!("- `{}` ({p})", e.name))
                .collect::<Vec<_>>()
                .join("\n"),
            if zh {
                format!("已复制 {n} 项的 Markdown 清单。")
            } else {
                format!("Copied Markdown list for {n} item(s).")
            },
        ),
        _ => return Err("Unknown path action"),
    };
    Ok(json!({"clipboardText":text,"message":message}))
}

#[test]
fn formats_paths() {
    for (id, expected) in [
        ("copy-posix", "'C:/a'"),
        ("copy-json-array", "[\n  \"C:/a\"\n]"),
        ("copy-markdown-list", "- `a` (C:/a)"),
    ] {
        let request = serde_json::from_value(json!({"actionId":id,"entries":[{"path":"C:\\a","name":"a","isDir":false}],"settings":{"quoteStyle":"single"}})).unwrap();
        assert_eq!(copy(&request).unwrap()["clipboardText"], expected);
    }
}
