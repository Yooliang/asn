use crate::vendor_agy::Agy;

pub struct ChannelStart<'a> {
    pub before: &'a [String],
    pub model: &'a str,
    pub session_id: &'a str,
    pub full_access: bool,
}

pub trait VendorAdapter: Sync {
    #[cfg(test)]
    fn id(&self) -> &'static str;
    fn program(&self) -> &'static str;
    fn launch_key(&self) -> &'static str;
    fn in_asn_terminal(&self) -> bool;
    fn terminal_args(&self, offered: Vec<String>) -> Vec<String>;
    fn terminal_model(&self, model: &str) -> Vec<String>;
    fn remote_background(&self) -> bool;
    fn channel_args(&self, start: &ChannelStart) -> Vec<String>;
    fn model_rows<'a>(&self, listed: &'a str) -> Vec<(&'a str, &'a str)>;
}

pub const ADAPTERS: [&dyn VendorAdapter; 1] = [&Agy];

pub fn by_program(program: &str) -> Option<&'static dyn VendorAdapter> {
    ADAPTERS.into_iter().find(|a| a.program() == program)
}

pub fn by_launch_key(key: &str) -> Option<&'static dyn VendorAdapter> {
    ADAPTERS.into_iter().find(|a| a.launch_key() == key)
}

pub fn for_asn_terminal(program: &str) -> Option<&'static dyn VendorAdapter> {
    by_program(program).filter(|a| a.in_asn_terminal())
}
