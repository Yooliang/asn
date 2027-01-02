use super::*;
use ClaudeScreenKind as K;

const RULE: &str = "────────────────────────────────────────────────────────────";
const FOOT: &str = "Enter to select · ↑/↓ to navigate · Esc to cancel";

fn page(tab: &str, q: &str, rows: &str, chat: u32, foot: &str) -> String {
    format!("● 上面的對話 rm -rf x\n{RULE}\n{tab}\n\n{q}\n\n{rows}\n{RULE}\n  {chat}. Chat about this\n\n{foot}\n")
}
fn single() -> String {
    page(" ☐ 顏色", "你喜歡哪種顏色？", "❯ 1. 紅\n     紅色\n  2. 綠\n     綠色\n  3. 藍\n     藍色\n  4. Type something.", 5, FOOT)
}
fn multi() -> String {
    page("←  ☐ 水果  ✔ Submit  →", "你想吃哪些水果？", "❯ 1. [ ] 蘋果\n         蘋果\n  2. [ ] 香蕉\n         香蕉\n  3. [ ] Type something\n     Submit", 4, FOOT)
}
fn two() -> String {
    page("←  ☐ Q one  ☐ Q two  ✔ Submit  →", "Q one?", "❯ 1. Alpha\n     Alpha\n  2. Beta\n     Beta\n  3. Type something.", 4, "Enter to select · Tab/Arrow keys to navigate · Esc to cancel")
}
fn labels(s: &ClaudeScreen) -> Vec<(u32, String)> {
    s.options.iter().map(|o| (o.n, o.label.clone())).collect()
}

#[test]
fn 單選_最底下多一條嵌著視窗名字的分隔線也認得() {
    // ASN 開的夥伴都有名字：Claude 在頁尾下面再畫一條「─── 名字 ─」（40家用 實機，#863 第 6 項）
    let named = format!("{}────────── wake-test3 ─\n", single());
    let s = classify(&named).expect("帶名字線的選項框");
    assert_eq!(s.kind, ClaudeScreenKind::Question);
    assert_eq!(labels(&s), vec![(1, "紅".to_string()), (2, "綠".to_string()), (3, "藍".to_string())]);
    let t = phone_text(&named).expect("手機看得到題目");
    assert!(t.text.contains("你喜歡哪種顏色？") && !t.text.contains("wake-test3"), "{}", t.text);
    assert!(!t.text.contains("Type something") && t.text.contains("藍色"), "自由輸入那一行不放、選項照留：{}", t.text);
}

#[test]
fn 單選_選項全部給_不含自由輸入和聊天列() {
    let s = classify(&single()).unwrap();
    assert_eq!(s.kind, ClaudeScreenKind::Question);
    assert_eq!(s.question, "你喜歡哪種顏色？");
    assert_eq!(labels(&s), vec![(1, "紅".to_string()), (2, "綠".to_string()), (3, "藍".to_string())]);
    assert_eq!(phone_options(&s, true).len(), 3);
}

#[test]
fn 多選_看得到不能按() {
    let s = classify(&multi()).unwrap();
    assert_eq!(s.kind, ClaudeScreenKind::QuestionView);
    assert!(phone_options(&s, true).is_empty());
    assert!(goes_to_phone(status_code(s.kind)));
}

#[test]
fn 多選_沒有標題列的提交也算多選_靠勾選框判斷() {
    let t = page(" ☐ 水果", "q", "❯ 1. [ ] 蘋果\n  2. [✔] 香蕉\n  3. Type something.", 4, FOOT);
    assert_eq!(classify(&t).unwrap().kind, ClaudeScreenKind::QuestionView);
}

#[test]
fn 一次多題_看得到不能按() {
    let s = classify(&two()).unwrap();
    assert_eq!(s.kind, ClaudeScreenKind::QuestionView);
    assert!(phone_options(&s, true).is_empty());
}

