//! 視窗窄、或游標停在要打字那一格時的提問框（#7801）。畫面取自真的 Claude Code 2.1.358（寬 40、60、80），只改了題目的字。
use super::*;
use ClaudeScreenKind as K;

fn nums(text: &str) -> Vec<u32> {
    phone_options_full(&classify(text).unwrap()).iter().map(|o| o.n).collect()
}

/// 題目裡的「Type something」都不能帶過去，也不能多出頁尾
fn shown(text: &str) -> String {
    let t = phone_text(text).unwrap().text;
    assert!(!t.contains("Type something") && !t.contains("esc to cancel") && !t.contains("Vim"), "{t}");
    t
}

const SINGLE_60: &str = r#"────────────────────────────────────────────────────────────
  Ask  先做哪一個？   還要哪幾個？   Submit

  先做哪一個？
  ❯ 1. 登入
       登入的說明
    2. 通知
       通知的說明
    3. Type something else

  ←/→ to switch · enter to select · esc to cancel
"#;

const SINGLE_60_FREE: &str = r#"────────────────────────────────────────────────────────────
  Ask  先做哪一個？   還要哪幾個？   Submit

  先做哪一個？
    1. 登入
       登入的說明
    2. 通知
       通知的說明
  ❯ 3. Type something else

  enter to submit · ctrl+g to edit in Vim · esc to cancel
"#;

const LONG_40: &str = r#"────────────────────────────────────────
  Ask · 這次要改登入

  │ 這次要改登入頁，舊的那一頁要不要留
  │ 著給還沒更新的人用？如果留著，兩邊
  │ 的文字要一起改，測試也要多跑一輪；
  │ 如果不留，舊版的人打開會直接看到更
  │ 新提示。你希望我用哪一種方式進行？
  ❯ 1. 留著
       留著的說明
    2. 不留
       不留的說明
    3. Type something else

  enter to select · esc to cancel
"#;

const LONG_40_FREE: &str = r#"────────────────────────────────────────
  Ask · 這次要改登入

  │ 這次要改登入頁，舊的那一頁要不要留
  │ 著給還沒更新的人用？如果留著，兩邊
  │ 的文字要一起改，測試也要多跑一輪；
  │ 如果不留，舊版的人打開會直接看到更
  │ 新提示。你希望我用哪一種方式進行？
    1. 留著
       留著的說明
    2. 不留
       不留的說明
  ❯ 3. Type something else

  enter to submit · ctrl+g to edit in
  Vim · esc to cancel
"#;

const MULTI_40: &str = r#"────────────────────────────────────────
  Ask · 要裝哪幾個？

  要裝哪幾個？
  ❯ 1. [ ] 前端
           前端的說明
    2. [ ] 後端
           後端的說明
    3. [ ] 資料庫
           資料庫的說明
    4. [ ] Type something else
       Submit

  space to toggle · esc to cancel
"#;

const MULTI_40_FREE: &str = r#"────────────────────────────────────────
  Ask · 要裝哪幾個？

  要裝哪幾個？
    1. [ ] 前端
           前端的說明
    2. [ ] 後端
           後端的說明
    3. [ ] 資料庫
           資料庫的說明
  ❯ 4. [ ] Type something else
       Submit

  enter to confirm · ctrl+g to edit in
  Vim · esc to cancel
"#;

const MULTI_40_SUBMIT: &str = r#"────────────────────────────────────────
  Ask · 要裝哪幾個？

  要裝哪幾個？
    1. [ ] 前端
           前端的說明
    2. [ ] 後端
           後端的說明
    3. [ ] 資料庫
           資料庫的說明
    4. [ ] Type something else
  ❯    Submit

  enter to confirm · esc to cancel
"#;

const MULTI_60_FREE: &str = r#"────────────────────────────────────────────────────────────
  Ask · 要裝哪幾個？

  要裝哪幾個？
    1. [ ] 前端
           前端的說明
    2. [ ] 後端
           後端的說明
    3. [ ] 資料庫
           資料庫的說明
  ❯ 4. [ ] Type something else
       Submit

  enter to confirm · ctrl+g to edit in Vim · esc to cancel
"#;

const MULTI_60_TYPED: &str = r#"────────────────────────────────────────────────────────────
  Ask · 要裝哪幾個？

  要裝哪幾個？
    1. [ ] 前端
           前端的說明
    2. [ ] 後端
           後端的說明
    3. [ ] 資料庫
           資料庫的說明
  ❯ 4. [✔] abc
       Submit

  enter to confirm · ctrl+g to edit in Vim · esc to cancel
