use plugin_action::Request;
use serde_json::{Value, json};

fn main() {
    plugin_action::run(wallpaper);
}

fn wallpaper(req: &Request) -> Result<Value, &'static str> {
    let entry = req.entries.first().ok_or("No selection")?;
    let name = &entry.name;
    let zh = req.zh();
    let (mode, message) = match (req.action_id.as_str(), entry.is_dir) {
        ("set-as-wallpaper", false) => (
            "image",
            if zh {
                format!("已将“{name}”设为窗口壁纸")
            } else {
                format!("Set “{name}” as window wallpaper")
            },
        ),
        ("use-folder-random", true) => {
            let count = req
                .children
                .iter()
                .filter(|e| {
                    !e.is_dir
                        && e.name.rsplit_once('.').is_some_and(|(_, ext)| {
                            matches!(
                                ext.to_ascii_lowercase().as_str(),
                                "png" | "jpg" | "jpeg" | "webp" | "bmp" | "gif" | "avif"
                            )
                        })
                })
                .count();
            if count == 0 {
                let msg = if zh {
                    format!("“{name}”中没有找到支持的图片文件")
                } else {
                    format!("No supported images found in “{name}”.")
                };
                return Ok(json!({"message":msg}));
            }
            (
                "folder",
                if zh {
                    format!("已启用“{name}”作为壁纸轮换目录（共 {count} 张图片）")
                } else {
                    format!("Enabled “{name}” for wallpaper rotation ({count} images)")
                },
            )
        }
        _ => return Err("Invalid wallpaper selection"),
    };
    Ok(json!({"wallpaperMode":mode,"message":message}))
}

#[test]
fn requires_supported_images_in_folder() {
    let mut req: Request = serde_json::from_value(
        json!({"actionId":"use-folder-random","entries":[{"isDir":true,"name":"pictures"}]}),
    )
    .unwrap();
    assert!(wallpaper(&req).unwrap()["wallpaperMode"].is_null());
    req.children =
        serde_json::from_value(json!([{"name":"a.JPG","isDir":false,"depth":1,"last":true}]))
            .unwrap();
    assert_eq!(wallpaper(&req).unwrap()["wallpaperMode"], "folder");
}
