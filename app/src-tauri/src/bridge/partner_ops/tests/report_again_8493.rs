use super::*;
use super::fake_backend::{ops_on, HANG};

async fn pull_until(ops: &Arc<PartnerOps>, st: &Arc<Mutex<Srv>>, n: usize) -> Vec<Value> {
    for _ in 0..200 {
        ops.pull().await;
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        if st.lock().unwrap().results.len() >= n {
            break;
        }
    }
    st.lock().unwrap().results.clone()
}

async fn stays_at(ops: &Arc<PartnerOps>, st: &Arc<Mutex<Srv>>, n: usize) {
    for _ in 0..6 {
        ops.pull().await;
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert_eq!(st.lock().unwrap().results.len(), n, "不再重送");
}

async fn closed_but_not_told(code: u16) -> (Rig, Arc<Mutex<Srv>>) {
    let st = Arc::new(Mutex::new(Srv { result_code: code, ..Default::default() }));
    let r = rig_with_server(Opt::default(), st.clone());
    let id = rig_partner(&r, "目標");
    st.lock().unwrap().ops = vec![json!({ "id": "c1", "name": "目標", "partner_id": id, "op": "close", "requested_by": "U1", "created_at": "t" })];
    r.ops.pull().await;
    let first = wait_results(&st, 1).await;
    assert_eq!((first[0]["id"].as_str(), first[0]["status"].as_str()), (Some("c1"), Some("ok")), "前提：視窗真的關了");
    assert!(!r.terminated().is_empty());
    (r, st)
}

#[tokio::test]
async fn _8493_關好了但回報沒送到_下次取件補報同一個結果_送到就停() {
    let (r, st) = closed_but_not_told(502).await;
    let closed = r.terminated();
    st.lock().unwrap().result_code = 0;
    let got = pull_until(&r.ops, &st, 2).await;
    assert_eq!(got.len(), 2, "{got:?}");
    assert_eq!(got[0], got[1], "補報的就是原本那個結果");
    stays_at(&r.ops, &st, 2).await;
    assert_eq!(r.terminated(), closed, "只補報，不再關一次");
}

#[tokio::test]
async fn _8493_沒送到的結果_重開之後照樣補報() {
    let (r, st) = closed_but_not_told(502).await;
    let again = ops_on(&r, st.clone());
    st.lock().unwrap().result_code = 0;
    let got = pull_until(&again, &st, 2).await;
    assert_eq!(got.len(), 2, "{got:?}");
    assert_eq!(got[0], got[1]);
    stays_at(&again, &st, 2).await;
}

#[tokio::test]
async fn _8493_後台說那筆已經結束_就丟掉不再送() {
    for code in [404, 400] {
        let (r, st) = closed_but_not_told(502).await;
        st.lock().unwrap().result_code = code;
        assert_eq!(pull_until(&r.ops, &st, 2).await.len(), 2);
        stays_at(&r.ops, &st, 2).await;
        st.lock().unwrap().result_code = 0;
        stays_at(&r.ops, &st, 2).await;
    }
}

#[tokio::test]
async fn _8493_換班做完正在回報時重開_補報的是做完_不是沒做成() {
    let st = Arc::new(Mutex::new(Srv { result_code: HANG, ..Default::default() }));
    let r = rig_with_server(Opt::default(), st.clone());
    write_old_transcript(&r);
    let id = rig_partner(&r, "目標");
    st.lock().unwrap().ops = vec![json!({ "id": "h1", "name": "目標", "partner_id": id, "op": "handover", "requested_by": "U1", "created_at": "t" })];
    r.ops.pull().await;
    let first = wait_results(&st, 1).await;
    assert_eq!(first[0]["status"], "ok", "{first:?}");
    assert!(!std::fs::read_to_string(r.tmp.path().join("remote-handovers.json")).unwrap().contains("h1"), "結果已經留好，不再當成做到一半");
    let again = ops_on(&r, st.clone());
    st.lock().unwrap().result_code = 0;
    let got = pull_until(&again, &st, 2).await;
    assert_eq!(got.len(), 2, "{got:?}");
    assert_eq!(got[0], got[1]);
}
