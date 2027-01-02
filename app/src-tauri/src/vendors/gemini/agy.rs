use crate::quota_readers::ReadWindows;
use crate::vendor_adapter::{ChannelStart, ModelList, ModelRows, VendorAdapter};
use serde_json::Value;
use std::path::Path;

pub struct Agy;

impl VendorAdapter for Agy {
    #[cfg(test)]
    fn id(&self) -> &'static str {
        "gemini"
    }

    fn label(&self) -> &'static str {
        "Gemini"
    }

    fn program(&self) -> &'static str {
        "agy"
    }

    fn launch_key(&self) -> &'static str {
        "gemini"
    }

    fn in_asn_terminal(&self) -> bool {
        true
    }

    fn terminal_keeps_exit(&self) -> bool {
        true
    }

    fn terminal_args(&self, offered: &dyn Fn() -> Vec<String>) -> Vec<String> {
        let offered = offered();
        match offered.as_slice() {
            [flag, value] if flag == "--settings" && !value.trim().is_empty() => offered,
            _ => vec![],
        }
    }

    fn remote_background(&self) -> bool {
        true
    }

    fn quota_in_use(&self, home: &Path, _read: &ReadWindows) -> Option<Vec<Value>> {
        crate::gemini_quota::only_account_read(&crate::gemini_quota::load_all(home), crate::heartbeat::now_ms() as i64)
    }

    fn channel_args(&self, start: &ChannelStart) -> Vec<String> {
        let mut a = start.before.to_vec();
        a.extend(["--input-format", "stream-json", "--output-format", "stream-json"].map(String::from));
        if !start.model.is_empty() {
            a.extend(["--model".to_string(), start.model.to_string()]);
        }
        if !start.session_id.is_empty() {
            a.extend(["--conversation".to_string(), start.session_id.to_string()]);
        }
        if start.full_access {
            a.push("--dangerously-skip-permissions".into());
        }
        a
    }

    fn model_list(&self) -> ModelList {
        ModelList { args: &["models"], with_stderr: false }
    }

    fn model_rows(&self, listed: &str) -> Result<ModelRows, String> {
        let rows = listed.lines().filter_map(|line| line.split_once('\t'));
        Ok(rows.map(|(id, rest)| (id.trim().to_string(), rest.split('\t').next().unwrap_or("").to_string())).collect())
    }
}