"#;

const SINGLE_80_TYPED: &str = r#"────────────────────────────────────────────────────────────────────────────────
  Ask  先做哪一個？   還要哪幾個？   Submit

  先做哪一個？
    1. 登入
       登入的說明
    2. 通知
       通知的說明
  ❯ 3. 11很長的一段回答打到要換行很長的一段回答打到要換行很長的一段回答打到要
       換行很長的一段回答打到要換行

  ↑/↓ to navigate · enter to submit · ctrl+g to edit in Vim · esc to cancel
"#;

const SINGLE_80_LEFT: &str = r#"────────────────────────────────────────────────────────────────────────────────
  Ask  先做哪一個？   還要哪幾個？   Submit

  先做哪一個？
    1. 登入
       登入的說明
  ❯ 2. 通知
       通知的說明
    3. 11

  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel
"#;

#[test]
fn 頁尾少了上下鍵或折成兩行_單選照樣有按鈕_要打字那項不給() {
    for text in [SINGLE_60, SINGLE_60_FREE, LONG_40, LONG_40_FREE] {
        let s = classify(text).unwrap();
        assert_eq!((s.kind, s.submit), (K::Question, None), "{text}");
        assert_eq!(nums(text).len(), 0, "單選走舊的選項欄");
        assert_eq!(phone_options(&s, true).iter().map(|o| o.n).collect::<Vec<_>>(), vec![1, 2]);
    }
    assert_eq!(shown(SINGLE_60), shown(SINGLE_60_FREE), "游標在哪不算內容變了");
    assert_eq!(shown(LONG_40), shown(LONG_40_FREE));
    assert!(shown(LONG_40).starts_with("這次要改登入頁") && shown(LONG_40).contains("你希望我用哪一種方式進行？"));
}

#[test]
fn 頁尾少了上下鍵或折成兩行_多選的送出還是獨立一顆() {
    for (text, cursor) in [(MULTI_40, 0), (MULTI_40_FREE, 3), (MULTI_40_SUBMIT, 4), (MULTI_60_FREE, 3)] {
        let s = classify(text).unwrap();
        assert_eq!((s.kind, s.submit, s.cursor), (K::Question, Some(5), cursor), "{text}");
        assert_eq!(nums(text), vec![1, 2, 3, 5]);
        assert_eq!(shown(text), shown(MULTI_40));
    }
}

#[test]
fn 那一格打了字_看得到題目_字不帶過去_還在打字就不給按() {
    let left = classify(SINGLE_80_LEFT).unwrap();
    assert_eq!((left.kind, left.cursor), (K::Question, 1), "游標已經離開：按數字有用");
    assert_eq!(phone_options(&left, true).iter().map(|o| o.n).collect::<Vec<_>>(), vec![1, 2]);
    for (text, typed) in [(SINGLE_80_LEFT, "3. 11"), (SINGLE_80_TYPED, "很長的一段回答"), (MULTI_60_TYPED, "abc")] {
        assert!(text.contains(typed) && !shown(text).contains(typed), "打到一半的字不送到手機");
    }
    for text in [SINGLE_80_TYPED, MULTI_60_TYPED] {
        let s = classify(text).unwrap();
        assert_eq!(s.kind, K::QuestionView, "{text}");
        assert!(phone_options(&s, true).is_empty() && phone_options_full(&s).is_empty());
    }
}

#[test]
fn 頁尾有認不得的字_或打了字卻沒有標題列_都不當提問框() {
    for text in [SINGLE_60.replace("enter to select", "press any key"), SINGLE_60.replace(" · esc to cancel", ""), SINGLE_80_LEFT.replace("  Ask  ", "  Foo  ")] {
        assert!(!matches!(classify(&text).map(|s| s.kind), Some(K::Question | K::QuestionView)), "{text}");
    }
    let outdented = SINGLE_80_TYPED.replace("       換行很長", " 換行很長");
    assert!(!matches!(classify(&outdented).map(|s| s.kind), Some(K::Question | K::QuestionView)), "折行沒有縮排的不算同一格");
}

#[test]
fn 可以按數字的最後一項() {
    for (text, last) in [(SINGLE_60_FREE, 1), (MULTI_40_FREE, 2), (MULTI_40_SUBMIT, 2)] {
        let s = classify(text).unwrap();
        assert!(question_digit_rows(&s) == Some(last) && s.cursor > last);
    }
    assert_eq!(question_digit_rows(&classify(MULTI_60_TYPED).unwrap()), None);
}
