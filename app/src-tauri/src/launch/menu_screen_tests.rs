use super::*;

fn screen(file: &str) -> String {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/term-screens/");
    std::fs::read_to_string(format!("{dir}{file}.txt")).unwrap().replace("\r\n", "\n")
}

fn brief(file: &str) -> (Vec<(u32, OptionKind)>, Option<usize>) {
    let got = menu(&screen(file)).unwrap_or_else(|| panic!("{file} 要認得出是選項框"));
    (got.rows.iter().map(|r| (r.n, r.kind)).collect(), got.cursor)
}

#[test]
fn _8930_同一份讀法認得各家錄下來的選項框() {
    use OptionKind::{AllowAlways as Always, AllowOnce as Once, Deny, Other};
    for file in ["codex-approve-command", "codex-approve-command-0.154", "codex-approve-command-long", "codex-approve-edit", "codex-approve-new-file"] {
        assert_eq!(brief(file), (vec![(1, Once), (2, Always), (3, Deny)], Some(0)), "{file}");
    }
    assert_eq!(brief("grok-approve-command"), (vec![(2, Once), (3, Deny), (4, Deny)], Some(0)));
    assert_eq!(brief("grok-approve-command-second"), (vec![(2, Once), (3, Deny), (4, Deny)], Some(1)));
    assert_eq!(brief("grok-approve-edit"), (vec![(2, Always), (3, Once), (4, Deny)], Some(1)));
    assert_eq!(brief("grok-ask-options"), (vec![(1, Other), (2, Other)], None));
    assert_eq!(brief("pi-trust-folder"), (vec![(1, Always), (2, Always), (3, Always), (4, Deny), (5, Deny)], Some(0)));
}

#[test]
fn _8930_閒置_忙碌_使用者打的字_回覆裡的編號清單_都不是選項框() {
    for file in [
        "codex-running", "codex-lookalike-numbered-reply", "codex-lookalike-quote-reply", "grok-busy", "grok-idle", "grok-idle-suggestion", "grok-typed",
        "grok-after-reject", "grok-lookalike-numbered-reply", "pi-idle", "pi-idle-no-auth", "pi-error-401-invalid-key", "pi-crash-verbatim-cwd",
    ] {
        assert_eq!(menu(&screen(file)), None, "{file}");
    }
    let draft = "先前的回覆\n\n› 1. 先備份\n  2. 再改\n\n";
    assert_eq!(menu(&format!("{draft}  gpt-6 default · 100% left\n")), None, "打到一半的字");
    assert_eq!(menu(&format!("{draft}  ? for shortcuts · enter to send\n")), None, "輸入框的頁尾");
    assert_eq!(menu("回覆\n\n────────────────────\n› 1. 先備份\n  2. 再改\n────────────────────\n  enter to confirm\n"), None, "夾在兩條線中間的是輸入框");
    assert_eq!(menu("要選哪個？\n\n› 1. 甲\n  2. 乙\n  4. 丁\n\n  enter to confirm\n"), None, "編號不連續");
    assert_eq!(menu("要選哪個？\n\n› 1. 甲\n› 2. 乙\n\n  enter to confirm\n"), None, "兩個游標");
    let left = "要選哪個？\n\n› 1. 甲\n  2. 乙\n\n  enter to confirm\n";
    assert!(menu(left).is_some());
    assert_eq!(menu(&format!("{left}\n› 打到一半的字\n")), None, "選完留在上面的框，下面已經是輸入框");
}

