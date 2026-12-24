use super::*;

const GROK_STARTED: u64 = 1_792_820_460_000;
pub(super) const GROK_SID: &str = "01a16c6d-6842-71c0-a78d-911586798d88";

pub(super) fn grok_rig(r: &Rig, active: Value, with_dir: bool) {
    let home = r.tmp.path().join("grokhome");
    std::fs::create_dir_all(home.join("sessions").join("D%3A%5C專案")).unwrap();
    if with_dir {
        std::fs::create_dir_all(home.join("sessions").join("D%3A%5C專案").join(GROK_SID)).unwrap();
    }
    std::fs::write(home.join("active_sessions.json"), active.to_string()).unwrap();
    r.ops.set_grok_home(home);
    let os = r.os();
    os.table.lock().unwrap().extend([p(7000, 100, "pwsh.exe"), p(7001, 7000, "grok.exe"), p(7002, 7001, "node.exe"), p(7101, 7000, "grok.exe")]);
    os.alive.lock().unwrap().extend([7000, 7001, 7002, 7101]);
    os.started.lock().unwrap().extend([(7000, GROK_STARTED - 60_000), (7001, GROK_STARTED), (7002, GROK_STARTED + 60_000), (7101, GROK_STARTED + 1_000)]);
    os.cmd.lock().unwrap().extend([(7001, "grok".to_string()), (7101, "grok".to_string())]);
}
pub(super) fn grok_active(r: &Rig) -> Value {
    json!([{ "session_id": GROK_SID, "pid": 7001, "cwd": r.work.to_str().unwrap(), "opened_at": "2026-10-24T05:41:12.4Z" }])
}
pub(super) fn adopt_run(r: &Rig, entry: &str) -> OpResult {
    r.run("handover", json!({ "name": entry }))
}

fn untouched(r: &Rig, a: &FakeAcp, why: &str) {
    assert!(r.terminated().is_empty() && r.os().closed.lock().unwrap().is_empty(), "{why}：原本的程序不能動");
    assert!(a.calls.lock().unwrap().is_empty(), "{why}：不能開工作者");
}

#[test]
fn _6512_接手先關掉原本那個_grok_只結束它與子孫_再交給工作者入口() {
    for name in ["grok #7001（前景）", "grok #7001"] {
        let r = rig(Opt::default());
        grok_rig(&r, grok_active(&r), true);
        let a = with_acp(&r, &["Grok"]);
        let os = r.env.os.clone();
        *a.on_check.lock().unwrap() = Some(Box::new(move || {
            assert!(os.terminated.lock().unwrap().is_empty(), "先查完才關");
            Ok(())
        }));
        let res = adopt_run(&r, name);
        assert_eq!(res.status, "ok", "{name}：{}", res.detail);
        assert_eq!(r.terminated(), vec![7002, 7001], "{name}：外殼 7000 與另一個 grok 7101 不能動");
        assert_eq!(*a.calls.lock().unwrap(), vec![format!("adopt {GROK_SID} {}", r.work.to_str().unwrap())]);
        assert!(res.detail.contains("專屬工作者「grok-接手-專案」") && res.detail.contains("原本的 grok 已關閉（終端機留著）") && res.detail.contains("沒有終端畫面"), "{}", res.detail);
        assert!(!res.detail.contains(GROK_SID), "結果不顯示對話編號");
        assert_eq!(res.result.unwrap(), json!({ "kind": "adopt", "name": "grok-接手-專案", "already": false, "closed": true, "old_pid": 7001, "kept_terminal": true }));
        assert_eq!(*r.env.progress.lock().unwrap(), vec!["stage:closing", "stage:opening"]);
    }
}

#[test]
fn _6512_工作者開不起來的條件先查_查不過就不關() {
    for why in ["沒有可以接手的 Grok 工作者設定", "已經有同名的專屬工作者在用別的對話，沒辦法再開"] {
        let r = rig(Opt::default());
        grok_rig(&r, grok_active(&r), true);
        let a = with_acp(&r, &["Grok"]);
        *a.on_check.lock().unwrap() = Some(Box::new(move || Err(why.into())));
        let res = adopt_run(&r, "grok #7001（前景）");
        assert_eq!(res.status, "failed");
        assert!(res.detail.contains(why) && res.detail.contains("原本的 grok 沒有動"), "{}", res.detail);
        untouched(&r, &a, why);
    }
}

