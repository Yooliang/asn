// #2479 S2：同名的兩位夥伴各開一扇視窗，找視窗、讀畫面、答覆權限都照夥伴代號，只動到被指定的那一扇；找不到就回白話說明。
// 這支檔案由 term/tests.rs 用 include! 放進 mux_mode::same_name（所以不能有 //! 內層註解）
// 還原驗證：`current_partner_rows`／`live_session_of` 改回比標題上的名字 → 下面兩支變紅。

use super::*;

mod remote_trust {
    include!("term_remote_trust_tests.rs");
}

/// 兩位同名的夥伴各開一扇視窗（標題上同一個名字、列上記的代號不同）：照代號找，只找得到各自那一扇
#[test]
fn 同名兩位夥伴_照代號找視窗_互不混進對方() {
    let (rig, _) = mux_rig();
    let first = open_partner(&rig);
    *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-2", "ASN:2", 10, 0);
    let (second, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-2"))).unwrap();
    let (a, b) = (code_of("小乙"), code_of("同名的另一位"));
    {
        // 第二扇視窗是另一位夥伴：列上記的是另一個代號（標題上的名字一樣）
        let mut g = rig.svc.inner.lock().unwrap();
        g.sessions.iter_mut().find(|s| s.id == second).unwrap().partner_id = Some(b.clone());
    }
    assert_eq!(rig.svc.current_partner_rows(&a), vec![first.clone()], "這一位只有自己那一扇");
    assert_eq!(rig.svc.current_partner_rows(&b), vec![second.clone()], "同名的另一位只有它自己那一扇");
    let stranger: crate::partner::id::PartnerId = "p_00000000000000000000".parse().unwrap();
    assert!(rig.svc.current_partner_rows(&stranger).is_empty(), "沒有這一位就是沒有視窗，不退回拿名字找");
}

/// 兩位同名的夥伴各開一扇、畫面都停在權限框：按哪一位的允許，字只送進那一位的窗格；
/// 沒有代號可用、或代號找不到視窗，都是明確的白話失敗，不退回拿名字猜
#[test]
fn 同名兩位夥伴_權限答覆只送給被指定的那一扇_找不到的回白話說明() {
    let rig = permission_rig();
    let first = rig.svc.watched_partners()[0].0.clone();
    let a = code_of("小乙");
    // 第二位：標題上同一個名字、另一個代號、另一個窗格
    *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
    let (second, _) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-2"))).unwrap();
    let b = code_of("同名的另一位");
    rig.svc.inner.lock().unwrap().sessions.iter_mut().find(|s| s.id == second).unwrap().partner_id = Some(b.clone());
    let (pane1, pane2) = (rig.svc.snapshot_p(&first, true).unwrap().pane_id, rig.svc.snapshot_p(&second, true).unwrap().pane_id);
    assert_ne!(pane1, pane2);
    *rig.runner.inner.list_json.borrow_mut() = format!(
        r#"[{{"pane_id":{pane1},"tab_id":1,"title":"◐ 工作中","workspace":"asn-{first}"}},{{"pane_id":{pane2},"tab_id":2,"title":"◐ 工作中","workspace":"asn-{second}"}}]"#
    );
    let panes_sent = |rig: &Rig| -> Vec<String> {
        rig.runner.args().into_iter().filter(|a| a.iter().any(|x| x == "send-text")).filter_map(|a| a.iter().position(|x| x == "--pane-id").and_then(|i| a.get(i + 1).cloned())).collect()
    };
    // 按第二位的允許：字只進第二位的窗格
    let p = rig.svc.permission_prompt_with(&b, Some(SESSION_PID)).unwrap();
    rig.svc.permission_answer_with(&b, &p.hash, true, Some(SESSION_PID)).unwrap();
    assert_eq!(panes_sent(&rig), vec![pane2.to_string()], "只送給被指定的那一扇");
    // 按第一位的允許：字只進第一位的窗格
    rig.svc.permission_answer_with(&a, &p.hash, true, Some(SESSION_PID)).unwrap();
    assert_eq!(panes_sent(&rig), vec![pane2.to_string(), pane1.to_string()], "同名的另一位不受影響");
    // 沒有這一位的視窗、或確認不了程序：明確失敗，什麼都不送，說明用白話（不出現代號、程序編號等內部用語）
    let stranger: crate::partner::id::PartnerId = "p_00000000000000000000".parse().unwrap();
    let before = panes_sent(&rig).len();
    let no_window = rig.svc.permission_answer_with(&stranger, &p.hash, true, Some(SESSION_PID)).unwrap_err();
    let no_process = rig.svc.permission_answer_with(&a, &p.hash, true, None).unwrap_err();
    let no_prompt = rig.svc.permission_prompt_with(&stranger, Some(SESSION_PID)).unwrap_err();
    assert_eq!(panes_sent(&rig).len(), before, "找不到就不送");
    for why in [&no_window, &no_process, &no_prompt] {
        assert!(!why.is_empty() && !why.contains("p_") && !why.contains("代號") && !why.to_lowercase().contains("pid") && !why.contains("partner"), "要是給人看的白話：{why}");
    }
    assert_eq!(no_window, "找不到這個夥伴視窗");
}
