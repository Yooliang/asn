use super::*;

const MCP_ONE: &str = "New MCP server found in this project:";
const MCP_MANY: &str = "new MCP servers found in this project";
const API_KEY: &str = "Detected a custom API key in your environment";
const SETTINGS: &str = "Settings Error";
const ADD_DIR: &str = "Adding a new directory:";
const CONFIRM: &str = "enter to confirm";
const TICK: &str = "space to select";
const MCP_SKIP: &str = "Continue without using this MCP server";
const KEY_NO: &str = "No (recommended)";
const DIR_NO: &str = "No, start without it";
const KEY_LINE: &str = "ANTHROPIC_API_KEY:";

const CHOICES: [&[&str]; 4] = [
    &["Use this MCP server", "Use this and all future MCP servers in this project", MCP_SKIP],
    &["Yes", KEY_NO],
    &[DIR_NO, "Yes, add it"],
    &["Fix with Claude", "Exit and fix manually", "Continue without these settings"],
];

pub(super) const KEY_HIDDEN: &str = "ANTHROPIC_API_KEY：（不顯示，請到那台電腦上看）";
pub(super) const TICK_AT_TERMINAL: &str = "這一頁要逐項勾，請打開它的終端選。";

#[derive(Debug)]
pub(super) struct StartupAsk {
    pub options: Vec<ClaudeOption>,
    pub cursor: usize,
    pub text: String,
}

pub(in crate::launch) fn hidden_key_line(line: &str) -> Option<String> {
    line.trim_start().starts_with(KEY_LINE).then(|| format!("  {KEY_HIDDEN}"))
}

fn shown(line: &str) -> String {
    hidden_key_line(line).unwrap_or_else(|| hide_cursor(&clean_prompt_line(line)))
}

pub(super) fn startup_ask(text: &str) -> Option<StartupAsk> {
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    let end = lines.iter().rposition(|l| !l.trim().is_empty())?;
    let top = lines[..end].iter().rposition(|l| is_rule(l))? + 1;
    let page = &lines[top..end];
    let title = page.iter().find(|l| !l.trim().is_empty())?.trim();
    let footer = lines[end].trim();
    let many = title.strip_suffix(MCP_MANY).is_some_and(|n| n.trim().parse::<u32>().is_ok());
    let single = title.starts_with(MCP_ONE) || title == API_KEY || title == SETTINGS || title == ADD_DIR;
    if !(many && footer.starts_with(TICK) || single && footer.starts_with(CONFIRM)) {
        return None;
    }
    let mut kept: Vec<String> = page.iter().map(|l| shown(l)).collect();
    if many {
        kept.push(TICK_AT_TERMINAL.to_string());
    }
    let body = page.iter().rposition(|l| !l.trim().is_empty())? + 1;
    let known = parse_options(&page[..body]).filter(|m| CHOICES.iter().any(|c| m.options.iter().map(|o| o.label.as_str()).eq(c.iter().copied())));
    let (options, cursor) = known.map_or((Vec::new(), 0), |m| (m.options, m.cursor));
    Some(StartupAsk { options, cursor, text: kept.join("\n").trim().to_string() })
}

pub(super) fn startup_kind(label: &str) -> OptionKind {
    if label == MCP_SKIP || label == KEY_NO || label == DIR_NO {
        OptionKind::Deny
    } else {
        OptionKind::AllowAlways
    }
}
