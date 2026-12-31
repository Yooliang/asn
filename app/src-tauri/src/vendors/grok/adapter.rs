use crate::vendor_adapter::{Resting, VendorAdapter};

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

    fn terminal_keeps_exit(&self) -> bool {
        false
    }

    fn terminal_args(&self, _offered: &dyn Fn() -> Vec<String>) -> Vec<String> {
        vec![]
    }

    fn remote_background(&self) -> bool {
        true
    }

    fn resting(&self, screen: &str) -> Option<Resting> {
        Some(if screen::processing(screen) { Resting::Working } else { screen::input_box(screen) })
    }

    fn model_rows<'a>(&self, listed: &'a str) -> Vec<(&'a str, &'a str)> {
        let lines = listed.lines().map(str::trim).skip_while(|l| !l.to_lowercase().starts_with("available models"));
        lines.filter_map(|l| l.strip_prefix(['*', '-', '•'])?.split_whitespace().next()).map(|id| (id, id)).collect()
    }
}
