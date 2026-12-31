use super::*;
use crate::bridge::own_windows::set_for_test;

#[test]
fn _9043_別人的視窗_壓縮次數不數_遠端操作碰不到() {
    let r = rig(Opt::default());
    set_for_test(Some(Box::new(|pid, _| pid != 220)));
    assert!(r.ops.compact_scan().iter().all(|w| w.sid != "sid-220"));
    for op in ["info", "close", "rename", "model", "handover"] {
        let res = r.ops.execute(&mk_op(op, json!({ "new_name": "新名", "model": "opus" })));
        assert_eq!(res.status, "failed", "{op}：{}", res.detail);
    }
    assert!(r.os().terminated.lock().unwrap().is_empty() && r.os().closed.lock().unwrap().is_empty());
    assert!(r.env.launched.lock().unwrap().is_empty());
    set_for_test(None);
}

#[test]
fn _9043_對話正在別人的視窗裡_乙要接回會被擋_名字也算有人用() {
    let r = resume_rig(Opt::default());
    write_session(&r.sessions, 220, SID, "目標", "idle", r.work.to_str().unwrap());
    set_for_test(Some(Box::new(|pid, _| pid != 220)));
    let res = resume(&r, "離線夥伴", SID);
    let held = crate::launch::live_process::Holder { pid: 220, name: Some("目標".into()) };
    assert_eq!((res.status, res.detail.as_str()), ("failed", crate::launch::live_process::dup_window_error(&[held]).as_str()), "兩個視窗寫同一段對話會互相蓋掉");
    assert!(r.env.launched.lock().unwrap().is_empty());
    assert!(r.ops.typed_name_in_use("目標", crate::bridge::partner_ops::typed_name::NameScope::Claude { except_pid: None }));
    set_for_test(None);
}

#[test]
fn _9043_接回的名單不含別人的對話() {
    let r = rig(Opt::default());
    let who: PartnerId = "p_00000000000000000001".parse().unwrap();
    let mut known = crate::bridge::known::Known::default();
    known.touch(&who, "目標", "claude", NOW);
    known.set_facts(&who, crate::bridge::known::WindowFacts { session: "sid-220".into(), cwd: "D:/w".into(), asn_opened: true, perm: Vec::new(), hidden: false });
    let listed = || crate::launch::auto_resume::known_entries(&known, r.tmp.path(), &r.projects, NOW).len();
    assert_eq!(listed(), 1);
    set_for_test(Some(Box::new(|_, talk| talk != Some("sid-220"))));
    assert_eq!(listed(), 0, "開機接回、終端服務中斷接回都從這份名單拿");
    set_for_test(None);
}
