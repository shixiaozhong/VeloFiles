//! One JSON request per isolated action. The host owns all side effects.
use serde::Deserialize;
use serde_json::{Value, json};
use std::io;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub action_id: String,
    pub entries: Vec<Entry>,
    #[serde(default)]
    pub settings: Value,
    #[serde(default)]
    locale: String,
    #[serde(default)]
    pub clipboard_text: String,
    #[serde(default)]
    pub children: Vec<Node>,
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub is_dir: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub name: String,
    pub is_dir: bool,
    pub depth: usize,
    pub last: bool,
}

impl Request {
    pub fn zh(&self) -> bool {
        self.locale.to_ascii_lowercase().starts_with("zh")
    }
}

pub fn run(action: fn(&Request) -> Result<Value, &'static str>) {
    let result = serde_json::from_reader(io::stdin().lock())
        .map_err(|_| "Invalid action request")
        .and_then(|request| action(&request))
        .unwrap_or_else(|error| json!({"ok":false, "error":error}));
    println!("{result}");
}
