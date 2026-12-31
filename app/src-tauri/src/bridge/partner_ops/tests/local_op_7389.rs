use super::*;

async fn local_done(r: &Rig, req: LocalOpReq) -> Value {
    let id = r.ops.local_op_start(req).unwrap()["id"].as_str().unwrap().to_string();
    for _ in 0..200 {
        let row = r.ops.local_op_status(&id).unwrap();
        if row["status"] != "taken" {
            return row;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    panic!("本機操作一直沒做完");
}

fn consent_off_here_on(r: &Rig) {
    *r.env.cfg.lock().unwrap() = Err(CONSENT_OFF.to_string());
    *r.env.cfg_here.lock().unwrap() = Some(Ok(launch_cfg(&[&r.work])));
}

#[tokio::test]
async fn _7389_開關關著_本機換班照做_交接檔與進度都在_遠端照舊擋() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    consent_off_here_on(&r);
    let remote = r.run("handover", json!({}));
    assert_eq!((remote.status, remote.detail.as_str()), ("failed", CONSENT_OFF));
    assert!(r.terminated().is_empty() && r.launched().is_empty());
    let id = rig_partner(&r, "目標");
    let row = local_done(&r, LocalOpReq { op: "handover".into(), partner_id: id, name: "目標".into(), ..Default::default() }).await;
    assert_eq!(row["status"], "ok", "{row}");
    let path = row["result"]["handoff_path"].as_str().unwrap_or_default();
    assert!(!path.is_empty() && Path::new(path).exists(), "交接檔還在：{row}");
    assert!(r.terminated().contains(&220) && r.launched().len() == 1);
    assert!(r.env.progress.lock().unwrap().is_empty(), "階段不回報後台，改走本機狀態");
}

#[tokio::test]
async fn _7389_開關關著_本機改名與關閉照做() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    consent_off_here_on(&r);
    let id = rig_partner(&r, "目標");
    let row = local_done(&r, LocalOpReq { op: "rename".into(), partner_id: id.clone(), name: "目標".into(), new_name: "新名字".into(), ..Default::default() }).await;
    assert_eq!(row["status"], "ok", "{row}");
    let r2 = rig(Opt { allow_first: 0, ..Opt::default() });
    consent_off_here_on(&r2);
    let id2 = rig_partner(&r2, "目標");
    let row2 = local_done(&r2, LocalOpReq { op: "close".into(), partner_id: id2, name: "目標".into(), ..Default::default() }).await;
    assert_eq!(row2["status"], "ok", "{row2}");
    assert!(r2.terminated().contains(&220));
    let _ = id;
}

#[tokio::test]
async fn _7389_開關關著_本機喚醒用這台自己的啟動設定() {
    let r = resume_rig(Opt { allow_first: 0, ..Opt::default() });
    consent_off_here_on(&r);
    let id = rig_closed(&r, "claude", "離線夥伴", SID);
    let row = local_done(&r, LocalOpReq { op: "resume".into(), partner_id: id.to_string(), name: "離線夥伴".into(), ..Default::default() }).await;
    assert_eq!(row["status"], "ok", "{row}");
    assert_eq!(r.launched().len(), 1);
}

#[tokio::test]
async fn _7389_本機只收四項_沒帶代號不做() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    for op in ["model", "info", "restart", "remove", "interrupt", "new_chat"] {
        assert!(r.ops.local_op_start(LocalOpReq { op: op.into(), partner_id: "p_x".into(), ..Default::default() }).is_err(), "{op}");
    }
    assert!(r.ops.local_op_start(LocalOpReq { op: "close".into(), ..Default::default() }).is_err());
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[tokio::test]
async fn _7389_兩件本機操作先後送出_第一件結果還查得到() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    consent_off_here_on(&r);
    write_session(&r.sessions, 231, "sid-231", "別人", "idle", r.work.to_str().unwrap());
    r.os().table.lock().unwrap().push(p(231, 100, "claude.exe"));
    r.os().alive.lock().unwrap().insert(231);
    let ids = rig_partners(&r, &[(220, "目標"), (231, "別人")]);
    let first = local_done(&r, LocalOpReq { op: "rename".into(), partner_id: ids[0].to_string(), name: "目標".into(), new_name: "新名字".into(), ..Default::default() }).await;
    assert_eq!(first["status"], "ok", "{first}");
    let second = local_done(&r, LocalOpReq { op: "close".into(), partner_id: ids[1].to_string(), name: "別人".into(), ..Default::default() }).await;
    assert_eq!(second["status"], "ok", "{second}");
    let again = r.ops.local_op_status(first["id"].as_str().unwrap()).unwrap();
    assert_eq!(again["status"], "ok", "第一件結果不能被第二件清掉：{again}");
}

