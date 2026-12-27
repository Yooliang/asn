use super::*;
use crate::relay::tests::fake_server;
use serde_json::json;

fn dead() -> String {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    format!("http://{}/relay", l.local_addr().unwrap())
}

fn outbox(url: String, file: PathBuf, again: &'static [u64]) -> Arc<ResultOutbox> {
    let relay = Arc::new(Relay::new(url, "fake-test-key".into(), "T".into(), "T-ASN".into()));
    ResultOutbox::with_again(relay, Arc::new(BridgeLog::new(None)), Some(file), again)
}

#[tokio::test]
async fn _8493_沒送到就自己隔一會再送_不等下一次取件_送完三次還不行就留著() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("r.json");
    let (url, seen) = fake_server(502);
    let o = outbox(url, f.clone(), &[10, 10, 10]);
    o.report("partner_op_result", json!({ "id": "a", "status": "ok" })).await;
    for _ in 0..200 {
        if !o.again.load(Ordering::SeqCst) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(seen.lock().unwrap().len(), 4, "第一次加上三次補報");
    assert_eq!(o.waiting().len(), 1);
}

#[tokio::test]
async fn _8493_連不上時一輪只試一筆_後台單筆出錯不擋別筆() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("r.json");
    let kept: Vec<Value> = ["a", "b"].iter().map(|id| json!({ "action": "launch_result", "id": id, "body": { "id": id }, "at_ms": now_ms() })).collect();
    std::fs::write(&f, json!(kept).to_string()).unwrap();
    let (url, seen) = fake_server(500);
    outbox(url, f.clone(), &[]).resend_round().await;
    assert_eq!(seen.lock().unwrap().len(), 2);
    let o = outbox(dead(), f, &[]);
    o.resend_round().await;
    assert_eq!(o.waiting().len(), 2, "都還留著");
}

#[tokio::test]
async fn _8493_留超過七天的不再送_檔案壞掉當成沒有() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("r.json");
    let (url, seen) = fake_server(200);
    let o = outbox(url, f.clone(), &[]);
    std::fs::write(&f, json!([{ "action": "launch_result", "id": "old", "body": { "id": "old" }, "at_ms": now_ms() - KEEP_MS - 1 }]).to_string()).unwrap();
    o.resend_round().await;
    std::fs::write(&f, "{壞掉").unwrap();
    o.resend_round().await;
    assert_eq!(seen.lock().unwrap().len(), 0);
    o.report("launch_result", json!({ "id": "new" })).await;
    assert_eq!(seen.lock().unwrap().len(), 1);
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "[]");
}
