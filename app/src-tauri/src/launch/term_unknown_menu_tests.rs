use super::*;

#[test]
fn 手機_認不出種類的編號選單_有按鈕_按了送那個數字() {
    let rig = permission_rig();
    *rig.runner.inner.screen.borrow_mut() = PERMISSION.replace("\r\n", "\n").replacen("❯ 1. Yes", "  1. Yes", 1).replacen("  4. No", "❯ 4. No", 1);
    let o = rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap();
    assert!(o.options.is_empty(), "舊手機不給按鈕");
    assert_eq!(o.options_full.iter().map(|x| x.n).collect::<Vec<_>>(), vec![1, 2, 3, 4]);
    rig.svc.phone_answer_with(&code_of("小乙"), &o.hash, 4, Some(SESSION_PID)).unwrap();
    assert_eq!(sent(&rig), vec!["4"]);
}

#[test]
fn 對話框要問的夥伴_認得的框加上有選項可按的認不出的框() {
    let notice = |code, label: &str| PartnerNotice { name: label.into(), code, partner_id: Some(code_of(label)) };
    let got = askable(&[notice("permission", "甲"), notice("login", "乙")], &[code_of("丙")]);
    assert_eq!(got, vec![code_of("甲"), code_of("乙"), code_of("丙")]);
    let watch = crate::settings::src_scan::module_source("launch/term.rs");
    assert!(watch.contains("unknown_menus.insert(id.to_string())") && watch.contains("UNKNOWN_MENUS.lock()"), "巡檢要記下有選項可按的認不出的框");
    for src in [include_str!("../view/perm_remote.rs"), include_str!("../view/ask_local.rs")] {
        assert!(src.contains("askable_partners()"), "手機和本機對話框讀同一份名單");
    }
}

#[test]
fn 切換模型框_即時進提醒清單_也進對話框名單() {
    let shown = DisplayName::new("甲");
    let notice = notice_for(&shown, "switch_model").expect("認得的框要即時提醒，不像認不得選單只寫記錄");
    assert_eq!(notice.code, "switch_model");
    let with_id = PartnerNotice { partner_id: Some(code_of("甲")), ..notice };
    assert_eq!(askable(&[with_id], &[]), vec![code_of("甲")]);
}