#[test]
fn 游標停在自由輸入或聊天列_不能按() {
    let t = page(" ☐ 色", "q", "  1. 紅\n❯ 2. Type something.", 3, FOOT);
    assert_eq!(classify(&t).unwrap().kind, ClaudeScreenKind::QuestionView);
    let t = format!("x\n{RULE}\n ☐ 色\n\nq\n\n  1. 紅\n  2. Type something.\n{RULE}\n❯ 3. Chat about this\n\n{FOOT}\n");
    assert_eq!(classify(&t).unwrap().kind, ClaudeScreenKind::QuestionView);
    let t = page(" ☐ 色", "q", "❯ 1. 紅\n  2. Type something.", 3, "Enter to select · ↑/↓ to navigate · ctrl+g to edit in Notepad · Esc to cancel");
    assert_ne!(classify(&t).unwrap().kind, ClaudeScreenKind::Question);
}

#[test]
fn 打字之後_確認頁_對不上的都不給按鈕() {
    // 自由輸入打了字：最後一列不再是 Type something
    let t = page(" ☐ 色", "q", "  1. 紅\n❯ 2. abc", 3, FOOT);
    assert_eq!(classify(&t).unwrap().kind, ClaudeScreenKind::Attention);
    // Review 頁：頁尾不同，也有編號
    let t = format!("{RULE}\nReview your answers\n\n q → a\n\n❯ 1. Submit answers\n  2. Cancel\n");
    assert_ne!(classify(&t).map(|s| s.kind), Some(ClaudeScreenKind::Question));
    // 編號不連續、兩個游標、聊天列編號不對
    for t in [
        page(" ☐ 色", "q", "❯ 1. 紅\n  3. Type something.", 4, FOOT),
        page(" ☐ 色", "q", "❯ 1. 紅\n❯ 2. 綠\n  3. Type something.", 4, FOOT),
        page(" ☐ 色", "q", "❯ 1. 紅\n  2. Type something.", 9, FOOT),
        page("不是標題列", "q", "❯ 1. 紅\n  2. Type something.", 3, FOOT),
    ] {
        assert_ne!(classify(&t).map(|s| s.kind), Some(ClaudeScreenKind::Question), "{t}");
    }
}

#[test]
fn 模型照抄選項框_底下有輸入框_不算() {
    let t = format!("{}\n{RULE}\n❯ \n{RULE}\n  ? for shortcuts\n", single().trim_end());
    assert_ne!(classify(&t).map(|s| s.kind), Some(ClaudeScreenKind::Question));
}

#[test]
fn 問題裡有編號_選項文字像權限框_都不會弄錯() {
    let t = page(" ☐ 色", "1. 第一點\n2. 第二點", "❯ 1. Yes\n  2. No\n  3. Type something.", 4, FOOT);
    let s = classify(&t).unwrap();
    assert_eq!(s.kind, ClaudeScreenKind::Question, "不是權限框");
    assert_eq!(s.allow_once, None);
    assert_eq!(labels(&s), vec![(1, "Yes".to_string()), (2, "No".to_string())]);
}

#[test]
fn 傳到手機的文字只有框_不含上方對話() {
    let p = phone_text(&single()).unwrap();
    assert!(p.complete);
    assert!(p.text.contains("你喜歡哪種顏色") && p.text.contains("紅色"));
    assert!(!p.text.contains("rm -rf"), "{}", p.text);
    assert!(!p.text.contains("Chat about this"));
}

#[test]
fn 游標位置不同_其餘相同_手機文字相同() {
    let at1 = single();
    let at2 = at1.replace("❯ 1. 紅", "  1. 紅").replace("  2. 綠", "❯ 2. 綠");
    let at3 = at1.replace("❯ 1. 紅", "  1. 紅").replace("  3. 藍", "❯ 3. 藍");
    assert_ne!(at1, at2, "前提：兩個畫面真的不一樣");
    for t in [&at2, &at3] {
        assert_eq!(classify(t).unwrap().kind, ClaudeScreenKind::Question, "前提：游標移動後還是單選");
    }
    let base = phone_text(&at1).unwrap();
    assert!(!base.text.contains(CURSOR), "文字裡不留游標：{}", base.text);
    assert!(base.text.contains("1. 紅") && base.text.contains("2. 綠"));
    assert_eq!(phone_text(&at2).unwrap(), base);
    assert_eq!(phone_text(&at3).unwrap(), base);
}

