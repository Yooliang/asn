use crate::vendor_agy::Agy;
use crate::vendor_grok::Grok;

pub struct ChannelStart<'a> {
    pub before: &'a [String],
    pub model: &'a str,
    pub session_id: &'a str,
    pub full_access: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Resting {
    Working,
    Ready,
    Typing,
    Unsure,
}

pub trait VendorAdapter: Sync {
    #[cfg(test)]
    fn id(&self) -> &'static str;
    fn label(&self) -> &'static str;
    fn program(&self) -> &'static str;
    fn launch_key(&self) -> &'static str;
    fn in_asn_terminal(&self) -> bool;
    fn terminal_keeps_exit(&self) -> bool;
    fn terminal_args(&self, offered: &dyn Fn() -> Vec<String>) -> Vec<String>;
    fn remote_background(&self) -> bool;
    fn resting(&self, _screen: &str) -> Option<Resting> {
        None
    }
    fn channel_args(&self, start: &ChannelStart) -> Vec<String> {
        start.before.to_vec()
    }
    fn model_rows<'a>(&self, listed: &'a str) -> Vec<(&'a str, &'a str)>;
}

pub const ADAPTERS: [&dyn VendorAdapter; 2] = [&Agy, &Grok];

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
