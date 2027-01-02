use crate::quota_readers::ReadWindows;
use crate::vendor_agy::Agy;
use crate::vendor_codex::Codex;
use crate::vendor_grok::Grok;
use crate::vendor_minimax::MiniMax;
use serde_json::Value;
use std::path::Path;

pub struct ChannelStart<'a> {
    pub before: &'a [String],
    pub model: &'a str,
    pub session_id: &'a str,
    pub full_access: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModelList {
    pub args: &'static [&'static str],
    pub with_stderr: bool,
}

pub type ModelRows = Vec<(String, String)>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Resting {
    Working,
    Ready,
    Typing,
    Unsure,
}

pub struct Menu {
    pub text: String,
    pub options: Vec<(char, String)>,
    pub cursor: u32,
}

pub struct Refused {
    pub spent: bool,
    pub told: String,
}

pub const ENTER: char = '\r';
pub const SHOWN_CHARS: usize = 500;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CompactionSign {
    #[default]
    Unknown,
    Said,
    UsageFell,
}

pub trait VendorAdapter: Sync {
    #[cfg(test)]
    fn id(&self) -> &'static str;
    fn label(&self) -> &'static str;
    fn program(&self) -> &'static str;
    fn launch_key(&self) -> &'static str;
    fn in_asn_terminal(&self) -> bool;
    fn terminal_keeps_exit(&self) -> bool {
        false
    }
    fn terminal_args(&self, _offered: &dyn Fn() -> Vec<String>) -> Vec<String> {
        vec![]
    }
    fn remote_background(&self) -> bool;
    fn resting(&self, _screen: &str) -> Option<Resting> {
        None
    }
    fn menu(&self, _screen: &str) -> Option<Menu> {
        None
    }
    fn refused(&self, _who: &str, _error: &str, _now_ms: i64) -> Option<Refused> {
        None
    }
    fn compaction_sign(&self) -> CompactionSign {
        CompactionSign::Unknown
    }
    fn quota_in_use<'a>(&self, _home: &Path, _read: &'a ReadWindows) -> Option<&'a Vec<Value>> {
        None
    }
    fn channel_args(&self, start: &ChannelStart) -> Vec<String> {
        start.before.to_vec()
    }
    fn model_list(&self) -> ModelList {
        ModelList { args: &[], with_stderr: false }
    }
    fn model_rows(&self, _listed: &str) -> Result<ModelRows, String> {
        Err(format!("{} has no command that lists models", self.program()))
    }
}

pub const ADAPTERS: [&dyn VendorAdapter; 4] = [&Codex, &Agy, &Grok, &MiniMax];

pub fn by_program(program: &str) -> Option<&'static dyn VendorAdapter> {
    ADAPTERS.into_iter().find(|a| a.program() == program)
}

pub fn by_launch_key(key: &str) -> Option<&'static dyn VendorAdapter> {
    ADAPTERS.into_iter().find(|a| a.launch_key() == key)
}

pub fn for_asn_terminal(program: &str) -> Option<&'static dyn VendorAdapter> {
    by_program(program).filter(|a| a.in_asn_terminal())
}

pub fn asn_terminal_id(v: &dyn VendorAdapter) -> String {
    format!("{}-term", v.launch_key())
}

pub fn by_asn_terminal_id(id: &str) -> Option<&'static dyn VendorAdapter> {
    ADAPTERS.into_iter().find(|a| a.in_asn_terminal() && asn_terminal_id(*a) == id)
}
