use super::*;

const CODEX: &str = include_str!("../../tests/fixtures/term-screens/codex-approve-command.txt");
const CODEX_IDLE: &str = include_str!("../../tests/fixtures/term-screens/codex-lookalike-numbered-reply.txt");
const GROK: &str = include_str!("../../tests/fixtures/term-screens/grok-approve-command.txt");
const PI: &str = include_str!("../../tests/fixtures/term-screens/pi-trust-folder.txt");

fn window_of(kind: &str, profile: &str, engine: &str, screen: &str) -> Rig {
    let rig = permission_rig();
    for s in rig.svc.inner.lock().unwrap().sessions.iter_mut() {
        (s.kind, s.profile, s.engine) = (kind.into(), profile.into(), engine.into());
    }
    *rig.runner.inner.screen.borrow_mut() = screen.into();
    rig
}

fn screens(rig: &Rig, list: &[&str]) {
    *rig.runner.inner.screens.borrow_mut() = list.iter().map(|s| s.to_string()).collect();
}

#[test]
fn _8930_別家的視窗停在選項框_不用程序編號也拿得到內容和選項() {
    for (rig, first) in [(window_of("window", "window", "codex", CODEX), 1), (window_of("window", "window", "", GROK), 2), (window_of("", "pi", "", PI), 1)] {
        let o = rig.svc.phone_offer_with(&code_of("小乙"), None).unwrap();
        assert_eq!(o.options_full[0].n, first);
        assert!(o.complete && !o.text.is_empty(), "{}", o.text);
        assert!(o.options.iter().all(|x| o.options_full.iter().any(|f| f.n == x.n && f.kind == crate::launch::claude_screen::OptionKind::Deny)), "舊手機只給不要的那幾項");
        *rig.runner.inner.screen.borrow_mut() = CODEX_IDLE.into();
        assert_eq!(rig.svc.phone_offer_with(&code_of("小乙"), None).unwrap_err(), PROMPT_GONE);
    }
    let danger = window_of("window", "window", "", &GROK.replace("rm -rf build-old", "rm -rf /"));
    assert!(danger.svc.phone_offer_with(&code_of("小乙"), None).unwrap().risk.codes.contains(&"delete_recursive"));
}

#[test]
fn _8930_按數字就走的_只送一個數字_不多送_enter() {
    let rig = window_of("window", "window", "codex", CODEX_IDLE);
    screens(&rig, &[CODEX]);
    let hash = rig.svc.phone_offer_with(&code_of("小乙"), None).unwrap().hash;
    screens(&rig, &[CODEX, CODEX]);
    rig.svc.phone_answer_with(&code_of("小乙"), &hash, 3, None).unwrap();
    assert_eq!(sent(&rig), ["3"]);
}

#[test]
fn _8930_游標已經在那一項_只送一個_enter() {
    let rig = window_of("window", "window", "codex", CODEX_IDLE);
    screens(&rig, &[CODEX]);
    let hash = rig.svc.phone_offer_with(&code_of("小乙"), None).unwrap().hash;
    screens(&rig, &[CODEX, CODEX]);
    rig.svc.phone_answer_with(&code_of("小乙"), &hash, 1, None).unwrap();
    assert_eq!(sent(&rig), ["\r"]);
}

#[test]
fn _8930_同一個指令連問兩次_第二個框一模一樣_按一次只送一個鍵() {
    let moved = CODEX.replace("› 1. Yes, proceed", "  1. Yes, proceed").replace("  2. Yes, and", "› 2. Yes, and");
    for (on_screen, key) in [(CODEX, "\r"), (moved.as_str(), "1")] {
        let rig = window_of("window", "window", "codex", CODEX);
        let hash = rig.svc.phone_offer_with(&code_of("小乙"), None).unwrap().hash;
        screens(&rig, &[on_screen]);
        let e = rig.svc.phone_answer_with(&code_of("小乙"), &hash, 1, None).unwrap_err();
        assert!(e.contains("還在畫面上"), "{e}");
        assert_eq!(sent(&rig), [key], "第二個框游標停在第 1 項，也不能替人再按一次");
    }
}

#[test]
fn _8930_按完換成別的框_不再送鍵() {
    let rig = window_of("window", "window", "codex", CODEX);
    let hash = rig.svc.phone_offer_with(&code_of("小乙"), None).unwrap().hash;
    *rig.runner.inner.screen.borrow_mut() = CODEX.replace("page.html", "other.html");
    screens(&rig, &[CODEX]);
    rig.svc.phone_answer_with(&code_of("小乙"), &hash, 2, None).unwrap();
    assert_eq!(sent(&rig), ["2"]);
}

#[test]
fn _8930_沒有編號的選單_用方向鍵走過去_每一步都重看() {
    let rig = window_of("", "pi", "", PI);
    let hash = rig.svc.phone_offer_with(&code_of("小乙"), None).unwrap().hash;
    let second = PI.replace(" → Trust\n", "   Trust\n").replace("   Trust parent folder", " → Trust parent folder");
    screens(&rig, &[PI, &second]);
    *rig.runner.inner.screen.borrow_mut() = CODEX_IDLE.into();
    rig.svc.phone_answer_with(&code_of("小乙"), &hash, 2, None).unwrap();
    assert_eq!(sent(&rig), ["\u{1b}[B", "\r"]);
}

