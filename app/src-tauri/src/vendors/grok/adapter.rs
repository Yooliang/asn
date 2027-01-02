use crate::quota_readers::ReadWindows;
use crate::vendor_adapter::{CompactionSign, Menu, ModelList, ModelRows, Resting, VendorAdapter};
use serde_json::Value;
use std::path::Path;

pub mod menu;
pub mod screen;

pub struct Grok;

impl VendorAdapter for Grok {
    #[cfg(test)]
    fn id(&self) -> &'static str {
        "grok"
    }

    fn label(&self) -> &'static str {
        "Grok"
    }

    fn program(&self) -> &'static str {
        "grok"
    }

    fn launch_key(&self) -> &'static str {
        "grok"
    }

    fn in_asn_terminal(&self) -> bool {
        true
    }

    fn remote_background(&self) -> bool {
        true
    }

    fn resting(&self, screen: &str) -> Option<Resting> {
        Some(if screen::processing(screen) { Resting::Working } else { screen::input_box(screen) })
    }

    fn menu(&self, screen: &str) -> Option<Menu> {
        menu::read(screen)
    }

    fn compaction_sign(&self) -> CompactionSign {
        CompactionSign::Said
    }

    fn quota_in_use(&self, home: &Path, read: &ReadWindows) -> Option<Vec<Value>> {
        read.get("grok")?.get(&crate::grok_accounts::current_login(&crate::grok_accounts::grok_home_in(home))?.email).cloned()
    }

    fn model_list(&self) -> ModelList {
        ModelList { args: &["models"], with_stderr: true }
    }

    fn model_rows(&self, listed: &str) -> Result<ModelRows, String> {
        let lines = listed.lines().map(str::trim).skip_while(|l| !l.to_lowercase().starts_with("available models"));
        Ok(lines.filter_map(|l| l.strip_prefix(['*', '-', '•'])?.split_whitespace().next()).map(|id| (id.to_string(), id.to_string())).collect())
    }
}
