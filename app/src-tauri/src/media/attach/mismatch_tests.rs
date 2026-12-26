use super::*;
use serde_json::{Value, json};

#[test]
fn 內容對不上_加密碼的檔與_utf16_文字檔說清楚原因_跟畫面同一份例子() {
    let v: Value = serde_json::from_str(include_str!("../../../../../shared/test-vectors/attach-mismatch.json")).unwrap();
    for c in v["cases"].as_array().unwrap() {
        let (name, hex) = (c["name"].as_str().unwrap(), c["hex"].as_str().unwrap());
        let bytes: Vec<u8> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
        assert_eq!(parse_photo(&json!({ "kind": "file", "to_node": "W", "name": name, "data": STANDARD.encode(&bytes), "caption": "" })).unwrap_err(), c["text"].as_str().unwrap(), "{name}");
    }
}
