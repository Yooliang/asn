use super::{ProcessMark, PLAIN};

pub const MARK: ProcessMark = ProcessMark { engine: "claude", shown: "claude", program: |stem| stem == "claude", packages: &["/@anthropic-ai/claude-code/", "/claude-code/"], listed: prints_and_quits, ..PLAIN };

fn prints_and_quits(args: &[String]) -> bool {
    args.iter().any(|a| a == "-p" || a == "--print" || a.starts_with("--print="))
}
