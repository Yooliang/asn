use super::pi_args::{plan_with, Flags};

const MODES: [&str; 2] = ["default", "plan"];
const GROK: Flags = Flags {
    carried: &["--permission-mode"],
    replaced: &["-r", "--resume", "-c", "--continue", "-s", "--session-id", "--fork", "--fork-session", "--cwd", "-m", "--model", "--effort", "--reasoning-effort"],
    equals: true,
    value_ok: |v| MODES.contains(&v),
};

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Carried {
    pub mode: Option<&'static str>,
    pub dropped: Vec<String>,
}

pub fn plan(run_args: &[String]) -> Carried {
    let r = plan_with(&GROK, run_args, &[]);
    Carried { mode: r.keep.last().and_then(|v| MODES.into_iter().find(|m| m == v)), dropped: r.dropped }
}

#[cfg(test)]
#[path = "grok_args_tests.rs"]
mod tests;
