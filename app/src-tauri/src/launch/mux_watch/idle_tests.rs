use super::*;

#[test]
fn 沒裝終端服務也沒開過夥伴_不算看不到_用過或有夥伴才算() {
    let w = Watch::default();
    assert!(w.never_used((0, 0)));
    assert!(!w.never_used((1, 0)) && !w.never_used((0, 1)), "有夥伴，看不到就要說");
    let mut used = Watch::default();
    used.tick(&Observed { live: Some((7, 7)), ..Default::default() }, 100_000);
    assert!(!used.never_used((0, 0)), "之前看過終端服務，現在不見了要說");
    let lost = Watch { lost: vec!["甲".into()], ..Default::default() };
    assert!(!lost.never_used((0, 0)), "還有夥伴沒接回");
    let rebooted = Watch { dropped_by_reboot: true, ..Default::default() };
    assert!(!rebooted.never_used((0, 0)));
}

#[test]
fn _7614_沒裝終端服務也沒用過_這一輪不算看不到_其餘照報() {
    let why = || Some("找不到終端服務".to_string());
    let w = Watch::default();
    assert_eq!(w.unseen(why(), true, (0, 0)), None, "沒裝也沒用過，不通知");
    assert_eq!(w.unseen(why(), false, (0, 0)), why(), "裝了卻看不到，要說");
    assert_eq!(w.unseen(why(), true, (1, 0)), why(), "有夥伴，要說");
    let lost = Watch { lost: vec!["甲".into()], ..Default::default() };
    assert_eq!(lost.unseen(why(), true, (0, 0)), why(), "還有夥伴沒接回，要說");
    assert_eq!(w.unseen(None, false, (1, 0)), None, "沒有看不到的理由就不說");
    let start = include_str!("../mux_watch.rs");
    assert!(start.contains("w.unseen(terms.mux_blind_reason(), terms.mux_program_missing(), terms.partner_term_counts())"), "監看那一圈要走這一支");
}
