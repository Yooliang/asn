use super::pi_args::{plan_with, Flags};

const GROK: Flags = Flags {
    carried: &[&["--permission-mode"]],
    replaced: &["-r", "--resume", "-c", "--continue", "-s", "--session-id", "--fork-session", "--cwd", "-m", "--model", "--effort", "--reasoning-effort"],
    equals: true,
    value_ok: strict_mode,
};

pub fn strict_mode(mode: &str) -> bool {
    matches!(mode, "default" | "plan")
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Carried {
    pub mode: Option<String>,
    pub dropped: Vec<String>,
}

pub fn plan(run_args: &[String]) -> Carried {
    let r = plan_with(&GROK, run_args, &[]);
    Carried { mode: r.keep.last().cloned(), dropped: r.dropped }
}

#[cfg(test)]
mod tests;
