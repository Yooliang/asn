//! Claude Code 2.1.352 到 2.1.358 的問答框與計畫核准畫面（#7801）：選項和最底下那行說明中間多一行空白、多選題的下一題是「Next」。
use super::*;
use ClaudeScreenKind as K;

macro_rules! shot {
    ($f:literal) => {
        include_str!(concat!("../../../tests/fixtures/term-screens/", $f)).replace("\r\n", "\n")
    };
}

fn buttons(s: &ClaudeScreen) -> Vec<(u32, String)> {
    phone_options_full(s).into_iter().map(|o| (o.n, o.label)).collect()
}

fn pairs(v: &[(u32, &str)]) -> Vec<(u32, String)> {
    v.iter().map(|(n, l)| (*n, l.to_string())).collect()
}

#[test]
fn 多選題_送出是獨立一顆() {
    let text = shot!("claude-ask-multi-submit.txt");
    let s = classify(&text).unwrap();
    assert_eq!((s.kind, s.submit, s.cursor), (K::Question, Some(4), 0));
    assert_eq!(s.question, "哪幾個平台要支援？");
    assert_eq!(buttons(&s), pairs(&[(1, "[ ] Windows 桌機"), (2, "[ ] Linux 主機"), (4, "Submit")]));
    let shown = phone_text(&text).unwrap().text;
    assert!(!shown.contains("Type something") && shown.starts_with("哪幾個平台要支援？") && shown.ends_with("Submit"), "{shown}");
}

#[test]
fn 後面還有題目時_下一題是獨立一顆_游標停在哪都一樣() {
    let on_free = shot!("claude-ask-multi-next.txt");
    let on_next = on_free.replace("  ❯ 4.", "    4.").replace("       Next", "  ❯    Next").replace(" · ctrl+g to edit in Vim", "");
    for (text, cursor) in [(&on_free, 3), (&on_next, 4)] {
        let s = classify(text).unwrap();
        assert_eq!((s.kind, s.submit, s.cursor), (K::Question, Some(5), cursor));
        assert_eq!(buttons(&s).last().unwrap(), &(5, "Next".to_string()));
        assert!(!buttons(&s).iter().any(|o| o.0 == 4), "要自己打字的那一列不給按鈕");
    }
    assert_eq!(phone_text(&on_free).unwrap().text, phone_text(&on_next).unwrap().text);
}

#[test]
fn 題目折成好幾行_手機看得到整題_左邊的直線不帶過去() {
    let text = shot!("claude-ask-long-question.txt");
    let s = classify(&text).unwrap();
    assert_eq!((s.kind, s.submit, phone_options(&s, true).len()), (K::Question, None, 2));
    let shown = phone_text(&text).unwrap().text;
    for part in ["這次要改登入頁", "你希望我用哪一種方式進行？", "補充：之前那次一起改"] {
        assert!(shown.contains(part) && s.question.contains(part), "{part}：{shown}");
    }
    assert!(!shown.contains('│') && !shown.contains("Ask ·") && !shown.contains("Type something"), "{shown}");
}

#[test]
fn 計畫核准的短問句也認得_同意都要按住_要打字那項不給() {
    let text = shot!("claude-plan-approval-short.txt");
    let s = classify(&text).unwrap();
    assert_eq!((s.kind, s.cursor), (K::PlanApproval, 0));
    let full = phone_options_full(&s);
    assert_eq!(full.iter().map(|o| o.n).collect::<Vec<_>>(), vec![1, 2]);
    assert!(full.iter().all(|o| o.kind == OptionKind::AllowAlways));
    let p = plan_screen(&text).unwrap();
    assert_eq!(p.path, "~/.claude/plans/<plan>.md");
    let t = plan_text(&p, "## 計畫\n1. 先改登入頁\n2. 再補測試\n3. 最後更新說明\n").unwrap();
    assert!(t.text.contains("2. 再補測試") && t.text.ends_with("Would you like to proceed?"), "{}", t.text);
    let older: String = text.trim_end().trim_end_matches('─').lines().map(|l| format!("  {l}\n")).collect();
    assert_eq!(classify(&older).unwrap().kind, K::PlanApproval, "2.1.352：多縮排兩格、底下沒有分隔線");
    let on_feedback = text.replace(" ❯ 1.", "   1.").replace("   3. Tell", " ❯ 3. Tell");
    assert_eq!(classify(&on_feedback).unwrap().kind, K::PlanApproval, "游標停在要打字那項，框還在");
}
