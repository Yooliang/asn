use super::pi_args::{plan_with, Flags};

const GROK: Flags = Flags {
    carried: &[&["--model", "-m"]],
    replaced: &["-r", "--resume", "-c", "--continue", "-s", "--session-id", "--fork-session", "--cwd"],
    equals: true,
    value_ok: crate::model_id::valid_model_id,
};

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Carried {
    pub model: Option<String>,
    pub dropped: Vec<String>,
}

pub fn plan(run_args: &[String]) -> Carried {
    let r = plan_with(&GROK, run_args, &[]);
    Carried { model: r.keep.last().cloned(), dropped: r.dropped }
}

#[cfg(test)]
mod tests;