#[test]
fn _6512_關不掉就不接手() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let a = with_acp(&r, &["Grok"]);
    r.os().immortal.lock().unwrap().insert(7001);
    let res = adopt_run(&r, "grok #7001（前景）");
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("原本的 grok 沒能關掉，沒有接手"), "{}", res.detail);
    assert!(a.calls.lock().unwrap().is_empty(), "舊的還活著：不開工作者");
}

#[test]
fn _6512_查的途中程序編號換成別的程式_或查不到啟動時間_都不關() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let a = with_acp(&r, &["Grok"]);
    let os = r.env.os.clone();
    *a.on_check.lock().unwrap() = Some(Box::new(move || {
        os.started.lock().unwrap().insert(7001, GROK_STARTED + 5_000);
        Ok(())
    }));
    let res = adopt_run(&r, "grok #7001（前景）");
    assert!(res.status == "failed" && res.detail.contains("剛剛已經結束了"), "{}", res.detail);
    untouched(&r, &a, "換人");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let a = with_acp(&r, &["Grok"]);
    r.os().started.lock().unwrap().remove(&7001);
    let res = adopt_run(&r, "grok #7001（前景）");
    assert!(res.status == "failed" && res.detail.contains("不允許結束"), "{}", res.detail);
    untouched(&r, &a, "查不到啟動時間");
}

#[test]
fn _6512_是_asn_自己的祖先就不關() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let a = with_acp(&r, &["Grok"]);
    let own = r.os().own;
    let mut table = r.os().table.lock().unwrap();
    table.retain(|x| x.pid != own);
    table.push(p(own, 7001, "asn.exe"));
    drop(table);
    let res = adopt_run(&r, "grok #7001（前景）");
    assert!(res.status == "failed" && res.detail.contains("不允許結束"), "{}", res.detail);
    untouched(&r, &a, "ASN 的祖先");
}

#[test]
fn _6515_背景跑的_grok_不能接手_包括_asn_自己的工作者() {
    for (cmd, tty, blocked) in [
        ("grok agent stdio", None, true),
        ("\"C:\\Program Files\\grok\\grok.exe\" agent stdio", None, true),
        ("grok agent headless", None, true),
        ("grok -p 整理這個資料夾", None, true),
        ("grok --single 整理這個資料夾", None, true),
        ("grok", Some(false), true),
        ("grok", Some(true), false),
        ("grok", None, false),
    ] {
        let r = rig(Opt::default());
        grok_rig(&r, grok_active(&r), true);
        let a = with_acp(&r, &["Grok"]);
        r.os().cmd.lock().unwrap().insert(7001, cmd.into());
        if let Some(t) = tty {
            r.os().on_tty.lock().unwrap().insert(7001, t);
        }
        let res = adopt_run(&r, "grok #7001");
        assert_eq!(res.status == "failed", blocked, "{cmd} {tty:?}：{}", res.detail);
        if blocked {
            assert!(res.detail.contains("在背景跑的") && res.detail.contains("沒有動"), "{}", res.detail);
            untouched(&r, &a, cmd);
        }
    }
}

#[test]
fn 接手_做不到就不接手_回中文原因_工作者入口完全沒被呼叫() {
    let none = |r: &Rig, a: &Arc<FakeAcp>, entry: &str, want: &str| {
        let res = adopt_run(r, entry);
        assert_eq!(res.status, "failed", "{entry}");
        assert!(res.detail.contains(want), "{entry}：{}", res.detail);
        assert!(a.calls.lock().unwrap().is_empty() && r.terminated().is_empty(), "{entry}");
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
    assert!(adopt_run(&r, "grok #7001（前景）").detail.contains("沒有載入內建通道功能"));
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    grok_rig(&r, grok_active(&r), true);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", CONSENT_OFF);
}

#[test]
fn 接手_工作者載入失敗的原因原樣回報_一般名字的換班接手不受影響() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let a = with_acp(&r, &["Grok"]);
    *a.fail_with.lock().unwrap() = Some("專屬工作者沒能載入那段對話，已撤掉：載入那段對話失敗：session not found".into());
    let res = adopt_run(&r, "grok #7001（前景）");
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("原本的 grok 已關閉") && res.detail.contains("沒能載入那段對話") && res.detail.contains("輸入 /resume 就能選回來"), "{}", res.detail);
    assert_eq!(r.terminated(), vec![7002, 7001]);
    let res = adopt_run(&r, "pi #7001（前景）");
    assert_eq!(res.status, "failed");
    assert!(!res.detail.contains("grok"), "{}", res.detail);
    assert_eq!(a.calls.lock().unwrap().len(), 1);
}
