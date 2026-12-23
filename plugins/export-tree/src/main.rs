use plugin_action::Request;
use serde_json::{Value, json};

fn main() {
    plugin_action::run(export);
}

fn export(req: &Request) -> Result<Value, &'static str> {
    let md = match req.action_id.as_str() {
        "copy-markdown-tree" => true,
        "copy-ascii-tree" => false,
        _ => return Err("Unknown tree format"),
    };
    let root = &req
        .entries
        .first()
        .filter(|e| e.is_dir)
        .ok_or("Expected a folder")?
        .name;
    let mut lines = vec![if md {
        format!("- **{root}/**")
    } else {
        format!("{root}/")
    }];
    let mut prefixes = Vec::new();
    for item in &req.children {
        if !(1..=8).contains(&item.depth) {
            return Err("Invalid tree depth");
        }
        let name = &item.name;
        if md {
            let label = if item.is_dir {
                format!("**{name}/**")
            } else {
                name.clone()
            };
            lines.push(format!("{}- {label}", "  ".repeat(item.depth)));
        } else {
            prefixes.truncate(item.depth - 1);
            let branch = if item.last {
                "└── "
            } else {
                "├── "
            };
            let suffix = if item.is_dir { "/" } else { "" };
            lines.push(format!("{}{branch}{name}{suffix}", prefixes.concat()));
            prefixes.push(if item.last { "    " } else { "│   " });
        }
    }
    let n = req.children.len();
    if req.truncated {
        lines.push(if md { "  - ..." } else { "└── ..." }.into());
    }
    let fmt = if md { "Markdown" } else { "ASCII" };
    let message = if req.zh() {
        format!(
            "已复制 {fmt} 目录树（{n} 项）{}",
            if req.truncated {
                "（已达上限截断）"
            } else {
                ""
            }
        )
    } else {
        format!(
            "Copied {fmt} directory tree ({n} item(s)){}.",
            if req.truncated { " (truncated)" } else { "" }
        )
    };
    Ok(json!({"clipboardText":lines.join("\n"),"message":message}))
}

#[test]
fn nested_directory_formats() {
    let mut req:Request = serde_json::from_value(json!({"actionId":"copy-ascii-tree","entries":[{"isDir":true,"name":"a"}],
        "children":[{"name":"b","isDir":true,"depth":1,"last":true},{"name":"c","isDir":false,"depth":2,"last":true}]})).unwrap();
    assert_eq!(
        export(&req).unwrap()["clipboardText"],
        "a/\n└── b/\n    └── c"
    );
    req.action_id = "copy-markdown-tree".into();
    assert_eq!(
        export(&req).unwrap()["clipboardText"],
        "- **a/**\n  - **b/**\n    - c"
    );
}
