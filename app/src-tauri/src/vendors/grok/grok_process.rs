use super::{ProcessMark, PLAIN};

pub const MARK: ProcessMark = ProcessMark { engine: "grok", shown: "grok", program: |stem| stem == "grok", no_terminal: asked_once, ..PLAIN };

fn asked_once(args: &[String]) -> bool {
    args.iter().any(|a| matches!(a.split('=').next(), Some("--single" | "--prompt-file" | "--prompt-json")))
}
