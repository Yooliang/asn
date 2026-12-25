use super::*;

#[test]
fn 手機_新版多選題_勾選用數字鍵_送出走方向鍵到_submit_再按_enter_自由輸入列不能按() {
    let rig = permission_rig();
    let box_with = |mark: &str, cursor: usize| {
        let at = |i: usize| if cursor == i { "❯ " } else { "  " };
        let submit = if cursor == 3 { "  ❯    Submit" } else { "       Submit" };
        let foot = if cursor == 3 { "enter to confirm" } else { "space to toggle" };
        format!("  取畫面用\n  {}1. {mark} 丙\n           選丙\n  {}2. [ ] 丁\n           選丁\n  {}3. [ ] Type something else\n{submit}\n  ↑/↓ to navigate · {foot} · esc to cancel\n", at(0), at(1), at(2))
    };
    *rig.runner.inner.screen.borrow_mut() = box_with("[ ]", 0);
    let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
    assert_eq!(o.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![1, 2, 4]);
    assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 3, Some(SESSION_PID)).is_err(), "自由輸入那一列不能按");
    assert!(sent(&rig).is_empty());
    rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 2, Some(SESSION_PID)).unwrap();
    assert_eq!(sent(&rig), vec!["2"], "勾選只送數字，不送 Enter");
    let e = rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 4, Some(SESSION_PID)).unwrap_err();
    assert!(e.contains("沒有按 Enter"), "{e}");
    assert_eq!(sent(&rig)[1..].to_vec(), vec!["\u{1b}[B".to_string()], "假畫面的游標不動：只走了一格，沒有按 Enter");
    *rig.runner.inner.screen.borrow_mut() = box_with("[✔]", 0);
    assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 4, Some(SESSION_PID)).unwrap_err().contains("變了"), "勾選狀態變了算內容變了");
    assert_eq!(sent(&rig).len(), 2);
    *rig.runner.inner.screen.borrow_mut() = box_with("[ ]", 3);
    let on_submit = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
    assert_eq!(on_submit.hash, o.hash, "游標在 Submit 上，內容一樣");
    let before = sent(&rig).len();
    let e = rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 4, Some(SESSION_PID)).unwrap_err();
    assert!(e.contains("還在畫面上"), "{e}");
    assert_eq!(sent(&rig)[before..].to_vec(), vec!["\r"], "游標已經在 Submit：只按 Enter");
}

#[test]
fn 手機_新版多選題_游標在自由輸入列_底部寫_enter_to_confirm_也不能按_enter_只往下走() {
    let rig = permission_rig();
    *rig.runner.inner.screen.borrow_mut() = "  取畫面三\n    1. [ ] 丙\n           選丙\n    2. [ ] 丁\n           選丁\n  ❯ 3. [ ] Type something else\n       Submit\n  ↑/↓ to navigate · enter to confirm · ctrl+g to edit in Notepad · esc to cancel\n".into();
    let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
    assert_eq!(o.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![1, 2, 4]);
    let e = rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 4, Some(SESSION_PID)).unwrap_err();
    assert!(e.contains("沒有按 Enter"), "{e}");
    assert_eq!(sent(&rig), vec!["\u{1b}[B".to_string()], "游標還在自由輸入列：只走一格，沒有 Enter");
}

#[test]
fn 手機_新版單選題_自由輸入列沒有句點_按數字送出_自由輸入列不能按() {
    let rig = permission_rig();
    *rig.runner.inner.screen.borrow_mut() = "  Ask · 取畫面\n  取畫面四\n  ❯ 1. 丙\n       選丙\n    2. 丁\n       選丁\n    3. Type something else\n  ↑/↓ to navigate · enter to select · esc to cancel\n".into();
    let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
    assert_eq!(o.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![1, 2]);
    assert!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 3, Some(SESSION_PID)).is_err(), "自由輸入那一列不能按");
    assert!(sent(&rig).is_empty());
    rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 2, Some(SESSION_PID)).unwrap();
    assert_eq!(sent(&rig), vec!["2"]);
}

const UP: &str = "\u{1b}[A";

const ON_FREE: &str = "────────\n  Ask · Which size?\n\n  Which size?\n    1. Small\n       小\n    2. Large\n       大\n  ❯ 3. Type something else\n\n  enter to submit · ctrl+g to edit in Vim · esc to cancel\n";

type Seen = Result<Option<(usize, String)>, String>;

fn seq(v: Vec<Seen>) -> Box<dyn FnMut() -> Seen> {
    let mut it = v.into_iter();
    Box::new(move || it.next().unwrap_or(Ok(None)))
}

fn at(c: usize, h: &str) -> Seen {
    Ok(Some((c, h.to_string())))
}

#[test]
fn 一次一格往上_到了選項才停_對不上就不再按() {
    let rig = permission_rig();
    let (snap, _) = rig.svc.partner_screen_checked(&code_of("小乙"), Some(SESSION_PID)).unwrap();
    let step = |cursor, last, v, ups: usize| {
        let before = sent(&rig).len();
        let r = rig.svc.question_step_up(&snap, "h", cursor, last, &mut *seq(v), std::time::Duration::ZERO);
        assert_eq!(sent(&rig)[before..].to_vec(), vec![UP.to_string(); ups]);
        r
    };
    step(2, 1, vec![at(1, "h")], 1).unwrap();
    step(2, 1, vec![at(2, "h"), at(2, "h"), at(1, "h")], 1).unwrap();
    step(4, 2, vec![at(3, "h"), at(2, "h")], 2).unwrap();
    step(1, 1, vec![], 0).unwrap();
    for bad in [vec![at(1, "別的")], vec![Ok(None)], vec![Err("讀不到".into())], vec![at(2, "h"); USAGE_STEP_TRIES]] {
        assert_eq!(step(2, 1, bad, 1).unwrap_err(), crate::launch::term::screen_actions::QUESTION_STUCK);
    }
}

#[test]
fn 游標在要打字那格_移不開就不送數字_已經在選項上就直接送() {
    let rig = permission_rig();
    *rig.runner.inner.screen.borrow_mut() = ON_FREE.into();
    let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
    assert_eq!(o.options.iter().map(|x| x.n).collect::<Vec<_>>(), vec![1, 2]);
    assert_eq!(rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 1, Some(SESSION_PID)).unwrap_err(), crate::launch::term::screen_actions::QUESTION_STUCK);
    assert_eq!(sent(&rig), vec![UP]);
    let on_two = ON_FREE.replace("    2. Large", "  ❯ 2. Large").replace("  ❯ 3.", "    3.").replace("enter to submit · ctrl+g to edit in Vim", "enter to select");
    *rig.runner.inner.screen.borrow_mut() = on_two;
    rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 1, Some(SESSION_PID)).unwrap();
    assert_eq!(sent(&rig)[1..].to_vec(), vec!["1"]);
}
