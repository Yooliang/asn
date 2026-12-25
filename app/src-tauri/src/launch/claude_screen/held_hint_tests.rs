use super::*;

fn hint() -> String {
    include_str!("../../../tests/fixtures/held-message/claude-held-message-hint.txt").replace("\r\n", "\n")
}

#[test]
fn _7828_選項下面多一行按鍵說明也認得出來_摘要與選項照舊() {
    let t = hint();
    assert!(t.trim_end().ends_with("esc to cancel"), "樣本最後一行要是按鍵說明");
    let s = classify(&t).expect("認得出外來訊息的框");
    assert_eq!(s.kind, ClaudeScreenKind::HeldMessage);
    assert_eq!(s.cursor, 0);
    let labels: Vec<&str> = s.options.iter().map(|o| o.label.as_str()).collect();
    assert_eq!(labels, ["Deny — drop it and tell the sender it was declined", "Deliver this message to Claude"]);
    let v = held_view(&t);
    assert_eq!(v.more_lines, Some(6));
    assert!(v.body.iter().any(|l| l == "bash: zz-made2"), "{:?}", v.body);
    let p = phone_text(&t).expect("有摘要");
    assert!(p.text.contains("對方自稱：n678feaac-") && p.text.ends_with("\n共 6 行，放行後會整封送進去") && !p.text.contains("esc to cancel"), "{}", p.text);
}

#[test]
fn _7828_游標移到放行_或按鍵說明換字_還是同一個框() {
    let t = hint();
    let moved = t.replace(" ❯ Deny", "   Deny").replace("   Deliver this message", " ❯ Deliver this message");
    assert_eq!(classify(&moved).map(|s| s.cursor), Some(1));
    assert_eq!(held_bind(&moved), held_bind(&t));
    assert_eq!(held_bind(&t.replace("ctrl+x a to always deliver › · ", "enter to confirm · ")), held_bind(&t));
}

#[test]
fn _7828_選項下面是別的字就不算() {
    let t = hint();
    assert!(!is_held_message(&t.replace("esc to cancel", "for shortcuts")));
    assert!(!is_held_message(&format!("{t}\n esc to cancel")));
    assert!(!is_held_message(&t.replace(" ❯ Deny", "   Deny")));
}
