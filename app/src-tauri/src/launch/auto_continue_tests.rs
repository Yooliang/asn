//! #2725 ② 自動選的判斷：只有後台明確回「開」才按；舊後台、問不到都不按；一次畫面只按一次。
use super::auto_continue::{ASK_AGAIN_MS, Act, Answer, Ask, AutoContinue, YES_GOOD_MS, answer_of, should_read};
use serde_json::json;

const T0: u64 = 1_000_000;

fn menu() -> String {
    include_str!("../../tests/fixtures/other-account/claude-other-account-menu.synthetic.txt").replace("\r\n", "\n")
}
fn confirm() -> String {
    include_str!("../../tests/fixtures/other-account/claude-other-account-confirm.synthetic.txt").replace("\r\n", "\n")
}

fn asked(w: &mut AutoContinue, now: u64) -> Ask {
    match w.observe("1", &menu(), now) {
        Act::Ask(a) => a,
        other => panic!("應該要問：{other:?}"),
    }
}

#[test]
fn 只有明確的_true_是開_舊後台和別的回應都不是() {
    assert_eq!(answer_of(&Ok(json!({ "other_account_auto": true }))), Answer::Yes);
    for v in [json!({}), json!({ "other_account_auto": false }), json!({ "other_account_auto": "true" }), json!({ "other_account_auto": 1 }), json!(null)] {
        assert_eq!(answer_of(&Ok(v.clone())), Answer::No, "{v}");
    }
    // 舊後台不認得這個動作、連不上
    assert_eq!(answer_of(&Err("account_flags 失敗：404".into())), Answer::Unknown);
}

#[test]
fn 問到開才按_而且一次畫面只按一次() {
    let mut w = AutoContinue::default();
    let ask = asked(&mut w, T0);
    assert_eq!(w.observe("1", &menu(), T0 + 5_000), Act::Nothing, "還沒回話");
    w.answered(&ask, Answer::Yes, T0 + 6_000);
    assert_eq!(w.observe("1", &menu(), T0 + 10_000), Act::Press);
    assert_eq!(w.observe("1", &menu(), T0 + 15_000), Act::Nothing, "按不完也不再按第二次");
}

#[test]
fn 回不開或問不到_都不按() {
    let mut w = AutoContinue::default();
    let ask = asked(&mut w, T0);
    w.answered(&ask, Answer::No, T0);
    assert_eq!(w.observe("1", &menu(), T0 + ASK_AGAIN_MS * 2), Act::Nothing, "回不開：這一次不再問、不按");

    let mut w = AutoContinue::default();
    let ask = asked(&mut w, T0);
    w.answered(&ask, Answer::Unknown, T0);
    assert_eq!(w.observe("1", &menu(), T0 + ASK_AGAIN_MS - 1), Act::Nothing);
    assert_eq!(w.observe("1", &menu(), T0 + ASK_AGAIN_MS), Act::Ask(ask), "問不到：隔一陣子再問，不是按下去");
}

#[test]
fn 畫面不見了重新來_舊的回話不算() {
    let mut w = AutoContinue::default();
    let ask = asked(&mut w, T0);
    assert_eq!(w.observe("1", "❯ \n", T0 + 1), Act::Nothing);
    w.answered(&ask, Answer::Yes, T0 + 2);
    assert!(matches!(w.observe("1", &menu(), T0 + 3), Act::Ask(_)), "要重新問，不能拿上一次的回話按");
}

#[test]
fn 本人已經在操作就不插手_回話太舊要重問() {
    let mut w = AutoContinue::default();
    let ask = asked(&mut w, T0);
    w.answered(&ask, Answer::Yes, T0);
    let moved = menu().replace("❯ Exit", "  Exit").replace("    Change login", "  ❯ Change login");
    assert_eq!(w.observe("1", &moved, T0 + 1), Act::Nothing, "游標被移過");
    assert_eq!(w.observe("1", &confirm(), T0 + 2), Act::Nothing, "已經在第二層");
    assert!(matches!(w.observe("1", &menu(), T0 + YES_GOOD_MS + 1), Act::Ask(_)));
}

#[test]
fn 還輪得到自動選的時候不算停著_輪不到才算() {
    // 在問：第一次問的一輪內不算停著
    let mut w = AutoContinue::default();
    assert!(!w.pending("1", T0), "沒看過換帳號畫面的視窗不算");
    let ask = asked(&mut w, T0);
    assert!(w.pending("1", T0 + ASK_AGAIN_MS - 1));
    // 一直問不到：就算又問了一次，也不能一直藏著
    w.answered(&ask, Answer::Unknown, T0);
    assert_eq!(w.observe("1", &menu(), T0 + ASK_AGAIN_MS), Act::Ask(ask.clone()));
    assert!(!w.pending("1", T0 + ASK_AGAIN_MS));

    // 回「不開」：馬上算停著
    let mut w = AutoContinue::default();
    let ask = asked(&mut w, T0);
    w.answered(&ask, Answer::No, T0 + 1);
    assert!(!w.pending("1", T0 + 2));

    // 回「開」：等著按的時候不算；按過了畫面還在就算
    let mut w = AutoContinue::default();
    let ask = asked(&mut w, T0);
    w.answered(&ask, Answer::Yes, T0 + 1);
    assert!(w.pending("1", T0 + 2));
    assert!(!w.pending("1", T0 + 2 + YES_GOOD_MS), "回話太舊");
    assert_eq!(w.observe("1", &menu(), T0 + 3), Act::Press);
    assert!(!w.pending("1", T0 + 4), "按過了畫面還在：要讓本人看到");
}

#[test]
fn 讀畫面不依附卡住提示的開關() {
    assert!(should_read(true, false));
    assert!(should_read(false, true), "提示關著、自動選開著：照樣讀");
    assert!(!should_read(false, false), "兩個都不需要就不讀");
}
