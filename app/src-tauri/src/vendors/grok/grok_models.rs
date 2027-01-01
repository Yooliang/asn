use crate::agent_tools::models::{collect, strip_bom, ModelEntry};
use crate::model_id::valid_model_id;
use crate::vendor_adapter::VendorAdapter;
use crate::vendor_grok::Grok;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GrokModels {
    #[cfg(test)]
    pub default: Option<String>,
    pub models: Vec<ModelEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GrokFail {
    NotLoggedIn,
    Unsupported,
    Unreadable(String),
}

const GROK_LOGGED_OUT: [&str; 5] = ["not authenticated", "not logged in", "not signed in", "unauthenticated", "log in to"];
const GROK_LOGGED_IN: [&str; 4] = ["logged in", "signed in", "authenticated", "api key"];
const GROK_NO_COMMAND: [&str; 5] = ["unrecognized subcommand", "unknown subcommand", "unknown command", "no such command", "wasn't expected"];

pub fn parse_grok(text: &str) -> Result<GrokModels, GrokFail> {
    let mut lines = strip_bom(text).lines().map(str::trim).filter(|l| !l.is_empty());
    let Some(first) = lines.next() else { return Err(GrokFail::Unreadable("沒有任何輸出".into())) };
    let head = first.to_lowercase();
    if GROK_NO_COMMAND.iter().any(|m| head.contains(m)) {
        return Err(GrokFail::Unsupported);
    }
    if GROK_LOGGED_OUT.iter().any(|m| head.contains(m)) {
        return Err(GrokFail::NotLoggedIn);
    }
    if !GROK_LOGGED_IN.iter().any(|m| head.contains(m)) {
        return Err(GrokFail::Unreadable(format!("第一行看不出登入狀態（{} 字）", first.chars().count())));
    }
    let (mut default, mut in_list) = (None, false);
    for line in lines {
        const DEFAULT_KEY: &str = "default model:";
        if let Some(rest) = line.get(..DEFAULT_KEY.len()).filter(|p| p.eq_ignore_ascii_case(DEFAULT_KEY)).map(|_| &line[DEFAULT_KEY.len()..]) {
            default = rest.split_whitespace().next().filter(|id| valid_model_id(id)).map(str::to_string).or(default);
            continue;
        }
        if line.to_lowercase().starts_with("available models") {
            in_list = true;
            continue;
        }
        let Some(mark) = line.chars().next().filter(|c| in_list && matches!(c, '*' | '-' | '•')) else { continue };
        let rest = line[mark.len_utf8()..].trim();
        let Some(id) = rest.split_whitespace().next() else { continue };
        if (mark == '*' || rest.contains("(default)")) && valid_model_id(id) {
            default = Some(id.to_string());
        }
    }
    let out = collect(Grok.model_rows(strip_bom(text)).unwrap_or_default());
    if out.is_empty() {
        return Err(GrokFail::Unreadable("已登入但清單裡沒有任何可用型號".into()));
    }
    Ok(GrokModels { #[cfg(test)] default, models: out })
}

pub fn grok_help_has_models(help: &str) -> bool {
    grok_help_has(help, "models")
}

pub fn grok_help_has(help: &str, command: &str) -> bool {
    let mut in_commands = false;
    for line in strip_bom(help).lines() {
        if !in_commands {
            in_commands = line.trim() == "Commands:";
            continue;
        }
        if line.trim().is_empty() || !line.starts_with([' ', '\t']) {
            in_commands = line.trim() == "Commands:";
            continue;
        }
        if line.trim_start().strip_prefix(command).is_some_and(|r| r.is_empty() || r.starts_with(char::is_whitespace)) {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    const GROK_IN: &str = include_str!("../../../tests/fixtures/grok-models/logged-in.txt");
    const GROK_OUT: &str = include_str!("../../../tests/fixtures/grok-models/not-logged-in.txt");
    const GROK_OLD: &str = include_str!("../../../tests/fixtures/grok-models/old-version.txt");

    fn ids(m: &GrokModels) -> Vec<&str> {
        m.models.iter().map(|x| x.id.as_str()).collect()
    }

    #[test]
    fn grok_已登入_讀預設與清單_顯示名就是代號() {
        let m = parse_grok(GROK_IN).unwrap();
        assert_eq!(ids(&m), ["grok-9-sample", "grok-9-mini", "grok-8-legacy"]);
        assert_eq!(m.default.as_deref(), Some("grok-9-sample"));
        assert_eq!(m.models[1], ModelEntry { id: "grok-9-mini".into(), name: "grok-9-mini".into() });
        assert_eq!(parse_grok(&GROK_IN.replace('\n', "\r\n")).unwrap(), m);
        assert_eq!(parse_grok(&format!("\u{feff}{GROK_IN}")).unwrap(), m);
        let only_mark = "You are logged in with x.\nAvailable models:\n  - a-1\n  * b-2 (default)\n";
        assert_eq!(parse_grok(only_mark).unwrap().default.as_deref(), Some("b-2"));
        let only_head = "You are logged in with x.\nDefault model: a-1\nAvailable models:\n  - a-1\n";
        assert_eq!(parse_grok(only_head).unwrap().default.as_deref(), Some("a-1"));
    }

    #[test]
    fn grok_未登入_第一行說了算_照樣列的清單不當可用() {
        assert_eq!(parse_grok(GROK_OUT), Err(GrokFail::NotLoggedIn));
        assert_eq!(parse_grok("You are not logged in.\nAvailable models:\n  * a-1\n"), Err(GrokFail::NotLoggedIn), "not logged in 也含 logged in，要先認未登入");
        assert!(matches!(parse_grok("Welcome!\nAvailable models:\n  * a-1\n"), Err(GrokFail::Unreadable(_))));
    }

    #[test]
    fn grok_版本太舊_指令讀不到_空輸出_沒有型號() {
        assert_eq!(parse_grok(GROK_OLD), Err(GrokFail::Unsupported));
        assert_eq!(parse_grok("error: Found argument 'models' which wasn't expected\n"), Err(GrokFail::Unsupported));
        assert!(matches!(parse_grok(""), Err(GrokFail::Unreadable(_))));
        assert!(matches!(parse_grok("  \n\u{feff}\n"), Err(GrokFail::Unreadable(_))));
        assert!(matches!(parse_grok("You are logged in with x.\nAvailable models:\n"), Err(GrokFail::Unreadable(_))), "已登入但一筆都沒有");
    }

    #[test]
    fn grok_說明的_commands_段_嚴格找_models_子指令() {
        assert!(grok_help_has_models(include_str!("../../../tests/fixtures/grok-models/help-with-models.txt")));
        assert!(!grok_help_has_models(include_str!("../../../tests/fixtures/grok-models/help-without-models.txt")));
        assert!(grok_help_has_models("Commands:\n  models\n"), "行尾也算");
        assert!(grok_help_has_models("\u{feff}Commands:\r\n  help   x\r\n\tmodels\tList\r\n"));
        for bad in ["", "models\n", "  models   List\n", "Commands:\nmodels   List\n", "Commands:\n\n  models   List\n", "Options:\n  models  x\n\nCommands:\n  agent  y\n"] {
            assert!(!grok_help_has_models(bad), "{bad:?}");
        }
    }

    #[test]
    fn grok_壞列丟掉_重複只留一個() {
        let t = "You are logged in with x.\nAvailable models:\n  * a-1 (default)\n  - a-1\n  - x?y\n  - -x\n  note: not a model\n  -\n  - b-2\n";
        let m = parse_grok(t).unwrap();
        assert_eq!(ids(&m), ["a-1", "b-2"]);
        assert_eq!(parse_grok("You are logged in with x.\n  - early-1\nAvailable models:\n  - a-1\n").unwrap().models.len(), 1);
    }
}
