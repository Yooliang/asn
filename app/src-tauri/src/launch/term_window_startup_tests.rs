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

#[test]
fn _7806_真畫面從頭走一次_淡色提示不擋_跳出指令清單照樣按_enter() {
    for from in ["", "wez-"] {
        let shot = |page: &str| fixture(&format!("../claude-2.1.358/{from}{page}.txt"));
        let (plain, boxed, typed) = (shot("login-expired"), shot("login-expired-box.ansi"), shot("login-typed.ansi"));
        let row = boxed.lines().position(|l| l.contains("\u{1b}[0;2mnce")).unwrap();
        let rig = rig_with(plain.clone());
        let list = rig.runner.inner.list_json.borrow().replace(&format!(r#""cursor_y":{}"#, input_row()), &format!(r#""cursor_y":{row}"#));
        *rig.runner.inner.list_json.borrow_mut() = list;
        let look = || vec![plain.clone(), plain.clone(), boxed.clone()];
        then(&rig, look());
        let o = offer(&rig).unwrap();
        assert_eq!(labels(&o), vec![(1, "登入")], "{from}");
        then(&rig, [look(), look(), vec![typed, method()]].concat());
        assert_eq!(rig.svc.window_phone_answer("小乙", &o.hash, 1), Ok(()), "{from}");
        assert_eq!(sent(&rig), ["/login", ENTER], "{from}");
    }
}
