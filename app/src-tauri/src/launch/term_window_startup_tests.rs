use super::*;

#[test]
fn _8004_專案附的_mcp_照選的那一項走_方向鍵加_enter() {
    let page = |cursor: usize| {
        let text = fixture("../claude-2.1.358/mcp-one.txt").replace("  ❯ Continue without", "    Continue without");
        ["    Use this MCP server", "    Use this and all future", "    Continue without"].get(cursor).map(|l| text.replace(l, &l.replacen("    ", "  ❯ ", 1))).unwrap()
    };
    let rig = rig_with(page(2));
    let o = offer(&rig).unwrap();
    assert_eq!(labels(&o), vec![(1, "Use this MCP server"), (2, "Use this and all future MCP servers in this project"), (3, "Continue without using this MCP server")]);
    then(&rig, checks(vec![page(2), page(1), page(0), AFTER.into()]));
    assert_eq!(rig.svc.window_phone_answer("小乙", &o.hash, 1), Ok(()));
    assert_eq!(sent(&rig), ["\u{1b}[A", "\u{1b}[A", ENTER]);
    let many = rig_with(fixture("../claude-2.1.358/mcp-many.txt"));
    let o = offer(&many).unwrap();
    assert!(labels(&o).is_empty() && o.text.contains("請打開它的終端選"), "{}", o.text);
    assert!(many.svc.window_phone_answer("小乙", &o.hash, 1).unwrap_err().contains("沒有這個選項"));
    assert!(sent(&many).is_empty());
}