#[test]
fn 選項不同_手機文字不同() {
    let base = phone_text(&single()).unwrap();
    assert_ne!(phone_text(&single().replace("2. 綠", "2. 黃")).unwrap().text, base.text, "選項改字");
    assert_ne!(phone_text(&single().replace("你喜歡哪種顏色", "你討厭哪種顏色")).unwrap().text, base.text, "題目改字");
}

#[test]
fn 內容太長不給按鈕() {
    let s = classify(&single()).unwrap();
    assert!(phone_options(&s, false).is_empty());
}

const SCROLLED_MORE: &str = include_str!("../../../tests/fixtures/term-screens/claude-permission-scrolled-more-lines.txt");

#[test]
fn 捲動過的長指令權限框_選項下方有更多行的提示_仍判成權限框_不完整_只給拒絕() {
    // #2256：擁有者截圖。標題捲出畫面、安全提示帶左邊框、選項只有 Yes／No、選項下方 `↑ 10 more lines`、頁尾很長
    let text = SCROLLED_MORE.replace("\r\n", "\n");
    let s = classify(&text).expect("認得出權限框");
    assert_eq!(s.kind, K::Permission);
    assert_eq!(s.question, "Do you want to proceed?");
    let opts: Vec<(u32, &str)> = s.options.iter().map(|o| (o.n, o.label.as_str())).collect();
    assert_eq!(opts, vec![(1, "Yes"), (2, "No")], "「↑ 10 more lines」不能併進最後一個選項");
    assert_eq!(s.deny, Some(2));
    let p = permission_text(&text).unwrap();
    assert!(!p.complete, "標題捲出、還有更多行：不完整");
    let old: Vec<u32> = phone_options(&s, p.complete).iter().map(|o| o.n).collect();
    assert_eq!(old, vec![2], "舊手機只給拒絕");
}

#[test]
fn 有_more_lines_提示的畫面算不完整_沒有的照舊() {
    for ok in ["↑ 10 more lines", "  ↓ 1 more line", "↑ 3 more lines  "] {
        assert!(is_elision_line(ok), "{ok:?}");
    }
    for no in ["echo '↑ 3 more lines' > x", "more lines", "↑ more lines"] {
        assert!(!is_elision_line(no), "{no:?}");
    }
}

#[test]
fn 框頂端看得到_但選項下方還有更多行_一樣不完整() {
    let rule = "─".repeat(60);
    let page = |tail: &str| format!("{rule}\n Bash command\n mkdir x\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n{tail}Esc to cancel · Tab to amend\n");
    assert!(permission_text(&page("")).unwrap().complete, "對照：沒有提示就是完整");
    assert!(!permission_text(&page("↑ 3 more lines\n")).unwrap().complete);
}

#[test]
fn 一般對話裡有_proceed_和_yes_但沒有頁尾_不判成權限框() {
    let text = "● 我想問你：\n\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n\n● 等你回答\n";
    assert!(classify(text).is_none_or(|s| s.kind != K::Permission));
    let text2 = "Do you want to proceed?\n  1. Yes\n  2. No\n↑ 3 more lines\n";
    assert!(classify(text2).is_none_or(|s| s.kind != K::Permission));
}

#[test]
fn 只有_more_lines_沒有選項_不判成權限框() {
    let text = "● 輸出：\n  ⎿  ↑ 3 more lines\n↑ 3 more lines\nEsc to cancel · Tab to amend\n";
    assert!(classify(text).is_none_or(|s| s.kind != K::Permission));
}

#[test]
fn 頁尾折成兩行也認得() {
    let text = SCROLLED_MORE.replace("\r\n", "\n").replace("Tab to amend · ctrl+x", "Tab to amend ·\nctrl+x");
    let s = classify(&text).expect("認得出權限框");
    assert_eq!(s.kind, K::Permission);
    assert_eq!(s.options.len(), 2);
}

const TAB_FOOTER: &str = include_str!("../../../tests/fixtures/term-screens/claude-permission-tab-footer.txt");

