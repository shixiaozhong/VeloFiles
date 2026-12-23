use plugin_action::Request;
use serde_json::{Value, json};

fn main() {
    plugin_action::run(number);
}

// Input is sorted by the host using its locale. Return only prefixes in selection order.
fn number(req: &Request) -> Result<Value, &'static str> {
    if req.action_id != "number-selected" {
        return Err("Unknown batch action");
    }
    let separator = req.settings["separator"].as_str().unwrap_or(" - ");
    if !matches!(separator, " - " | "_" | ". ") {
        return Err("Invalid separator");
    }
    let start = req.settings["startIndex"].as_f64().unwrap_or(1.0).max(0.) as u64;
    let width = start
        .checked_add(req.entries.len().saturating_sub(1) as u64)
        .ok_or("Number range too large")?
        .to_string()
        .len()
        .max(2);
    let prefixes: Vec<_> = (0..req.entries.len())
        .map(|i| format!("{:0width$}{separator}", start + i as u64))
        .collect();
    Ok(json!({"prefixes":prefixes}))
}

#[test]
fn numbering_crosses_width_boundary() {
    let req = serde_json::from_value(json!({"actionId":"number-selected",
        "entries":[{"name":"a","isDir":false},{"name":"b","isDir":true}],
        "settings":{"separator":"_","startIndex":99}}))
    .unwrap();
    assert_eq!(number(&req).unwrap()["prefixes"], json!(["099_", "100_"]));
}
