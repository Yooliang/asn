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
