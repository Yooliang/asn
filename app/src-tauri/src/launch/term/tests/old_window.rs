use super::*;

#[test]
fn _4086_安裝檔沒有視窗程式時_舊版開著視窗的夥伴照樣認回來_關得掉() {
    let mut rig = make(default_profiles(), vec![Some(1_000), Some(1_000)]);
    rig.svc.source = Source::Fixed(WezTermDir { gui: None, cli: "W/wezterm.exe".into() });
    rig.svc.set_hold_config(true);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-6", "ASN:6 小乙", 7, 1);
    write_store(&rig.store, 6, &row("6", "claude", "1000", r#","cwd":"D:/w","send_granted":false,"kind":"claude","session_id":"s9""#));
    rig.svc.reclaim().unwrap();
    assert_eq!(rig.svc.own_gui_windows(), vec![(42, 1000)], "舊列沒有 mux 欄，照樣認回來");
    rig.svc.stop_gui(42).unwrap();
    assert_eq!(rig.runner.killed(), vec![42], "沒有視窗程式也關得掉");
    assert!(rig.svc.own_gui_windows().is_empty());
}
