use super::*;
use ClaudeScreenKind as K;
use OptionKind::{AllowAlways as Hold, Deny};

const MCP_ONE: &str = include_str!("../../../tests/fixtures/claude-2.1.358/mcp-one.txt");
const MCP_MANY: &str = include_str!("../../../tests/fixtures/claude-2.1.358/mcp-many.txt");
const API_KEY: &str = include_str!("../../../tests/fixtures/claude-2.1.358/api-key.txt");
const ADD_DIR: &str = include_str!("../../../tests/fixtures/claude-2.1.358/add-dir.txt");
const SETTINGS: &str = include_str!("../../../tests/fixtures/claude-2.1.358/settings-error.txt");

fn choices(text: &str) -> (Vec<(u32, String, OptionKind)>, usize) {
    let s = classify(text).unwrap();
    assert_eq!((s.kind, s.allow_once, s.deny, s.pickable), (K::StartupAsk, None, None, false));
    assert!(goes_to_phone(status_code(s.kind)) && goes_to_window_ask(status_code(s.kind)));
    (phone_options_full(&s).into_iter().map(|o| (o.n, o.label, o.kind)).collect(), s.cursor)
}

#[test]
fn _8004_單選的三種_照畫面上的選項給_會多給權限的都要按住() {
    assert_eq!(choices(MCP_ONE), (vec![(1, "Use this MCP server".into(), Hold), (2, "Use this and all future MCP servers in this project".into(), Hold), (3, "Continue without using this MCP server".into(), Deny)], 2));
    assert_eq!(choices(API_KEY), (vec![(1, "Yes".into(), Hold), (2, "No (recommended)".into(), Deny)], 1));
    assert_eq!(choices(SETTINGS), (vec![(1, "Fix with Claude".into(), Hold), (2, "Exit and fix manually".into(), Hold), (3, "Continue without these settings".into(), Hold)], 0));
}

#[test]
fn _8004_勾選式的不給按鈕_寫明到終端選() {
    assert_eq!(choices(MCP_MANY), (vec![], 0));
    let t = phone_text(MCP_MANY).unwrap();
    assert!(t.text.starts_with("2 new MCP servers found in this project") && t.text.contains("[✔] two") && t.text.ends_with("這一頁要逐項勾，請打開它的終端選。"), "{}", t.text);
}

#[test]
fn _8004_手機看得到整頁_金鑰一個字都不送() {
    let mcp = phone_text(MCP_ONE).unwrap();
    assert!(mcp.complete);
    for part in ["found in this project: demo", "may execute code or access system resources", "Continue without using this MCP server"] {
        assert!(mcp.text.contains(part), "{part}：{}", mcp.text);
    }
    assert!(!mcp.text.contains('❯') && !mcp.text.contains("enter to confirm"), "{}", mcp.text);
    let settings = phone_text(SETTINGS).unwrap().text;
    assert!(settings.contains(".claude/settings.json") && settings.contains("Expected array, but received number"), "{settings}");
    let key = phone_text(API_KEY).unwrap().text;
    assert!(key.contains("Do you want to use this API key?") && key.contains("（不顯示，請到那台電腦上看）"), "{key}");
    assert!(!key.contains("sk-ant") && !key.contains("0000"), "{key}");
}

#[test]
fn _8004_選項跟認得的不一樣_只通知不給按鈕() {
    for (text, from, to) in [(MCP_ONE, "    Use this MCP server\n", "    Use this MCP server once\n"), (API_KEY, "No (recommended)", "Not now"), (ADD_DIR, "Yes, add it", "Yes, always"), (SETTINGS, "3. Continue without these settings", "3. Delete the file")] {
        let other = text.replace(from, to);
        assert_ne!(other, text);
        assert_eq!(choices(&other).0, vec![], "{to}");
    }
}

#[test]
fn _8004_夥伴講到這些字_不算在問() {
    for text in [MCP_ONE, MCP_MANY, API_KEY, SETTINGS, ADD_DIR] {
        let text = text.trim_start_matches(char::is_whitespace);
        let title = text.lines().nth(1).unwrap();
        let no_rule = text.lines().skip(1).collect::<Vec<_>>().join("\n");
        let quoted = text.replacen(title, &format!("● 畫面會寫：\n{title}"), 1);
        let more = format!("{text}\n  後面還有別的字");
        for other in [no_rule, quoted, more] {
            assert_ne!(classify(&other).map(|s| s.kind), Some(K::StartupAsk), "{other}");
        }
    }
    let swapped = MCP_MANY.replace("space to select", "enter to confirm");
    assert_ne!(classify(&swapped).map(|s| s.kind), Some(K::StartupAsk));
    assert_ne!(classify(&MCP_MANY.replace("  2 new MCP", "  Some new MCP")).map(|s| s.kind), Some(K::StartupAsk));
}

#[test]
fn _9115_問要不要加掛資料夾_手機看得到是哪一個_加掛要按住() {
    assert_eq!(choices(ADD_DIR), (vec![(1, "No, start without it".into(), Deny), (2, "Yes, add it".into(), Hold)], 0));
    let page = phone_text(ADD_DIR).unwrap();
    assert!(page.complete);
    for part in ["Adding a new directory:", "/home/me/shared-notes", "run\n commands", "Yes, add it"] {
        assert!(page.text.contains(part), "{part}：{}", page.text);
    }
    assert!(!page.text.contains('❯') && !page.text.contains("enter to confirm"), "{}", page.text);
}