#[test]
fn 頁尾以_tab_to_amend_開頭的新權限框認得出來_指令收起來仍算不完整() {
    let text = TAB_FOOTER.replace("\r\n", "\n");
    let s = classify(&text).expect("認得出權限框");
    assert_eq!(s.kind, K::Permission);
    let opts: Vec<(u32, &str)> = s.options.iter().map(|o| (o.n, o.label.as_str())).collect();
    assert_eq!(opts, vec![(1, "Yes"), (2, "No")]);
    assert!(!permission_text(&text).unwrap().complete);
    let full: Vec<(u32, OptionKind)> = phone_options_full(&s).iter().map(|o| (o.n, o.kind)).collect();
    assert_eq!(full, vec![(1, OptionKind::AllowOnce), (2, OptionKind::Deny)]);
}

#[test]
fn 選項下面的行不看寫什麼_只要比選項文字靠左() {
    let base = TAB_FOOTER.replace("\r\n", "\n");
    for tail in ["Press y to say something new", " ? for help · whatever comes next", "好的，下一版的頁尾"] {
        let text = base.replace("Tab to amend · ctrl+x r to report unwanted prompt", tail);
        assert_eq!(classify(&text).map(|s| s.kind), Some(K::Permission), "{tail}");
    }
    for tail in ["● 好的，我來處理", "  ⎿  done", "✻ Working"] {
        let text = base.replace("Tab to amend · ctrl+x r to report unwanted prompt", tail);
        assert!(classify(&text).is_none_or(|s| s.kind != K::Permission), "{tail}");
    }
}

#[test]
fn 頁尾折到第三行也認得_但下面接了對話就不算() {
    let base = SCROLLED_MORE.replace("\r\n", "\n");
    // 窄視窗把頁尾折在單字中間：最後一行只剩「background agents」
    let folded = base.replace("to stop background agents", "to stop\nbackground agents");
    assert_eq!(classify(&folded).map(|s| s.kind), Some(K::Permission));
    for tail in ["● 好的，我來處理", "⎿  running build…\nstill running"] {
        let text = base.replace("background agents\n", &format!("background agents\n{tail}\n"));
        assert!(classify(&text).is_none_or(|s| s.kind != K::Permission), "頁尾後接：{tail}");
    }
}

#[test]
fn more_lines_標記最多認兩行_連著三行不判成權限框() {
    let base = SCROLLED_MORE.replace("\r\n", "\n");
    let two = base.replace("↑ 10 more lines\n", "↑ 10 more lines\n↓ 2 more lines\n");
    assert_eq!(classify(&two).map(|s| s.kind), Some(K::Permission));
    let three = base.replace("↑ 10 more lines\n", "↑ 10 more lines\n↑ 9 more lines\n↑ 8 more lines\n");
    assert!(classify(&three).is_none_or(|s| s.kind != K::Permission));
}

#[test]
fn 有游標_沒頁尾_沒輸入框_結尾是_more_lines_仍判成權限框_與沒有標記時一致() {
    // 二審點出的情況：Claude 偶爾不畫頁尾。有沒有 more lines 標記，判斷要一樣（舊行為沒頁尾也判成權限框）
    let without = "Do you want to proceed?\n❯ 1. Yes\n  2. No\n";
    let with = "Do you want to proceed?\n❯ 1. Yes\n  2. No\n↑ 10 more lines\n";
    assert_eq!(classify(without).map(|s| s.kind), Some(K::Permission));
    assert_eq!(classify(with).map(|s| s.kind), Some(K::Permission));
    assert!(!permission_text(with).expect("有權限框文字").complete, "有 more lines 就標不完整");
}

#[test]
fn 只有認得的代號才傳到手機() {
    assert!(!goes_to_phone(status_code(ClaudeScreenKind::UsageLimit)));
    assert!(goes_to_phone(status_code(ClaudeScreenKind::Login)), "登入在能力閘門通過後才建請求，清單本身放行");
}

#[test]
fn 新版自由輸入列叫_Type_something_else_多選照樣認得_不給數字鈕() {
    let t = page("←  ☐ 水果  ✔ Submit  →", "你想吃哪些水果？", "❯ 1. [ ] 丙\n  2. [ ] 丁\n  3. [ ] Type something else\n     Submit", 4, FOOT);
    let s = classify(&t).unwrap();
    assert_eq!(s.kind, K::QuestionView);
    assert_eq!(labels(&s), vec![(1, "[ ] 丙".to_string()), (2, "[ ] 丁".to_string())]);
    assert!(phone_options(&s, true).is_empty(), "多選按數字只是勾選，不給按鈕");
    let text = phone_text(&t).unwrap().text;
    assert!(!text.contains("Type something"), "{text}");
}

