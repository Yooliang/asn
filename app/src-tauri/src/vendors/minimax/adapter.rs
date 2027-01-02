use crate::quota_readers::ReadWindows;
use crate::vendor_adapter::{CompactionSign, Menu, Refused, Resting, VendorAdapter};
use serde_json::Value;
use std::path::Path;

pub mod menu;
pub mod refused;
pub mod screen;

pub struct MiniMax;

impl VendorAdapter for MiniMax {
    #[cfg(test)]
    fn id(&self) -> &'static str {
        "minimax"
    }

    fn label(&self) -> &'static str {
        "MiniMax"
    }

    fn program(&self) -> &'static str {
        "mcode"
    }

    fn launch_key(&self) -> &'static str {
        "mcode"
    }

    fn in_asn_terminal(&self) -> bool {
        true
    }

    fn remote_background(&self) -> bool {
        true
    }

    fn resting(&self, screen: &str) -> Option<Resting> {
        Some(screen::resting(screen))
    }

    fn menu(&self, screen: &str) -> Option<Menu> {
        menu::read(screen)
    }

    fn refused(&self, who: &str, error: &str, now_ms: i64) -> Option<Refused> {
        refused::read(who, error, now_ms)
    }

    fn compaction_sign(&self) -> CompactionSign {
        CompactionSign::UsageFell
    }

    fn quota_in_use(&self, _home: &Path, read: &ReadWindows) -> Option<Vec<Value>> {
        let all = read.get("minimax")?;
        match crate::minimax_accounts::minimax_accounts_list().saved.into_iter().find(|a| a.current) {
            Some(now) => all.get(&now.email),
            None => all.values().next().filter(|_| all.len() == 1),
        }
        .cloned()
    }
}
