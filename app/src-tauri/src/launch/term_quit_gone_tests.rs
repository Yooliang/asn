use super::*;

#[test]
fn _1837_結束那一刻問終端服務還在不在_只看紀錄檔記的那個程序() {
    let (mut rig, paths) = mux_rig();
    assert_eq!(rig.svc.mux_now(), Some(Some((MUX_PID, 1000))), "還活著");
    rig.runner.inner.pid_started.borrow_mut().insert(MUX_PID, vec![None]);
    assert_eq!(rig.svc.mux_now(), Some(None), "記的那個程序不在了");
    assert_eq!(count_sub(&rig.runner, "list"), 0, "不下指令，結束不會被卡住的服務拖住");
    std::fs::remove_file(&paths.pid).unwrap();
    assert_eq!(rig.svc.mux_now(), Some(None), "沒有紀錄檔");
    rig.svc.set_use_mux(false);
    assert_eq!(rig.svc.mux_now(), None, "沒開終端服務模式");
}
