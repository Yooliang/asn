// #2863：經 TermPort 問 wezterm 實作，結果與直接呼叫既有方法一模一樣（trait 實作只是轉呼叫，不轉錯目標）。
// 這支檔案由 term/tests.rs 用 include! 放進 mux_mode::port（所以不能有 //! 內層註解）
// 還原驗證：把 port_impl.rs 的 meta 改轉 view_meta、或 term_id_of 改轉 term_id_of_partner → 下面兩支變紅。

use super::*;


#[test]
fn _2863_經trait問wezterm實作_與直接呼叫既有方法同結果() {
    use crate::launch::term_port::{TermPort, ViewMeta};
    let (rig, _) = mux_rig();
    let (id, _) = rig.svc.start_pi(Path::new(&rig.cwd), &pi_argv(), &BTreeMap::new()).unwrap();
    let port: &dyn TermPort = &rig.svc;
    *rig.runner.inner.screen.borrow_mut() = "\x1b[31m紅".into();
    assert_eq!(port.text(&id).unwrap(), "\x1b[31m紅");
    *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":3,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
    assert_eq!(port.meta(&id, Duration::ZERO).unwrap(), ViewMeta { cursor_x: 3, cursor_y: 4, cols: 120, rows: 40 });
    // meta 帶快取：兩秒內游標變了也不重問，與 view_meta_cached 一樣
    *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":8,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
    assert_eq!(port.meta(&id, REMOTE_META_MAX_AGE).unwrap().cursor_x, 3);
    assert_eq!(port.meta(&id, Duration::ZERO).unwrap().cursor_x, 8, "不給快取就重問");
    assert_eq!(port.list(), rig.svc.list());
    assert_eq!(port.list().len(), 1);
    assert!(port.term_id_of("沒有這位").is_err());
    assert!(port.text("nope").is_err());
    assert!(port.send("nope", "a", false).is_err());
    port.stop(&id).unwrap();
    assert!(port.list().is_empty(), "經 trait 關掉＝對照表那一列沒了");
}

#[test]
fn _2863_經trait用夥伴名字找編號_與既有方法同一個結果() {
    use crate::launch::term_port::TermPort;
    let (rig, _) = mux_rig();
    let id = open_partner(&rig);
    let port: &dyn TermPort = &rig.svc;
    assert_eq!(port.term_id_of("小乙").unwrap(), id);
    assert!(port.term_id_of("別人").is_err());
}