#[test]
fn _8930_內容變了_沒有那一項_要打字的_都不送() {
    let rig = window_of("window", "window", "codex", CODEX);
    let hash = rig.svc.phone_offer_with(&code_of("小乙"), None).unwrap().hash;
    *rig.runner.inner.screen.borrow_mut() = CODEX.replace("page.html", "other.html");
    assert!(rig.svc.phone_answer_with(&code_of("小乙"), &hash, 1, None).unwrap_err().contains("變了"));
    *rig.runner.inner.screen.borrow_mut() = CODEX.into();
    assert!(rig.svc.phone_answer_with(&code_of("小乙"), &hash, 4, None).unwrap_err().contains("沒有這個選項"));
    let multi = include_str!("../../tests/fixtures/term-screens/grok-ask-multi.txt");
    *rig.runner.inner.screen.borrow_mut() = multi.into();
    let ticks = rig.svc.phone_offer_with(&code_of("小乙"), None).unwrap();
    assert!(ticks.options_full.is_empty());
    assert!(rig.svc.phone_answer_with(&code_of("小乙"), &ticks.hash, 1, None).is_err());
    *rig.runner.inner.screen.borrow_mut() = format!("{CODEX}{DEAD_SCREEN}");
    assert_eq!(rig.svc.phone_answer_with(&code_of("小乙"), &hash, 1, None).unwrap_err(), PARTNER_ENDED);
    assert!(sent(&rig).is_empty(), "{:?}", sent(&rig));
}

#[test]
fn _8930_看畫面的迴圈_別家停在選項框也提醒_走了就收_一直不動就慢慢看() {
    use crate::launch::term::screen_loop::ScreenLoop;
    let reads = |rig: &Rig| rig.runner.args().iter().filter(|a| a.iter().any(|x| x == "get-text")).count();
    for (screen, code) in [(CODEX, "permission"), (include_str!("../../tests/fixtures/term-screens/grok-ask-options.txt"), "question")] {
        let rig = window_of("window", "window", "codex", screen);
        let (row, text) = (rig.svc.watched_partners()[0].0.clone(), rig.svc.partner_screen_view(&rig.svc.watched_partners()[0].0).unwrap().unwrap());
        assert_eq!(text.0, Some(code), "{row}");
        let mut watch = ScreenLoop::new(false, None, None);
        watch.tick(&rig.svc, 1_000_000, false, None, &|_, _| {});
        assert_eq!(watch.notice_codes(), [code]);
        watch.tick(&rig.svc, 1_100_000, false, None, &|_, _| {});
        let asking = reads(&rig);
        watch.tick(&rig.svc, 1_110_000, false, None, &|_, _| {});
        assert!(reads(&rig) > asking, "還在等人選，照樣常看，選完馬上知道");
        *rig.runner.inner.screen.borrow_mut() = CODEX_IDLE.into();
        watch.tick(&rig.svc, 1_120_000, false, None, &|_, _| {});
        assert!(watch.notice_codes().is_empty(), "回到輸入框就收掉");
        watch.tick(&rig.svc, 1_185_000, false, None, &|_, _| {});
        let still = reads(&rig);
        watch.tick(&rig.svc, 1_195_000, false, None, &|_, _| {});
        assert_eq!(reads(&rig), still, "一分鐘沒動，不用每幾秒看一次");
        watch.tick(&rig.svc, 1_250_000, false, None, &|_, _| {});
        assert!(reads(&rig) > still, "還是會看");
    }
}

#[test]
fn _8930_認不出來的框_解讀指出選項以後_提醒和按法跟認得的一樣() {
    const ODD: &str = "● Working\n\n  Which colour?\n\n    red\n  ❯ green\n    blue\n\n  3 colours found\n";
    let rig = window_of("window", "window", "codex", ODD);
    let row = rig.svc.watched_partners()[0].0.clone();
    assert_eq!(rig.svc.partner_screen_view(&row).unwrap().unwrap().0, None);
    assert!(crate::launch::screen_reading::unknown::keep(ODD, r#"{"waiting": true, "options": [{"from": 5, "to": 5}, {"from": 6, "to": 6}, {"from": 7, "to": 7}]}"#));
    assert_eq!(rig.svc.partner_screen_view(&row).unwrap().unwrap().0, Some("question"));
    let offer = rig.svc.phone_offer_with(&code_of("小乙"), None).unwrap();
    assert_eq!(offer.options_full.iter().map(|o| o.label.as_str()).collect::<Vec<_>>(), ["red", "green", "blue"]);
    let last = ODD.replace("  ❯ green\n    blue", "    green\n  ❯ blue");
    screens(&rig, &[ODD, &last]);
    *rig.runner.inner.screen.borrow_mut() = CODEX_IDLE.into();
    rig.svc.phone_answer_with(&code_of("小乙"), &offer.hash, 3, None).unwrap();
    assert_eq!(sent(&rig), ["\u{1b}[B", "\r"]);
}

#[test]
fn _6449_要打字的那一項跟著框送出去_標成不能按_送過來也不按() {
    let rig = window_of("window", "window", "", include_str!("../../tests/fixtures/term-screens/grok-ask-options.txt"));
    let o = rig.svc.phone_offer_with(&code_of("小乙"), None).unwrap();
    let body = crate::perm_remote::offer_body(&o);
    assert_eq!(body["options_typed"], serde_json::json!([{ "n": 3, "label": "Type your answer here" }]));
    assert_eq!(body["options_full"].as_array().unwrap().iter().map(|x| x["n"].as_u64().unwrap()).collect::<Vec<_>>(), [1, 2], "舊版畫面和舊後台只看這一欄，那一項不在裡面");
    assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 3, None).unwrap_err().contains("沒有這個選項"));
    assert!(sent(&rig).is_empty(), "{:?}", sent(&rig));
    let codex = window_of("window", "window", "codex", CODEX);
    let body = crate::perm_remote::offer_body(&codex.svc.phone_offer_with(&code_of("小乙"), None).unwrap());
    assert_eq!((&body["tells_after"], body.get("options_typed")), (&serde_json::json!([3]), None));
}
