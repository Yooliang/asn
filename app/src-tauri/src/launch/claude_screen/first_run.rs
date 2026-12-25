use super::*;

pub const FIRST_RUN_BUTTON: &str = "繼續";

const THEME_HEAD: &str = "Let's get started.";
const THEME_TITLE: &str = "Choose the text style that looks best with your terminal";
const THEME_FOOTER: &str = "enter to continue";
const NOTES_HEAD: &str = "Security notes:";
const NOTES_END: &str = "Press Enter to continue";
const CHECKED: char = '✔';

#[derive(Debug, PartialEq, Eq)]
pub(super) enum FirstRun {
    Theme(String),
    Notes(String),
}

fn theme(lines: &[&str]) -> Option<FirstRun> {
    let title = lines.iter().rposition(|l| l.trim() == THEME_TITLE)?;
    if !lines[..title].iter().any(|l| l.trim() == THEME_HEAD) && !lines.last()?.contains(THEME_FOOTER) {
        return None;
    }
    let rows = &lines[title..];
    let mut picked = rows.iter().filter_map(|l| l.trim_start().strip_prefix(CURSOR));
    let label = picked.next()?.trim().trim_start_matches(CHECKED).trim();
    (picked.next().is_none() && !label.is_empty()).then(|| FirstRun::Theme(label.to_string()))
}

fn notes(lines: &[&str]) -> Option<FirstRun> {
    if lines.last()?.trim() != NOTES_END {
        return None;
    }
    let head = lines.iter().rposition(|l| l.trim() == NOTES_HEAD)?;
    let kept: Vec<String> = lines[head..lines.len() - 1].iter().map(|l| clean_prompt_line(l)).collect();
    Some(FirstRun::Notes(kept.join("\n").trim().to_string()))
}

pub(super) fn first_run(text: &str) -> Option<FirstRun> {
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    let end = lines.iter().rposition(|l| !l.trim().is_empty())? + 1;
    let lines = &lines[..end];
    if lines.iter().any(|l| l.trim_start().starts_with(['●', '⎿', '⏺'])) {
        return None;
    }
    theme(lines).or_else(|| notes(lines))
}

pub(super) fn first_run_text(page: &FirstRun) -> String {
    match page {
        FirstRun::Theme(label) => format!("這台電腦第一次用 Claude Code，先選畫面的顏色。\n按「{FIRST_RUN_BUTTON}」就用「{}」，之後可以在它的終端打 /theme 換。", strip_unsafe(label)),
        FirstRun::Notes(notes) => format!("這台電腦第一次用 Claude Code，看完它的安全說明再按「{FIRST_RUN_BUTTON}」。\n\n{notes}"),
    }
}
