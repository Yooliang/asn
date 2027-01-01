use super::*;

pub(super) const GROK_SID: &str = "01a16c6d-6842-71c0-a78d-911586798d88";

pub(super) fn grok_rig(r: &Rig, active: Value, with_dir: bool) {
    let home = r.tmp.path().join("grokhome");
    std::fs::create_dir_all(home.join("sessions").join("D%3A%5C專案")).unwrap();
    if with_dir {
        std::fs::create_dir_all(home.join("sessions").join("D%3A%5C專案").join(GROK_SID)).unwrap();
    }
    std::fs::write(home.join("active_sessions.json"), active.to_string()).unwrap();
    r.ops.set_grok_home(home);
    r.os().table.lock().unwrap().push(p(7001, 100, "grok.exe"));
    r.os().alive.lock().unwrap().insert(7001);
    r.os().started.lock().unwrap().insert(7001, NOW - 60_000);
}
pub(super) fn grok_active(r: &Rig) -> Value {
    json!([{ "session_id": GROK_SID, "pid": 7001, "cwd": r.work.to_str().unwrap(), "opened_at": "2027-01-15T07:59:30Z" }])
}
pub(super) fn adopt_run(r: &Rig, shown: &str) -> OpResult {
    r.run("handover", json!({ "name": shown }))
}

#[test]
fn 接手_用_pid_查到唯一的對話_先結束原本的_grok_才交給工作者入口() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    r.os().table.lock().unwrap().extend([p(7002, 7001, "node.exe"), p(7003, 100, "node.exe")]);
    r.os().alive.lock().unwrap().extend([7002, 7003]);
    r.os().started.lock().unwrap().extend([(7002, NOW - 30_000), (7003, NOW - 30_000)]);
    let a = with_acp(&r, &["Grok"]);
    let res = adopt_run(&r, "grok #7001（前景）");
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(*a.calls.lock().unwrap(), vec![format!("adopt {GROK_SID} {}", r.work.to_str().unwrap())]);
    assert!(res.detail.contains("專屬背景夥伴「grok-接手-專案」") && res.detail.contains("原本終端機那個 grok 已關閉"), "{}", res.detail);
    assert_eq!(res.result.unwrap(), json!({ "kind": "adopt", "name": "grok-接手-專案", "already": false, "old_pid": 7001, "kept_terminal": true }));
    assert_eq!(r.terminated(), vec![7002, 7001], "只結束原本那個 grok 與它的子孫，不碰無關程序");
    assert_eq!(*a.terminated_at_adopt.lock().unwrap(), vec![7002, 7001], "工作者載入之前原程序已結束");
    assert!(r.os().closed.lock().unwrap().is_empty() && r.launched().is_empty(), "不關終端機、不開任何視窗");
    assert!(!res.detail.contains(GROK_SID), "結果不顯示對話編號");
}

#[test]
fn 接手_做不到就不接手_回中文原因_工作者入口完全沒被呼叫() {
    let none = |r: &Rig, a: &Arc<FakeAcp>, shown: &str, want: &str| {
        let res = adopt_run(r, shown);
        assert_eq!(res.status, "failed", "{shown}");
        assert!(res.detail.contains(want), "{shown}：{}", res.detail);
        assert!(a.calls.lock().unwrap().is_empty() && r.terminated().is_empty(), "{shown}");
    };
    let r = rig(Opt::default());
    grok_rig(&r, json!([{ "session_id": GROK_SID, "pid": 1, "cwd": "D:\\x", "opened_at": "" }]), true);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", "找不到這個 grok 正在用的對話");
    let r = rig(Opt::default());
    grok_rig(&r, json!([{ "session_id": GROK_SID, "pid": 7001, "cwd": "D:\\x", "opened_at": "" }, { "session_id": "01a16c71-c809-7650-898d-fde24188667f", "pid": 7001, "cwd": "D:\\x", "opened_at": "" }]), true);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", "同時對得上 2 段");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), false);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", "找不到這段對話的紀錄資料夾");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #231（前景）", "已經不在執行");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    *r.ops.grok_home.lock().unwrap() = None;
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", "找不到 grok 的資料夾位置");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    assert!(adopt_run(&r, "grok #7001（前景）").detail.contains("沒有載入背景夥伴的功能"));
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    grok_rig(&r, grok_active(&r), true);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", CONSENT_OFF);
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    r.os().started.lock().unwrap().remove(&7001);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", "守門：這個程序不允許結束");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    r.os().cmd.lock().unwrap().insert(7001, "grok agent stdio".into());
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", "是在背景跑的");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    r.os().on_tty.lock().unwrap().insert(7001, false);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", "是在背景跑的");
    let r = rig(Opt::default());
    grok_rig(&r, json!([{ "session_id": GROK_SID, "pid": 777, "cwd": r.work.to_str().unwrap(), "opened_at": "2027-01-15T07:59:30Z" }]), true);
    r.os().table.lock().unwrap().push(p(777, 100, "grok.exe"));
    r.os().alive.lock().unwrap().insert(777);
    r.os().started.lock().unwrap().insert(777, NOW - 60_000);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #777（前景）", "守門：這個程序不允許結束");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    r.os().immortal.lock().unwrap().insert(7001);
    let a = with_acp(&r, &["Grok"]);
    let res = adopt_run(&r, "grok #7001（前景）");
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("沒能關掉，沒有接手"), "{}", res.detail);
    assert!(a.calls.lock().unwrap().is_empty(), "關不掉就不開工作者");
}