#[tokio::test]
async fn _7389_目錄沒有列的離線夥伴_本機喚醒照對話對照接回() {
    let r = resume_rig(Opt { allow_first: 0, ..Opt::default() });
    consent_off_here_on(&r);
    let me = "p_0000000000000000000a";
    let body = json!({ "version": 1, "sessions": { SID: { "partner_id": me, "seen": 5 } } });
    std::fs::write(r.tmp.path().join(crate::partner::store::OLD_SESSIONS_FILE), body.to_string()).unwrap();
    rig_directory(&r, vec![]);
    let row = local_done(&r, LocalOpReq { op: "resume".into(), partner_id: me.into(), name: "離線夥伴".into(), ..Default::default() }).await;
    assert_eq!(row["status"], "ok", "{row}");
    assert_eq!(r.launched().len(), 1);
    assert_eq!(r.ops.take_inherits().len(), 1, "開窗前要交待寫繼承");
}

#[tokio::test]
async fn _7389_pi_忙碌排隊改名走本機_佇列記錄有落檔() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    consent_off_here_on(&r);
    put_pi_window_ext(&r, "小丙", 4001, "busy");
    let who = rig_engine(&r, "pi", "小丙", Some("psid"), Some(4001)).to_string();
    let row = local_done(&r, LocalOpReq { op: "rename".into(), partner_id: who.clone(), name: "小丙".into(), new_name: "小丁".into(), ..Default::default() }).await;
    assert_eq!(row["status"], "ok", "{row}");
    assert_eq!(row["result"]["queued"], json!(true), "{row}");
    assert_eq!(row["result"]["tells_failure"], json!(true), "排隊記錄有落檔，失敗才通知得到：{row}");
    let left = std::fs::read_to_string(r.tmp.path().join(super::super::pi_queue::QUEUE_FILE)).unwrap_or_default();
    assert!(left.contains(&who) && left.contains("小丁"), "佇列檔要有這一筆：{left}");
}

fn close_req(id: &str, shown: &str) -> LocalOpReq {
    LocalOpReq { op: "close".into(), partner_id: id.into(), name: shown.into(), ..Default::default() }
}

#[tokio::test]
async fn _7389_同一位正在處理別的操作時_本機這次不做_放掉後才能做() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    consent_off_here_on(&r);
    let id = rig_partner(&r, "目標");
    let key = r.ops.window_ident(&id).key;
    assert!(r.ops.claim(std::slice::from_ref(&key)));
    let row = local_done(&r, close_req(&id, "目標")).await;
    assert!(row["status"] == "failed" && row["detail"].as_str().unwrap().contains("正在處理上一個操作"), "{row}");
    assert!(r.terminated().is_empty());
    r.ops.release(std::slice::from_ref(&key));
    let row = local_done(&r, close_req(&id, "目標")).await;
    assert_eq!(row["status"], "ok", "{row}");
}

#[tokio::test]
async fn _7389_做完會放掉操作位_關掉的名字有記給收發室() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    consent_off_here_on(&r);
    let id = rig_partner(&r, "目標");
    let row = local_done(&r, LocalOpReq { op: "rename".into(), new_name: "目標".into(), ..close_req(&id, "目標") }).await;
    assert_eq!(row["status"], "failed", "{row}");
    let row = local_done(&r, close_req(&id, "目標")).await;
    assert_eq!(row["status"], "ok", "{row}");
    assert_eq!(r.ops.take_closed(), vec!["目標".to_string()]);
}

#[tokio::test]
async fn _7389_內建通道的夥伴_本機關閉也做得到() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    consent_off_here_on(&r);
    let a = with_acp(&r, &["Grok"]);
    let id = rig_engine(&r, "acp", "Grok", None, None).to_string();
    let row = local_done(&r, close_req(&id, "Grok")).await;
    assert_eq!(row["status"], "ok", "{row}");
    assert_eq!(a.calls.lock().unwrap().len(), 1);
}

#[test]
fn _7389_換班階段寫進本機狀態() {
    let r = rig(Opt::default());
    let seen = Arc::new(Mutex::new(String::new()));
    r.ops.local_twin_with_progress(Some(seen.clone())).env.progress("x", "stage:handoff").unwrap();
    assert_eq!(seen.lock().unwrap().as_str(), "stage:handoff");
}
