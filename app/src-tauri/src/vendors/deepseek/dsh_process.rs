use super::{ProcessMark, PLAIN};

pub const MARK: ProcessMark = ProcessMark { engine: "deepseek", shown: "deepseek", program: |stem| stem == "dsh", packages: &["/@deepseek-ai/dsh/"], no_terminal: |args| profile_of(args).is_some_and(|p| WITHOUT_TERMINAL.contains(&p)), ..PLAIN };

const WITHOUT_TERMINAL: &[&str] = &["web", "headless", "acp", "sdk", "sdk-minimal"];

fn profile_of(args: &[String]) -> Option<&str> {
    let first = args.first()?;
    if first == "--profile" {
        return args.get(1).map(String::as_str);
    }
    Some(first.strip_prefix("--profile=").unwrap_or(first))
}
