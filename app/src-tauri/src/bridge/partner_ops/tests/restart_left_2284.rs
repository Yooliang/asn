//! #2284：遠端下的換班做到一半時 ASN 被重啟，開機後要把後台那筆結掉。假後台、假環境沿用上層。
//! 還原驗證：拿掉 `pull` 的 `report_left` → 回報那兩支紅；拿掉 `stage` 的 `handover_stage` 或 `finish` 的 `handover_done` → 進行中那支紅；
//! `handover_stage` 少認「closing」或「opening」任一個 → 各自算動手那支紅；`report_left` 不看是哪一次程序記的 → 重開那支紅。
use super::*;
use super::fake_backend::ops_on;
use super::super::restart_left::RESTARTED;

fn record_file(r: &Rig) -> PathBuf {
    r.tmp.path().join("remote-handovers.json")
}

fn record(r: &Rig) -> String {
    std::fs::read_to_string(record_file(r)).unwrap_or_default()
}

/// 以前的程序留下的一筆（沒有這次程序的記號）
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
    for code in [400, 404] {
        let st = Arc::new(Mutex::new(Srv { result_code: code, ..Default::default() }));
        let r = rig_with_server(Opt::default(), st.clone());
        leave(&r, "left-2", false);
        r.ops.pull().await;
        assert_eq!(record(&r), "[]", "{code}：刪掉，不一直重試");
    }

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
fn _2284_關舊與開新各自都算動手_之前的階段不算() {
    for (stage, acting) in [("handoff", false), ("queued", false), ("agents:2", false), ("closing", true), ("opening", true)] {
        let r = rig(Opt::default());
        r.ops.handover_started("h2");
        r.ops.handover_stage("h2", stage);
        assert!(record(&r).contains(&format!("\"acting\":{acting}")), "{stage}：{}", record(&r));
    }
}

#[test]
fn _2284_本機發起的交接不記() {
    let r = rig(Opt::default());
    r.ops.local_twin().handover_started("compact-x");
    assert!(!record(&r).contains("compact-x"));
}

/// 收發室在同一個程序裡重開（例如更新後重啟失敗、恢復收發）：舊的換班還在跑
#[tokio::test]
async fn _2284_同一程序裡收發室重開_還在跑的換班不當遺留() {
    let st = Arc::new(Mutex::new(Srv::default()));
    let r = rig_with_server(Opt::default(), st.clone());
    r.ops.handover_started("h3");
    let again = ops_on(&r, st.clone());
    again.pull().await;
    assert!(st.lock().unwrap().results.is_empty(), "還在跑的不回報：{:?}", st.lock().unwrap().results);
    // 新舊兩份各做各的，誰寫檔都不能把對方那筆弄丟
    again.handover_started("h4");
    r.ops.handover_done("h3");
    assert!(record(&r).contains("h4") && !record(&r).contains("h3"), "{}", record(&r));
}

#[tokio::test]
async fn _8860_夥伴管理_問到空的才算沒有待辦_有請求_問失敗都不算_遺留或結果沒送到另外看得出來() {
    let st = Arc::new(Mutex::new(Srv { result_code: 500, ..Default::default() }));
    let r = rig_with_server(Opt::default(), st.clone());
    assert!(!r.ops.all_sent(), "還沒查過上次有沒有留下東西");
    assert!(r.ops.pull().await && r.ops.all_sent());
    st.lock().unwrap().ops = vec![json!({ "id": "88600004-2222-3333-4444-555555555555", "op": "沒這種", "name": "T-小文" })];
    assert!(!r.ops.pull().await, "有請求");
    wait_results(&st, 1).await;
    assert!(r.ops.pull().await && !r.ops.all_sent(), "後台沒有新的，可是結果還沒送到");

    let left = rig_with_server(Opt::default(), st.clone());
    leave(&left, "left-8860", false);
    assert!(left.ops.pull().await && !left.ops.all_sent(), "上次留下的還沒回報到");

    let old = rig_with_server(Opt::default(), Arc::new(Mutex::new(Srv { unsupported: true, ..Default::default() })));
    assert!(!old.ops.pull().await, "問失敗");
    assert!(old.ops.pull().await, "後台不認得這個動作，之後不再問");
}
