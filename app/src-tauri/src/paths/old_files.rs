use crate::settings::atomic;
use serde::Deserialize;
use std::path::Path;

const FILE: &str = "old-files-owner.json";

#[derive(Deserialize)]
struct Owner {
    node: String,
}

pub fn mine(relay_home: &Path, node: &str) -> Result<bool, String> {
    let file = relay_home.join(FILE);
    match std::fs::read_to_string(&file) {
        Ok(t) => return serde_json::from_str::<Owner>(&t).map(|o| o.node == node).map_err(|e| format!("{FILE} is not readable JSON: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("cannot read {FILE}: {e}")),
    }
    let text = serde_json::json!({ "node": node }).to_string();
    atomic::write(&file, text.as_bytes(), atomic::SETTINGS).map(|_| true).map_err(|e| format!("cannot write {FILE}: {e}"))
}
