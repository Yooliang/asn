use super::*;

#[test]
fn 夥伴停在信任框時自己結束_不算卡在信任框() {
    fix_nonce();
    let (rig, _) = mux_rig();
    let id = open_partner(&rig);
    let rule = "─".repeat(60);
    let trust = format!("{rule}\n Quick safety check: Is this a project you created or one you trust?\n\n ❯ No, exit\n   Yes, I trust this folder\n\n Enter to confirm · Esc to cancel\n");
    *rig.runner.inner.screen.borrow_mut() = trust.clone();
    assert_eq!(rig.svc.partner_screen_code(&id).unwrap(), Some("trust"), "沒有結束標記：是等你回答");
    *rig.runner.inner.screen.borrow_mut() = format!("{trust}[asn-exit {NONCE} 0]\n");
    assert_eq!(rig.svc.partner_screen_code(&id).unwrap(), None, "已結束：不是等你回答");
    *rig.runner.inner.screen.borrow_mut() = format!("[asn-exit {NONCE} 0]\n{trust}");
    assert_eq!(rig.svc.partner_screen_code(&id).unwrap(), None, "結束標記之後又印出的框也不算：是因為結束，不是因為認不出框");
}

#[test]
fn 讀畫面送鍵那支_看到結束標記就回已經結束_不是因為認不出框() {
    let rig = permission_rig();
    let read = |rig: &Rig| rig.svc.partner_screen_checked(&code_of("小乙"), Some(SESSION_PID)).map(|(_, text)| text);
    *rig.runner.inner.screen.borrow_mut() = format!("[asn-exit guess 0]\n{PERMISSION}");
    assert!(read(&rig).is_ok(), "暗號不對的標記不算結束");
    assert!(rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).is_ok(), "暗號不對：照常給框");
    for screen in [format!("{PERMISSION}[asn-exit {NONCE} 0]\n"), format!("[asn-exit {NONCE} 0]\n{PERMISSION}")] {
        *rig.runner.inner.screen.borrow_mut() = screen;
        assert_eq!(read(&rig), Err(PARTNER_ENDED.to_string()), "有這扇視窗的結束標記：回已經結束");
        assert_eq!(rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).err().as_deref(), Some(PARTNER_ENDED), "手機取框也回已經結束");
    }
    assert!(sent(&rig).is_empty(), "{:?}", sent(&rig));
}
