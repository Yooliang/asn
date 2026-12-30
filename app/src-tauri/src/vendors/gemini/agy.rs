use crate::vendor_adapter::{ChannelStart, VendorAdapter};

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

    fn terminal_model_flag(&self) -> Option<&'static str> {
        Some("--model")
    }

    fn remote_background(&self) -> bool {
        true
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

    fn model_rows<'a>(&self, listed: &'a str) -> Vec<(&'a str, &'a str)> {
        listed.lines().filter_map(|line| line.split_once('\t')).map(|(id, rest)| (id.trim(), rest.split('\t').next().unwrap_or(""))).collect()
    }
}