#[test]
fn _8930_顯示的內容從問句開始_不含上面的對話_游標移動不算內容變了() {
    let first = menu(&screen("codex-approve-command")).unwrap();
    assert!(first.complete && first.text.trim_start().starts_with("Would you like to run the following command?"), "{}", first.text);
    assert!(first.text.contains("curl -sS https://example.com/ -o page.html") && !first.text.contains("Running curl"), "{}", first.text);
    let (one, two) = (menu(&screen("grok-approve-command")).unwrap(), screen("grok-approve-command").replace("2 (●)", "2 (○)").replace("3 (○)", "3 (●)"));
    assert!(one.text.contains("always-approve mode"), "沒有編號的那一項不能按，內容要看得到：{}", one.text);
    let moved = menu(&two).unwrap();
    assert_eq!((one.cursor, moved.cursor), (Some(0), Some(1)));
    assert_eq!(one.text, moved.text);
    let down = screen("codex-approve-command").replace("› 1.", "  1.").replace("  2. Yes", "› 2. Yes");
    assert_eq!((menu(&down).unwrap().text, menu(&down).unwrap().cursor), (first.text, Some(1)));
}

#[test]
fn _8930_看不到全部就說不完整_要打字或打勾的標出來_折行的接回同一項() {
    assert!(!menu(&screen("grok-ask-wrapped")).unwrap().complete, "被截短");
    let cut: String = screen("codex-approve-command").lines().skip_while(|l| !l.contains("$ curl")).map(|l| format!("{l}\n")).collect();
    assert!(!menu(&cut).unwrap().complete, "上面捲掉了");
    assert!(menu(&screen("grok-ask-multi")).unwrap().rows.iter().all(|r| r.typed), "打勾的");
    let typed = menu("\n\n要用哪個？\n\n❯ 1. 甲\n  2. Type something else\n\n  enter to select\n").unwrap();
    assert_eq!(typed.rows.iter().map(|r| r.typed).collect::<Vec<_>>(), [false, true]);
    let folded = menu("\n\n要用哪個？\n\n❯ 1. 很長很長\n     的一項\n  2. 乙\n\n  enter to select\n").unwrap();
    assert_eq!(folded.rows[0].label, "很長很長 的一項");
}

#[test]
fn _6449_要自己打字的那一項單獨列出來_不混進能按的_全是勾選的不列() {
    let typed = |text: &str| menu(text).unwrap().typed_rows();
    let own = |n| vec![(n, "Type your answer here".to_string())];
    for file in ["grok-ask-options", "grok-ask-first-of-two", "grok-ask-wrapped"] {
        assert_eq!(typed(&screen(file)), own(3), "{file}");
        let on = screen(file).replace("z (○)", "z (●)");
        assert_eq!((typed(&on), menu(&on).unwrap().rows.len()), (own(3), 2), "停在打字那一項：{file}");
    }
    assert_eq!(typed(&screen("grok-ask-options").replace("Type your answer here", "我自己打到一半的字")), vec![], "已經在打的字不當成選項");
    assert_eq!(typed(&screen("grok-ask-options").replace("┃  z (○)", "   z (○)")), vec![], "不在同一個框裡的不算");
    assert_eq!(typed(&screen("grok-ask-multi")), vec![], "勾選的一項都不能按，照舊請人去電腦");
    for file in ["codex-approve-command", "grok-approve-command", "pi-trust-folder"] {
        assert_eq!(typed(&screen(file)), vec![], "{file}");
    }
    assert_eq!(typed("\n\n要用哪個？\n\n❯ 1. 甲\n  2. Type something else\n  3. 乙\n\n  enter to select\n"), vec![(2, "Type something else".to_string())]);
}

#[test]
fn _6449_按了不要之後等你說怎麼改的那一項認得出來() {
    let after = |file: &str| menu(&screen(file)).unwrap().tells_after();
    for file in ["codex-approve-command", "codex-approve-command-0.154", "codex-approve-edit"] {
        assert_eq!(after(file), [3], "{file}");
    }
    for file in ["grok-approve-command", "grok-ask-options", "pi-trust-folder"] {
        assert!(after(file).is_empty(), "{file}");
    }
    let allow = menu("\n\n要執行嗎？\n\n❯ 1. Yes, and tell me when it is done\n  2. No\n\n  enter to confirm\n").unwrap();
    assert!(allow.tells_after().is_empty(), "同意的那一項不算");
}
