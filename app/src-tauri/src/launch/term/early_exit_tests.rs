use super::*;

#[test]
fn root_被拒絕直接講原因_其他照舊() {
    let who = DisplayName::new("夥伴-1");
    let real = "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons\r\n\r\n[ASN] 程式已結束（結束碼 1）\r\n";
    assert_eq!(early_exit_failure(&who, 1, real, "n"), ROOT_REFUSED_TEXT);
    let narrow = "--dangerously-skip-permissions cannot be\r\nused with root/su\r\ndo privileges for security reasons";
    assert_eq!(early_exit_failure(&who, 1, narrow, "n"), ROOT_REFUSED_TEXT, "窄的終端會折行");
    assert_eq!(early_exit_failure(&who, 1, "Error: something else", "n"), early_exit_text(&who, 1));
}

#[test]
fn _8004_停在問金鑰那一頁就結束_紀錄裡沒有金鑰的任何一段() {
    let page = include_str!("../../../tests/fixtures/claude-2.1.358/api-key.txt");
    let kept = screen_tail(&format!("{page}\n[asn-exit n0nce 1]\n"), "n0nce").join("\n");
    assert!(kept.contains("不顯示，請到那台電腦上看"), "{kept}");
    assert!(kept.contains("Do you want to use this API key?"), "其他行照舊：{kept}");
    assert!(!kept.contains("sk-ant-"), "{kept}");
    let folded = screen_tail("  ANTHROPIC_API_KEY:\n  sk-ant-...AbCdEf0123456789_-xy\n  1. Yes", "");
    assert_eq!(folded, ["  ANTHROPIC_API_KEY：（不顯示，請到那台電腦上看）", "  …略…", "  1. Yes"]);
}
