use super::unknown::{keep, menu_of, question, spans_in, wanted};
use super::{Readings, HOUR_MS};
use crate::launch::menu_screen::{maybe_asking, menu, pointed};
use std::sync::Mutex;

const ODD: &str = "● Working in /home/bob/site\n\n  Which branch should I use? password: hunter2\n\n    main\n  ❯ release\n    hotfix\n      keeps the old numbers\n\n  3 branches found\n";
const SAID: &str = r#"{"waiting": true, "options": [{"from": 5, "to": 5}, {"from": 6, "to": 6}, {"from": 7, "to": 8}]}"#;

#[test]
fn _8930_認不出來的畫面_ai_指出哪幾行是選項_核對過才有按鈕() {
    let odd = ODD.replace("branches", "lines");
    assert!(menu(&odd).is_none() && menu_of(&odd).is_none());
    assert!(keep(&odd, SAID));
    let m = menu_of(&odd).unwrap();
    assert_eq!(m.rows.iter().map(|r| (r.n, r.label.as_str())).collect::<Vec<_>>(), [(1, "main"), (2, "release"), (3, "hotfix keeps the old numbers")]);
    assert_eq!((m.cursor, m.numbered), (Some(1), false), "沒有編號，照方向鍵那條路走");
    assert!(m.text.contains("Which branch") && !m.text.contains('❯'));
    let moved = odd.replace("    main\n  ❯ release", "  ❯ main\n    release");
    assert_eq!(menu_of(&moved).unwrap().cursor, Some(0), "游標動了還是同一個畫面");
    assert!(menu_of(&odd.replace("hotfix", "hotfix2")).is_none(), "內容變了就不算");
}

#[test]
fn _8930_ai_指錯了就不給按鈕() {
    let ok = [(5, 5), (6, 6), (7, 8)];
    assert!(pointed(ODD, &ok).is_some());
    for (why, spans) in [
        ("只有一個", vec![(6, 6)]),
        ("沒有游標那一列", vec![(7, 7), (8, 8)]),
        ("順序倒過來", vec![(6, 6), (5, 5)]),
        ("中間漏了一列", vec![(5, 5), (7, 7)]),
        ("行號不存在", vec![(6, 6), (70, 70)]),
        ("指到空行", vec![(4, 5), (6, 6)]),
        ("從第零行開始", vec![(0, 0), (6, 6)]),
    ] {
        assert!(pointed(ODD, &spans).is_none(), "{why}");
    }
    let far = format!("{ODD}{}", "  more output\n".repeat(40));
    assert!(pointed(&far, &ok).is_none(), "不在畫面底部");
    assert!(pointed(&format!("{ODD}\n› \n  ? for shortcuts\n"), &ok).is_none(), "下面還有輸入框");
    assert!(pointed(&format!("{ODD}\n  ? for shortcuts\n"), &ok).is_none(), "游標沒畫出來，下面寫著可以打字");
    assert!(pointed(&ODD.replace("  ❯ release", "  ❯ [ ] release"), &ok).is_none(), "可以複選的只給看");
    assert!(pointed(&ODD.replace("    hotfix", "  ❯ hotfix"), &ok).is_none(), "兩個游標");
}

#[test]
fn _8930_畫面底部不像選單的不問_同一個畫面只問一次_關掉就不問() {
    for idle in ["› Explain this codebase\n\n  ? for shortcuts", "all done\n\n> \n", "✳ Thinking… (12s · esc to interrupt)\n", include_str!("../../../tests/fixtures/term-screens/grok-ask-options.txt")] {
        assert!(wanted(&Mutex::new(Readings::new()), true, idle, 0).is_none(), "{idle}");
    }
    let typed_before = "› fix the login page\n  and the sign-up page\n\n● Done.\n\n";
    assert!(maybe_asking(typed_before));
    for empty in ["›", "› ", "│ ›                    │"] {
        assert!(!maybe_asking(&format!("{typed_before}{empty}\n  gpt-5 · 80% left")), "下面是空的輸入框，在等人打字：{empty}");
    }
    let known = include_str!("../../../tests/fixtures/term-screens/codex-approve-command.txt");
    assert!(maybe_asking(known) && menu(known).is_some() && wanted(&Mutex::new(Readings::new()), true, known, 0).is_none(), "規則認得的不用問");
    assert!(maybe_asking(ODD));
    let all = Mutex::new(Readings::new());
    assert!(wanted(&all, false, ODD, 0).is_none());
    let one = wanted(&all, true, ODD, 0).unwrap();
    assert!(wanted(&all, true, ODD, 1).is_none());
    all.lock().unwrap().finish(&one, None);
    assert!(wanted(&all, true, ODD, HOUR_MS).is_none(), "問過就不再問");
}

#[test]
fn _8930_問的時候每行編號_先遮過_回答說不是在等就不算() {
    let q = question(ODD).unwrap();
    assert_eq!(question(&ODD.replace("password: hunter2", "password hunter")), None, "可能還有密碼就不問");
    let long = format!("{}{ODD}", "old line\n".repeat(100));
    assert!(question(&long).unwrap().contains("106:   ❯ release") && !question(&long).unwrap().contains(" 1: old"));
    assert!(q.contains("6:   ❯ release") && q.contains("8:       keeps") && !q.contains("hunter2"), "{q}");
    assert_eq!(spans_in(SAID), Some(vec![(5, 5), (6, 6), (7, 8)]));
    assert_eq!(spans_in(&format!("Sure:\n{SAID}")), Some(vec![(5, 5), (6, 6), (7, 8)]));
    for no in [r#"{"waiting": false}"#, r#"{"waiting": "true", "options": []}"#, "no", r#"{"waiting": true, "options": [{"from": -1, "to": 2}]}"#] {
        assert_eq!(spans_in(no), None, "{no}");
    }
    assert!(!keep(ODD, r#"{"waiting": true, "options": [{"from": 6, "to": 6}]}"#));
}
