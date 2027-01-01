use super::fake_backend::ops_on;
use super::*;

const LONG_AGO: u64 = 9_000;

fn op(id: &str, kind: &str, taken: u64) -> Value {
    json!({ "id": format!("again-{kind}"), "name": "目標", "partner_id": id, "op": kind, "new_name": "新名", "model": "opus", "requested_by": "U1", "created_at": "t", "again": true, "taken_sec": taken, "age_sec": taken })
}

async fn give(ops: &Arc<PartnerOps>, st: &Arc<Mutex<Srv>>, row: Value) {
    st.lock().unwrap().ops = vec![row];
    ops.pull().await;
    tokio::time::sleep(std::time::Duration::from_millis(60)).await;
}

async fn rig_here() -> (Rig, Arc<Mutex<Srv>>, String) {
    let st = Arc::new(Mutex::new(Srv::default()));
    let r = rig_with_server(Opt::default(), st.clone());
    let id = rig_partner(&r, "目標");
    (r, st, id)
}

#[tokio::test]
async fn _8683_第一次沒收到的關閉_再給時照做_一直再給或收發橋重開都只關一次() {
    let (r, st, id) = rig_here().await;
    give(&r.ops, &st, op(&id, "close", 20)).await;
    assert_eq!(wait_results(&st, 1).await[0]["status"], "ok");
    let closed = r.terminated();
    assert!(!closed.is_empty());
    give(&r.ops, &st, op(&id, "close", 25)).await;
    give(&ops_on(&r, st.clone()), &st, op(&id, "close", 30)).await;
    assert_eq!(r.terminated(), closed);
    assert_eq!(st.lock().unwrap().results.len(), 1);
}

#[tokio::test]
async fn _8683_重開_asn_之前交出的_關閉改名換模型換班都不再做一次_說不確定請再按() {
    for kind in ["close", "rename", "model", "handover", "resume"] {
        let (r, st, id) = rig_here().await;
        for _ in 0..2 {
            give(&r.ops, &st, op(&id, kind, LONG_AGO)).await;
        }
        let got = wait_results(&st, 1).await;
        assert_eq!(got.len(), 1, "{kind}：{got:?}");
        assert_eq!((got[0]["status"].as_str(), got[0]["detail"].as_str()), (Some("failed"), Some(crate::handed::UNSURE)), "{kind}");
        assert!(r.terminated().is_empty(), "{kind}");
    }
}

#[tokio::test]
async fn _8683_重開前做好的_結果還沒送到_只補原本的結果_不改口說不確定() {
    let (r, st, id) = rig_here().await;
    let kept = json!([{ "action": "partner_op_result", "id": "again-close", "body": { "id": "again-close", "status": "ok", "detail": "已關閉" }, "at_ms": crate::heartbeat::now_ms() }]);
    std::fs::write(r.tmp.path().join("unsent-op-results.json"), kept.to_string()).unwrap();
    give(&r.ops, &st, op(&id, "close", LONG_AGO)).await;
    let got = wait_results(&st, 1).await;
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert_eq!((st.lock().unwrap().results.len(), got[0]["status"].as_str(), got[0]["detail"].as_str()), (1, Some("ok"), Some("已關閉")));
    assert!(r.terminated().is_empty());
}

#[tokio::test]
async fn _8683_換班做到一半重開_由原本那支收尾_不另外回一句蓋掉() {
    let (r, st, id) = rig_here().await;
    st.lock().unwrap().result_code = 500;
    let record = r.tmp.path().join("remote-handovers.json");
    std::fs::write(&record, json!([{ "id": "again-handover", "started_ms": 1, "acting": true }]).to_string()).unwrap();
    give(&r.ops, &st, op(&id, "handover", LONG_AGO)).await;
    st.lock().unwrap().result_code = 0;
    give(&r.ops, &st, op(&id, "handover", LONG_AGO + 5)).await;
    let got = st.lock().unwrap().results.clone();
    assert_eq!(got.iter().map(|x| x["status"].as_str().unwrap()).collect::<Vec<_>>(), ["unconfirmed", "unconfirmed"]);
    assert!(r.terminated().is_empty());
    assert_eq!(std::fs::read_to_string(&record).unwrap(), "[]");
}
