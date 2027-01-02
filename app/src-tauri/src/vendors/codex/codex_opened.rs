use super::is_string_form;
use crate::bridge::engines::codex::ENGINE_ID;
use crate::bridge::procscan;
use crate::bridge::roster::valid_sid;
use crate::launch::switch;

#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct CodexWindow {
    pub thread: Option<String>,
}

fn words_of(argv: &[String]) -> Vec<String> {
    let Some((command, args)) = argv.split_first() else { return Vec::new() };
    if is_string_form(command, args) {
        let program = switch::first_command(&args[1]).unwrap_or_default();
        let rest = args[1].split_whitespace().skip(1).map(|w| w.trim_matches('\'').to_string());
        return std::iter::once(program).chain(rest).collect();
    }
    let through_cmd = switch::exe_stem(command) == "cmd" && args.first().is_some_and(|a| a.eq_ignore_ascii_case("/c"));
    argv[if through_cmd { 2 } else { 0 }..].to_vec()
}

pub(crate) fn codex_window(argv: &[String]) -> Option<CodexWindow> {
    let words = words_of(argv);
    let program = words.first()?;
    (procscan::engine_of_process(program, &words) == Some(ENGINE_ID)).then_some(())?;
    let at = words.iter().rposition(|w| w == "resume");
    let thread = at.and_then(|i| words.get(i + 1)).filter(|id| !id.starts_with('-') && valid_sid(id)).cloned();
    Some(CodexWindow { thread })
}

#[cfg(test)]
#[path = "codex_opened_tests.rs"]
mod tests;
