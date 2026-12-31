use super::super::tests::{count_cmd, default_profiles, make};
use crate::vendor_adapter::Resting;
use crate::vendor_grok::screen::input_box;
use super::*;

fn screen(sample: &str) -> String {
    std::fs::read_to_string(format!("{}/tests/fixtures/term-screens/grok-{sample}.txt", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

fn seen(sample: &str) -> (&'static str, String, Vec<String>, u32) {
    let p = classify_prompt_for("grok", &screen(sample)).unwrap_or_else(|| panic!("{sample} 要認得"));
    (p.kind, p.text, p.options.into_iter().map(|o| o.label).collect(), p.cursor)
}

fn key(sample: &str, n: u32) -> Option<String> {
    vendor_pick("grok", &screen(sample), n).map(|k| encode_keys(&[k]).unwrap())
}

#[test]
fn _5035_核准畫面認得_選項與游標都對_全部不再問的那一項不列() {
    let run = ["Yes, proceed", "No, reject (type to add feedback)", "Never allow: rm -rf"].map(String::from).to_vec();
    let (kind, text, options, cursor) = seen("approve-command");
    assert_eq!((kind, options, cursor), ("menu", run.clone(), 1));
    assert!(text.starts_with("刪掉舊的建置資料夾\nrm -rf build-old && curl"), "{text}");
    let (_, _, options, cursor) = seen("approve-command-second");
    assert_eq!((options, cursor), (run, 2));
    let (_, text, options, cursor) = seen("approve-edit");
    assert_eq!(text, "Allow Edit to /home/<user>/work/demo/notes.md?");
    assert_eq!((options[1].as_str(), options.len(), cursor), ("Yes", 3, 2));
}

#[test]
fn _5035_提問畫面認得_自己打字那一項不列_可以複選的不代答() {
    let (kind, text, options, _) = seen("ask-options");
    assert_eq!((kind, text.as_str(), options.len()), ("menu", "要用哪一種資料庫？", 2));
    assert_eq!(options, ["PostgreSQL：跟現在後台一樣", "SQLite：不用另外裝"]);
    assert_eq!(seen("ask-first-of-two").2.len(), 2);
    assert_eq!(seen("ask-wrapped").2.len(), 2);
    let (kind, _, options, _) = seen("ask-multi");
    assert_eq!((kind, options.len()), ("unknown_prompt", 0));
}

#[test]
fn _1918_很長的問題只留開頭_不能替人按的只留結尾() {
    let long = "問".repeat(PROMPT_TEXT_CHARS + 50);
    let ask = format!("┃ 頭{long}\n┃ 1 (○) 要\n┃ 2 (●) 不要\nTab:next option");
    let menu = classify_prompt_for("grok", &ask).unwrap();
    assert!(menu.kind == "menu" && menu.text.starts_with('頭') && menu.text.chars().count() == PROMPT_TEXT_CHARS);
    let many = classify_prompt_for("grok", &ask.replace("(○)", "[ ]").replace("(●)", "[x]")).unwrap();
    assert!(many.kind == "unknown_prompt" && many.text.ends_with("不要") && many.text.chars().count() == PROMPT_TEXT_CHARS);
}

#[test]
fn _5035_送的是畫面上那一項前面的數字() {
    assert_eq!(key("approve-command", 1), Some("2".into()));
    assert_eq!(key("approve-command", 2), Some("3".into()));
    assert_eq!(key("ask-options", 2), Some("2".into()));
    assert_eq!(key("approve-command", 4), None);
    assert_eq!(key("approve-command", 0), None);
    assert_eq!(key("idle", 1), None);
}

#[test]
fn _5035_閒置_忙碌_一般回覆_拒絕以後_都不是提問() {
    for name in ["idle", "idle-suggestion", "busy", "lookalike-numbered-reply", "after-reject", "typed"] {
        assert!(classify_prompt_for("grok", &screen(name)).is_none(), "{name}");
    }
    let asked = screen("approve-command");
    assert!(vendor_menu("grok", &asked.replace("Tab:next option", "")).is_none(), "少了底部那一句就不認");
    assert!(vendor_menu("grok", &format!("{asked}\n後面又有別的字\n")).is_none());
    assert!(classify_prompt_for("claude", &asked).is_none(), "只在 Grok 的終端這樣看");
}

#[test]
fn _5035_輸入框裡淡色的建議不算使用者打的字() {
    assert_eq!(input_box(&screen("idle-suggestion")), Resting::Ready);
    assert_eq!(input_box(&screen("typed")), Resting::Typing);
    let half = screen("idle-suggestion").replace("Tab/→:accept suggestion  │  Shift+Tab:mode", "Enter:send  │  Tab/→:accept suggestion");
    assert_eq!(input_box(&half), Resting::Typing, "接著建議打了幾個字，就是有字");
}

#[test]
fn _5035_核准時狀態是等你回應_不是忙碌_代答送那一個數字_有建議字時是閒置() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    *rig.runner.inner.screen.borrow_mut() = screen("approve-command");
    let st = rig.svc.status(&id).unwrap();
    assert_eq!((st.state.as_str(), st.reason.as_str()), ("waiting_user", "menu"));
    assert_eq!(st.prompt.unwrap().options.len(), 3);
    assert_eq!(rig.svc.answer(&id, "menu", 2).unwrap().keys, "3");
    assert!(rig.svc.answer(&id, "menu", 4).is_err());
    *rig.runner.inner.screen.borrow_mut() = screen("busy");
    assert_eq!(rig.svc.status(&id).unwrap().state, "busy");
    *rig.runner.inner.screen.borrow_mut() = screen("idle-suggestion");
    assert_eq!(rig.svc.status(&id).unwrap().state, "idle");
    assert_eq!(count_cmd(&rig.runner, "send-text"), 1);
}
