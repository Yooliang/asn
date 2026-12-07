//! #2284：遠端下的換班做到一半時 ASN 被重啟，開機後要把後台那筆結掉。假後台、假環境沿用上層。
//! 還原驗證：拿掉 `pull` 的 `report_left` → 回報那三支紅；拿掉 `stage` 的 `handover_stage` 或 `finish` 的 `handover_done` → 進行中那支紅。
use super::*;
use super::super::restart_left::RESTARTED;

fn record_file(r: &Rig) -> PathBuf {
    r.tmp.path().join("remote-handovers.json")
}

fn record(r: &Rig) -> String {
    std::fs::read_to_string(record_file(r)).unwrap_or_default()
}

/// 上一次啟動留下的一筆
fn leave(r: &Rig, id: &str, acting: bool) {
    std::fs::write(record_file(r), json!([{ "id": id, "started_ms": 1, "acting": acting }]).to_string()).unwrap();
}

#[tokio::test]
async fn _2284_上次留下的換班_開機後回報掉_一次就好() {
    for (acting, status) in [(false, "failed"), (true, "unconfirmed")] {
        let st = Arc::new(Mutex::new(Srv::default()));
        let r = rig_with_server(Opt::default(), st.clone());
        leave(&r, "left-1", acting);
        r.ops.pull().await;
        r.ops.pull().await;
        let got = st.lock().unwrap().results.clone();
        assert_eq!(got.len(), 1, "只回報一次：{got:?}");
        assert_eq!((got[0]["id"].as_str(), got[0]["status"].as_str()), (Some("left-1"), Some(status)));
        if !acting {
            assert_eq!(got[0]["detail"], RESTARTED);
        }
        assert_eq!(record(&r), "[]");
    }
}

#[tokio::test]
async fn _2284_後台說那筆已經結了就刪掉_暫時壞掉就留著下次再試() {
    let st = Arc::new(Mutex::new(Srv { result_code: 404, ..Default::default() }));
    let r = rig_with_server(Opt::default(), st.clone());
    leave(&r, "left-2", false);
    r.ops.pull().await;
    assert_eq!(record(&r), "[]", "後台不認得：刪掉，不一直重試");

    let st = Arc::new(Mutex::new(Srv { result_code: 500, ..Default::default() }));
    let r = rig_with_server(Opt::default(), st.clone());
    leave(&r, "left-3", false);
    r.ops.pull().await;
    assert!(record(&r).contains("left-3"), "{}", record(&r));
    st.lock().unwrap().result_code = 0;
    r.ops.pull().await;
    assert_eq!(record(&r), "[]");
    assert_eq!(st.lock().unwrap().results.len(), 2);
}

#[tokio::test]
async fn _2284_換班進行中有記_動手關舊視窗後記成已動手_做完就刪() {
    let st = Arc::new(Mutex::new(Srv::default()));
    let r = rig_with_server(Opt::default(), st.clone());
    write_old_transcript(&r);
    let id = rig_partner(&r, "目標");
    let seen: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));
    let (file, at) = (record_file(&r), seen.clone());
    *r.env.at_launch.lock().unwrap() = Some(Box::new(move || *at.lock().unwrap() = std::fs::read_to_string(&file).unwrap_or_default()));
    st.lock().unwrap().ops = vec![json!({ "id": "h1", "name": "目標", "partner_id": id, "op": "handover", "requested_by": "U1", "created_at": "t" })];
    r.ops.pull().await;
    let res = wait_results(&st, 1).await;
    assert_eq!(res[0]["status"], "ok", "{res:?}");
    let during = seen.lock().unwrap().clone();
    assert!(during.contains("\"id\":\"h1\"") && during.contains("\"acting\":true"), "開新視窗那一刻：{during}");
    for _ in 0..200 {
        if record(&r) == "[]" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert_eq!(record(&r), "[]");
}

#[test]
fn _2284_還沒動手的記成未動手_本機發起的交接不記() {
    let r = rig(Opt::default());
    r.ops.handover_started("h2");
    r.ops.handover_stage("h2", "handoff");
    assert!(record(&r).contains("\"acting\":false"), "{}", record(&r));
    r.ops.local_twin().handover_started("compact-x");
    assert!(!record(&r).contains("compact-x"));
}