#[test]
fn 接手_工作者載入失敗的原因原樣回報_一般名字的換班接手不受影響() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let a = with_acp(&r, &["Grok"]);
    *a.fail_with.lock().unwrap() = Some("背景夥伴沒能載入那段對話，已撤掉：載入那段對話失敗：session not found".into());
    let res = adopt_run(&r, "grok #7001（前景）");
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("原本的 grok 已關閉") && res.detail.contains("沒能載入那段對話"), "{}", res.detail);
    assert_eq!(r.terminated(), vec![7001], "載入失敗前已先結束原本那個");
    let res = adopt_run(&r, "pi #7001（前景）");
    assert_eq!(res.status, "failed");
    assert!(!res.detail.contains("grok"), "{}", res.detail);
    assert_eq!(a.calls.lock().unwrap().len(), 1);
}

#[test]
fn 接手_工作者那邊先查不過_原本的_grok_不關_工作者入口沒被叫() {
    for why in ["沒有可以接手的 Grok 背景夥伴設定", "開新夥伴的 grok 設定組不出來", "已經有同名的專屬背景夥伴在用別的對話，沒辦法再開"] {
        let r = rig(Opt::default());
        grok_rig(&r, grok_active(&r), true);
        let a = with_acp(&r, &["Grok"]);
        *a.plan_fail_with.lock().unwrap() = Some(why.into());
        let res = adopt_run(&r, "grok #7001（前景）");
        assert_eq!(res.status, "failed", "{why}");
        assert!(res.detail.contains(why) && res.detail.contains("原本的 grok 沒有動"), "{}", res.detail);
        assert!(r.terminated().is_empty() && a.calls.lock().unwrap().is_empty(), "{why}：先查不過就不關、也不開工作者");
        assert!(r.os().alive.lock().unwrap().contains(&7001), "{why}");
    }
}

#[test]
fn 接手_查到對話後_pid_換人或消失_不關也不接手() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let a = with_acp(&r, &["Grok"]);
    let os = r.env.os.clone();
    *a.on_plan.lock().unwrap() = Some(Box::new(move || { os.started.lock().unwrap().insert(7001, NOW - 1_000); }));
    let res = adopt_run(&r, "grok #7001（前景）");
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("守門：這個程序不允許結束"), "{}", res.detail);
    assert!(r.terminated().is_empty() && a.calls.lock().unwrap().is_empty(), "pid 換人就不關");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let a = with_acp(&r, &["Grok"]);
    let os = r.env.os.clone();
    *a.on_plan.lock().unwrap() = Some(Box::new(move || { os.table.lock().unwrap().retain(|p| p.pid != 7001); }));
    let res = adopt_run(&r, "grok #7001（前景）");
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("守門：這個程序不允許結束"), "{}", res.detail);
    assert!(r.terminated().is_empty() && a.calls.lock().unwrap().is_empty(), "程序消失就不關");
}
