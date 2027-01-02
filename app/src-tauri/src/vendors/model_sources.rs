use super::{Vendor, VendorModels};
use crate::vendor_adapter::ModelList;
use std::ffi::OsString;
use std::future::Future;
use std::pin::Pin;

#[path = "claude/claude_models.rs"]
mod claude;
#[path = "codex/codex_models.rs"]
mod codex;
#[path = "gemini/agy_models.rs"]
mod agy;

type Answer = Pin<Box<dyn Future<Output = VendorModels> + Send>>;

pub enum Reads {
    Never,
    Command { ask: fn() -> ModelList, env: fn(&[(OsString, OsString)]) -> Vec<(String, String)> },
    Itself(fn(bool) -> Answer),
}

pub enum Remote {
    No,
    Arg(fn() -> bool),
    Listed { profile: &'static str, label: &'static str },
}

pub struct ModelSource {
    pub vendor: Vendor,
    pub id: &'static str,
    pub program: &'static str,
    pub reads: Reads,
    pub from_text: fn(&str) -> VendorModels,
    pub report_max: Option<usize>,
    pub slow_to_ask: bool,
    pub on: fn() -> bool,
    pub remote: Remote,
}

pub const SOURCES: [&ModelSource; Vendor::ALL.len()] = [
    &claude::SOURCE,
    &codex::SOURCE,
    &agy::SOURCE,
    &crate::grok_models::SOURCE,
    &crate::minimax_models::SOURCE,
    &crate::muse_models::SOURCE,
    &crate::pi_model_parse::SOURCE,
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _9545_每一家登記的就是它自己() {
        assert_eq!(SOURCES.map(|s| s.vendor), Vendor::ALL);
        assert_eq!(Vendor::ALL.map(|v| v.source().vendor), Vendor::ALL);
        assert_eq!(SOURCES.map(|s| (s.from_text)("").vendor), SOURCES.map(|s| s.id.to_string()));
    }
}