#[test]
fn 新版單選自由輸入列帶點或不帶點_都不會讓選項黏成一顆() {
    for last in ["Type something else.", "Type something else"] {
        let t = page(" ☐ 色", "q", &format!("❯ 1. 紅\n  2. 綠\n  3. {last}"), 4, FOOT);
        let s = classify(&t).unwrap();
        assert!(matches!(s.kind, K::Question | K::QuestionView), "{last}");
        assert_eq!(labels(&s), vec![(1, "紅".to_string()), (2, "綠".to_string())], "{last}");
    }
}

const NEW_FOOT: &str = "  ↑/↓ to navigate · space to toggle · esc to cancel";
const NEW_FOOT_SUBMIT: &str = "  ↑/↓ to navigate · enter to confirm · esc to cancel";

fn new_multi(first: &str, cursor: usize) -> String {
    let mark = |i: usize| if cursor == i { "❯ " } else { "  " };
    let submit = if cursor == 3 { "  ❯    Submit".to_string() } else { "       Submit".to_string() };
    let foot = if cursor == 3 { NEW_FOOT_SUBMIT } else { NEW_FOOT };
    format!("● 上面的對話\n  取畫面用\n  {}1. {first} 丙\n           選丙\n  {}2. [ ] 丁\n           選丁\n  {}3. [ ] Type something else\n{submit}\n{foot}\n", mark(0), mark(1), mark(2))
}

#[test]
fn 新版多選_沒有框線也認得_勾選項和_submit_給按鈕_自由輸入列沒有() {
    let t = new_multi("[ ]", 0);
    let s = classify(&t).unwrap();
    assert_eq!(s.kind, K::Question);
    assert_eq!(s.question, "取畫面用");
    assert_eq!(s.submit, Some(4));
    assert_eq!(s.cursor, 0);
    assert_eq!(labels(&s), vec![(1, "[ ] 丙 選丙".to_string()), (2, "[ ] 丁 選丁".to_string()), (3, "[ ] Type something else".to_string()), (4, "Submit".to_string())]);
    let ns: Vec<u32> = phone_options(&s, true).iter().map(|o| o.n).collect();
    assert_eq!(ns, vec![1, 2, 4], "自由輸入那一列（3）不給按鈕");
    let full: Vec<u32> = phone_options_full(&s).iter().map(|o| o.n).collect();
    assert_eq!(full, vec![1, 2, 4]);
    assert!(phone_options(&s, false).is_empty(), "沒讀完整不給按鈕");
}

#[test]
fn 新版多選_游標停在_submit_也是同一個框_手機文字不含游標與自由輸入() {
    let on_first = new_multi("[✔]", 0);
    let on_submit = new_multi("[✔]", 3);
    let s = classify(&on_submit).unwrap();
    assert_eq!((s.kind, s.submit, s.cursor), (K::Question, Some(4), 3));
    let (a, b) = (phone_text(&on_first).unwrap(), phone_text(&on_submit).unwrap());
    assert_eq!(a.text, b.text, "游標在哪不算內容");
    assert!(!a.text.contains("Type something") && a.text.contains("取畫面用") && a.text.contains("Submit"), "{}", a.text);
    assert_ne!(phone_text(&new_multi("[ ]", 0)).unwrap().text, a.text, "勾選狀態變了算內容變了");
}

#[test]
fn 新版多選_認不準的不給_缺頁尾_沒有勾選框_兩個游標() {
    assert!(classify(&new_multi("[ ]", 0).replace("space to toggle", "something else")).is_none_or(|s| s.submit.is_none()));
    assert!(classify(&new_multi("[ ]", 0).replace("[ ] 丙", "丙")).is_none_or(|s| s.submit.is_none()));
    assert!(classify(&new_multi("[ ]", 0).replace("       Submit", "  ❯    Submit")).is_none_or(|s| s.submit.is_none()));
}

