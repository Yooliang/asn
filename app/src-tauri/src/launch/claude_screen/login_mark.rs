use super::{classify, is_login_notice, ClaudeScreenKind, CURSOR};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Step {
    Error,
    Menu,
    Code,
    Done,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LoginMark {
    step: Step,
    said: String,
    errors: usize,
}

impl LoginMark {
    pub(crate) fn done(&self) -> bool {
        self.step == Step::Done
    }

    pub(crate) fn happened_after(&self, old: &LoginMark) -> bool {
        self.step != old.step || self.said != old.said || self.errors > old.errors
    }
}

fn is_prompt(line: &str) -> bool {
    line.trim_start().strip_prefix([CURSOR, '>']).is_some_and(|q| !q.trim().is_empty())
}

pub(crate) fn login_mark(text: &str) -> Option<LoginMark> {
    let seen = classify(text)?;
    let step = |step| Some(LoginMark { step, said: String::new(), errors: 0 });
    match seen.kind {
        ClaudeScreenKind::LoginCode => return step(Step::Code),
        ClaudeScreenKind::Login if !seen.options.is_empty() => return step(Step::Menu),
        ClaudeScreenKind::Login => {}
        _ => return None,
    }
    let lines: Vec<&str> = text.lines().collect();
    let last = (0..lines.len()).rev().find(|&i| is_login_notice(&lines, i))?;
    if lines[last + 1..].iter().any(|l| l.trim_start().strip_prefix('⎿').is_some_and(|r| r.trim_start().starts_with("Login successful"))) {
        return step(Step::Done);
    }
    let from = lines[..last].iter().rposition(|l| is_prompt(l)).unwrap_or(last);
    Some(LoginMark {
        step: Step::Error,
        said: lines[from..=last].iter().flat_map(|l| l.chars()).filter(|c| !c.is_whitespace()).collect(),
        errors: (0..lines.len()).filter(|&i| is_login_notice(&lines, i)).count(),
    })
}
