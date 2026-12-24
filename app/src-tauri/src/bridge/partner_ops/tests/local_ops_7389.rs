use super::*;
use crate::bridge::known::{Known, WindowFacts, KNOWN_FILE};

const UNLISTED: &str = "p_0000000000000000000a";

fn off() -> Opt {
    Opt { allow_first: 0, ..Opt::default() }
}

async fn ended(id: &str) -> Value {
    for _ in 0..400 {
        let row = local_rows(&[id.to_string()]).unwrap()["ops"][0].clone();
        assert!(!row.is_null(), "進度查得到這一筆");
        if row["status"] != "taken" {
            return row;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    panic!("一直沒有結果");
}

async fn here(ops: &Arc<PartnerOps>, body: Value) -> Value {
    let mut b = body;
    b["node"] = json!(ops.relay.node);
    let started = start_here(Some(ops.clone()), &b).unwrap().expect("這台的夥伴在這台做");
    ended(started["id"].as_str().unwrap()).await
}

fn corr_text(r: &Rig, id: &str) -> String {
    std::fs::read_to_string(crate::bridge::corrlog::pid_file_of(&r.handoff, id)).unwrap_or_default()
}

#[tokio::test]
async fn _7389_開關關著_這台自己的夥伴照樣關得掉_交接記錄寫這台電腦_不送後台() {
    let st = Arc::new(Mutex::new(Srv::default()));
    let r = rig_with_server(off(), st.clone());
    let id = rig_partner(&r, "目標");
    let row = here(&r.ops, json!({ "op": "close", "partner_id": id })).await;
    assert_eq!(row["status"], "ok", "{row}");
    assert!(r.terminated().contains(&220));
    let log = corr_text(&r, &id);
    assert!(log.contains("下令：這台電腦") && log.contains("動作：關閉視窗") && log.contains("結果：成功"), "{log}");
    assert_eq!(r.ops.take_closed(), ["目標"], "重開機後不接回本人關掉的");
    assert!(st.lock().unwrap().results.is_empty(), "後台沒有這一筆，不回報");
}

#[tokio::test]
async fn _7389_開關關著_別台送來的同一件事照舊擋下_原因照舊() {
    for op in ["close", "rename", "handover", "resume", "model", "restart"] {
        let st = Arc::new(Mutex::new(Srv::default()));
        let r = rig_with_server(off(), st.clone());
        let id = if op == "resume" { rig_closed(&r, "claude", "目標", "sid-220").to_string() } else { rig_partner(&r, "目標") };
        st.lock().unwrap().ops = vec![json!({ "id": format!("local-{op}"), "name": "目標", "partner_id": id, "op": op, "new_name": "新名", "model": "opus", "requested_by": "這台電腦", "requested_by_label": "這台電腦" })];
        r.ops.pull().await;
        let res = wait_results(&st, 1).await;
        assert_eq!((res[0]["status"].as_str(), res[0]["detail"].as_str()), (Some("failed"), Some(CONSENT_OFF)), "{op}");
        assert!(r.terminated().is_empty() && r.launched().is_empty(), "{op}");
    }
}

#[tokio::test]
async fn _7389_連不上網路也能改名與關閉() {
    let r = rig(off());
    let id = rig_partner(&r, "目標");
    *r.env.appear.lock().unwrap() = Some((501, "sid-220".into()));
    let row = here(&r.ops, json!({ "op": "rename", "partner_id": id, "new_name": "新名" })).await;
    assert_eq!(row["status"], "ok", "{row}");
    assert_eq!(r.launched()[0].0, "新名");

    let r = rig(off());
    let id = rig_partner(&r, "目標");
    assert_eq!(here(&r.ops, json!({ "op": "close", "partner_id": id })).await["status"], "ok");
}

#[tokio::test]
async fn _7389_換班接手_看得到做到哪一步_做完寫回結果與交接記錄() {
    let r = rig(off());
    let id = rig_partner(&r, "目標");
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let (notes, me) = (seen.clone(), r.ops.relay.node.clone());
    *r.env.at_launch.lock().unwrap() = Some(Box::new(move || {
        assert_eq!(me, "T");
        let running = super::local_ops::running();
        notes.lock().unwrap().extend(running);
    }));
    let row = here(&r.ops, json!({ "op": "handover", "partner_id": id, "note": "接著做" })).await;
    assert_eq!(row["status"], "ok", "{row}");
    assert!(row["result"]["handoff_path"].as_str().is_some_and(|p| p.contains("交接")), "{row}");
    assert!(seen.lock().unwrap().iter().any(|d| d == "stage:opening"), "{seen:?}");
    assert!(r.env.progress.lock().unwrap().is_empty(), "後台沒有這一筆，不回報階段");
    let log = corr_text(&r, &id);
    assert!(log.contains("下令：這台電腦") && log.contains("換班接手"), "{log}");
}

#[tokio::test]
async fn _7389_喚醒關掉的夥伴_用這台自己的啟動設定() {
    let r = resume_rig(off());
    *r.env.here_cfg.lock().unwrap() = Some(launch_cfg(&[&r.work]));
    *r.env.cfg.lock().unwrap() = Err("這台電腦還沒有可用的啟動設定".into());
    let id = rig_closed(&r, "claude", "離線夥伴", SID).to_string();
    let row = here(&r.ops, json!({ "op": "resume", "partner_id": id })).await;
    assert_eq!(row["status"], "ok", "{row}");
    assert_eq!(r.launched().len(), 1);

    let r = resume_rig(off());
    *r.env.cfg.lock().unwrap() = Ok(launch_cfg(&[]));
    let id = rig_closed(&r, "claude", "離線夥伴", SID).to_string();
    let row = here(&r.ops, json!({ "op": "resume", "partner_id": id })).await;
    let why = row["detail"].as_str().unwrap();
    assert!(why.contains("允許的清單內，不能喚醒") && !why.contains("遠端"), "{why}");
}

#[tokio::test]
async fn _7389_目錄還沒有這一位_存檔記得就喚醒_都不記得才走後台() {
    let r = resume_rig(off());
    rig_directory(&r, vec![]);
    let body = json!({ "node": r.ops.relay.node, "op": "resume", "partner_id": UNLISTED });
    assert_eq!(start_here(Some(r.ops.clone()), &body).unwrap(), None, "這台不知道是哪一段對話");
    let id: PartnerId = UNLISTED.parse().unwrap();
    let mut known = Known::default();
    known.touch(&id, "離線夥伴", "claude", NOW);
    known.set_facts(&id, WindowFacts { session: SID.into(), cwd: r.work.to_string_lossy().into_owned(), asn_opened: true, perm: vec![], hidden: false });
    let file = r.env.pi_home.with_file_name(KNOWN_FILE);
    known.save_if_dirty(&file, crate::heartbeat::now_ms()).unwrap();
    let row = here(&r.ops, json!({ "op": "resume", "partner_id": UNLISTED })).await;
    assert_eq!(row["status"], "ok", "{row}");
}

#[tokio::test]
async fn _7389_內建通道的夥伴_開關關著也能重開() {
    let r = rig(off());
    let acp = with_acp(&r, &["工人"]);
    let id = rig_engine(&r, "acp", "工人", None, None).to_string();
    let row = here(&r.ops, json!({ "op": "restart", "partner_id": id })).await;
    assert_eq!(row["status"], "ok", "{row}");
    assert_eq!(*acp.calls.lock().unwrap(), ["restart 工人"]);
}

#[tokio::test]
async fn _7389_同一位正在做別的事_這台下的也要等() {
    let r = rig(off());
    let id = rig_partner(&r, "目標");
    let _turn = r.ops.turn_guard(id.clone()).unwrap();
    let row = here(&r.ops, json!({ "op": "close", "partner_id": id })).await;
    assert_eq!(row["detail"], "這個視窗正在處理上一個操作，請稍後再試");
    assert!(r.terminated().is_empty());
}

#[tokio::test]
async fn _7389_受保護的視窗與不合格的內容照舊擋下() {
    let r = rig(off());
    let cwd = r.work.to_string_lossy().to_string();
    write_session(&r.sessions, 400, "sid-400", "T-ASN", "idle", &cwd);
    r.os().alive.lock().unwrap().insert(400);
    r.os().table.lock().unwrap().push(p(400, 100, "claude.exe"));
    let id = rig_partners(&r, &[(400, "T-ASN")])[0].to_string();
    assert_eq!(here(&r.ops, json!({ "op": "close", "partner_id": id })).await["detail"], PROTECTED);
    assert!(r.terminated().is_empty());
    let bad = json!({ "node": r.ops.relay.node, "op": "rename", "partner_id": id, "new_name": "-x" });
    assert!(start_here(Some(r.ops.clone()), &bad).is_err());
}

#[test]
fn _7389_別台的夥伴_收發室沒在跑_後台的進度_都照舊走後台() {
    let r = rig(Opt::default());
    let other = json!({ "node": "n0ther", "op": "close", "partner_id": UNLISTED });
    assert_eq!(start_here(Some(r.ops.clone()), &other).unwrap(), None);
    assert_eq!(start_here(None, &json!({ "node": r.ops.relay.node, "op": "close", "partner_id": UNLISTED })).unwrap(), None);
    assert_eq!(local_rows(&["00000000-0000-0000-0000-000000000001".into()]), None);
    assert_eq!(local_rows(&["local-1".into(), "00000000-0000-0000-0000-000000000001".into()]), None);
    assert_eq!(local_rows(&[]), None);
}