const SAMPLE_FREE_CURSOR: &str = "  取畫面三\n    1. [ ] 丙\n           選丙\n    2. [ ] 丁\n           選丁\n  ❯ 3. [ ] Type something else\n       Submit\n  ↑/↓ to navigate · enter to confirm · ctrl+g to edit in Notepad · esc to cancel\n";
const SAMPLE_SINGLE: &str = "  Ask · 取畫面\n  取畫面四\n  ❯ 1. 丙\n       選丙\n    2. 丁\n       選丁\n    3. Type something else\n  ↑/↓ to navigate · enter to select · esc to cancel\n";

#[test]
fn 新版多選_游標在自由輸入列_底部多了_ctrl_g_也認得_游標位置照畫面算不看底部那句() {
    let s = classify(SAMPLE_FREE_CURSOR).unwrap();
    assert_eq!((s.kind, s.submit, s.cursor), (K::Question, Some(4), 2), "游標在第 3 列，不是 Submit");
    assert_eq!(phone_options(&s, true).iter().map(|o| o.n).collect::<Vec<_>>(), vec![1, 2, 4]);
    let on_submit = SAMPLE_FREE_CURSOR.replace("  ❯ 3. [ ] Type", "    3. [ ] Type").replace("       Submit", "  ❯    Submit");
    assert_eq!(classify(&on_submit).unwrap().cursor, 3);
    assert_eq!(phone_text(SAMPLE_FREE_CURSOR).unwrap().text, phone_text(&on_submit).unwrap().text);
}

#[test]
fn 新版單選_自由輸入列沒有句點也沒有_submit_選項照給_自由輸入列不給() {
    let s = classify(SAMPLE_SINGLE).unwrap();
    assert_eq!((s.kind, s.submit, s.cursor), (K::Question, None, 0));
    assert_eq!(s.question, "取畫面四");
    assert_eq!(labels(&s), vec![(1, "丙 選丙".to_string()), (2, "丁 選丁".to_string())]);
    assert_eq!(phone_options(&s, true).iter().map(|o| o.n).collect::<Vec<_>>(), vec![1, 2]);
    let text = phone_text(SAMPLE_SINGLE).unwrap().text;
    assert!(text.contains("取畫面四") && !text.contains("Type something"), "{text}");
    let on_free = SAMPLE_SINGLE.replace("  ❯ 1. 丙", "    1. 丙").replace("    3. Type", "  ❯ 3. Type");
    let v = classify(&on_free).unwrap();
    assert_eq!((v.kind, v.cursor), (K::Question, 2), "游標在自由輸入列：按鈕照給，送出前先移回選項（#7801）");
    assert_eq!(phone_options(&v, true).iter().map(|o| o.n).collect::<Vec<_>>(), vec![1, 2]);
}

#[test]
fn _5043_夥伴視窗最底下多一條嵌著名字的分隔線_多選照樣認得_送出是獨立一顆() {
    let base = "● 對話\n  Ask · 測試多選二\n  ❯ 1. [✔] 甲 / 選甲\n    2. [✔] 乙 / 選乙\n    3. [ ] 丙 / 選丙\n    4. [✔] Type something else\n       Submit\n  ↑/↓ to navigate · space to toggle · esc to cancel\n";
    for t in [base.to_string(), format!("{base}────────── xc-test-3284 ─\n"), format!("{base}\n────────── xc-test-3284 ─\n\n")] {
        let s = classify(&t).expect("多選題");
        assert_eq!((s.kind, s.submit), (K::Question, Some(5)), "{t}");
        assert_eq!(labels(&s).last(), Some(&(5, "Submit".to_string())), "{t}");
        let ns: Vec<u32> = phone_options_full(&s).iter().map(|o| o.n).collect();
        assert_eq!(ns, vec![1, 2, 3, 5], "自由輸入那一列（4）不給按鈕，送出另有一顆：{t}");
        let p = phone_text(&t).expect("手機文字");
        assert!(p.text.contains("測試多選二") && p.text.contains("Submit") && !p.text.contains("Type something"), "{}", p.text);
    }
}
