use super::*;

fn pi_env_for(label: &str) -> EnvVars {
    [("ASN_PI_NAME".to_string(), label.to_string()), ("PATH".to_string(), "C:/bin".to_string())].into()
}

fn inner_pane(workspace: &str, tab: &str, pane: u64) -> String {
    let one = one_pane(workspace, tab, pane, 0);
    one[1..one.len() - 1].to_string()
}

fn open_two_pis(rig: &Rig) {
    rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env_for("小皮")).unwrap();
    *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
    *rig.runner.inner.list_json.borrow_mut() = format!("[{},{}]", inner_pane("asn-1", "ASN:1", 9), inner_pane("asn-2", "ASN:2", 10));
    rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env_for("小丁")).unwrap();
}

#[test]
fn _7855_終端服務裡開著兩位_pi_監看名單有他們_服務換掉時事故名單寫出兩位() {
    let (rig, paths) = mux_rig();
    open_two_pis(&rig);
    rig.svc.test_tag_rows();
    let o = snap(&rig.svc).expect("終端服務活著");
    assert_eq!(o.partners, ["小皮", "小丁"], "ASN 開的 pi 沒有夥伴種類，照樣算服務裡的夥伴");
    let mut w = crate::launch::mux_watch::Watch::default();
    assert!(w.tick(&o, 1_000).is_none());
    std::fs::write(&paths.pid, "4001 1000").unwrap();
    let inc = w.tick(&snap(&rig.svc).unwrap(), 31_000).expect("服務換了、兩位 pi 不見：算一次事故");
    assert_eq!(inc.partners, ["小皮", "小丁"]);
    let line = crate::launch::mux_watch::incident_line(&inc, "結束碼不明（讀不到）", None, 0, None);
    assert!(line.starts_with("終端服務中斷：2 位夥伴（小皮、小丁）"), "{line}");
}

#[test]
fn _7855_還沒認到是誰的_pi_窗格算進事故紀錄的沒認到數量() {
    let (rig, _) = mux_rig();
    rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &pi_env_for("小皮")).unwrap();
    let o = snap(&rig.svc).expect("終端服務活著");
    assert!(o.partners.is_empty(), "還沒認到代號，不在名單上");
    assert_eq!(o.keyless, 1);
}
