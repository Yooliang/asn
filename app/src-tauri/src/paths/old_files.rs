use crate::settings::atomic;
use serde::{Deserialize, Serialize};
use std::path::Path;

const FILE: &str = "old-files-owner.json";

#[derive(Serialize, Deserialize)]
struct Owner {
    node: String,
}

pub fn mine(relay_home: &Path, node: &str) -> bool {
    let file = relay_home.join(FILE);
    match std::fs::read_to_string(&file).map(|t| serde_json::from_str::<Owner>(&t)) {
        Ok(Ok(o)) => return o.node == node,
        Ok(Err(e)) => elog!("[ASN] {FILE} 看不懂，重新記成現在登入的人：{e}"),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => {
            elog!("[ASN] 讀不到 {FILE}，這次先不搬：{e}");
            return false;
        }
    }
    let text = serde_json::json!({ "node": node }).to_string();
    if let Err(e) = atomic::write(&file, text.as_bytes(), atomic::STATE) {
        elog!("[ASN] 記不下舊檔案是誰的：{e}");
    }
    true
}
