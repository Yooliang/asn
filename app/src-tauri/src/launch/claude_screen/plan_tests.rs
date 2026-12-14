//! 計畫核准畫面（#2439 ④）：怎麼認、給哪些按鈕、畫面和計畫檔要對得上。畫面用實際抓下來的樣本。
use super::*;
use ClaudeScreenKind as K;

const FILE: &str = "# 計畫\n\n## Context\n\n把設定頁的字改短。\n\n- 改兩句\n";

fn sample() -> String {
    include_str!("../../../tests/fixtures/term-screens/claude-plan-approval.txt").replace("\r\n", "\n")
}

fn kind(text: &str) -> Option<K> {
    classify(text).map(|s| s.kind)
}

#[test]
fn 真實畫面_認得出來_框裡只放兩個同意_舊版手機沒有按鈕() {
    let s = classify(&sample()).unwrap();
    assert_eq!((s.kind, s.cursor, s.allow_once, s.deny), (K::PlanApproval, 0, None, None));
    assert_eq!(s.options.len(), 3);
    assert!(phone_options(&s, true).is_empty());
    let full: Vec<(u32, String, OptionKind)> = phone_options_full(&s).into_iter().map(|o| (o.n, o.label, o.kind)).collect();
    assert_eq!(full, vec![(1, "Yes, and use auto mode".into(), OptionKind::AllowAlways), (2, "Yes, manually approve edits".into(), OptionKind::AllowAlways)]);
    assert!(goes_to_phone(status_code(s.kind)));
    assert_eq!(status_code(s.kind), "plan_approval");
    // 全文在檔案裡，光看畫面不給文字
    assert_eq!(phone_text(&sample()), None);
}

#[test]
fn 取出畫面寫的路徑與露出來的開頭() {
    let p = plan_screen(&sample()).unwrap();
    assert_eq!(p.path, r"~\.claude\plans\<plan>.md");
    assert!(p.preview.iter().any(|l| l == "計畫") && p.preview.iter().any(|l| l == "Context"), "{:?}", p.preview);
}

#[test]
fn 對不上樣本的畫面不算計畫核准() {
    for (from, to) in [
        ("Claude has written up a plan", "Claude has a plan"),
        ("Here is Claude's plan:", "Plan:"),
        (r"~\.claude\plans\<plan>.md", r"~\.claude\plans\<plan>.txt"),
        ("2. Yes, manually approve edits", "2. No, keep planning"),
        ("3. Tell Claude what to change", "3. Yes, and bypass permissions"),
        ("❯ 1.", "  1."),
        ("  2. Yes", "❯ 2. Yes"),
        ("     2. Yes", "     4. Yes"),
    ] {
        let text = sample().replace(from, to);
        assert_ne!(text, sample(), "{from} 沒換到");
        assert_ne!(kind(&text), Some(K::PlanApproval), "{from} → {to}");
    }
    // 底下又有輸入框：框已經收掉了
    let closed = format!("{}\n● 好\n\n──────────────\n❯ \n──────────────\n  ? for shortcuts\n", sample());
    assert_ne!(kind(&closed), Some(K::PlanApproval));
}

#[test]
fn 檔案和畫面對得上才給全文_檔案或選項變了雜湊不同() {
    let p = plan_screen(&sample()).unwrap();
    let t = plan_text(&p, FILE).unwrap();
    assert!(t.complete && t.text.contains("把設定頁的字改短。") && t.text.contains("- 改兩句"), "{}", t.text);
    assert!(t.text.starts_with("Here is Claude's plan:") && t.text.ends_with("Would you like to proceed?"), "{}", t.text);
    assert_ne!(plan_text(&p, &format!("{FILE}再加一步\n")).unwrap().bind, t.bind);
    let mut other = p.clone();
    other.options[0].label = "Yes, and bypass permissions".into();
    assert_ne!(plan_text(&other, FILE).unwrap().bind, t.bind);
    // 別份計畫、開頭多了畫面上沒有的東西、空檔：不給
    for wrong in ["# 別的計畫\n\n## Context\n", "先做這件事\n\n# 計畫\n\n## Context\n", "# 計畫\n\n沒有那一段\n", ""] {
        assert_eq!(plan_text(&p, wrong), None, "{wrong}");
    }
}

#[test]
fn 藏字與控制字元不進全文() {
    let p = plan_screen(&sample()).unwrap();
    let t = plan_text(&p, "# 計畫\n\n## Context\n\n刪\u{202e}掉\u{200b}暫存\u{1b}\n").unwrap();
    assert!(t.text.contains("刪掉暫存"), "{:?}", t.text);
}
