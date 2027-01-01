use super::*;

const RAW: &str = "No agent named 'T-X' is currently addressable.";

async fn told(why: &str) -> (String, bool) {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0).await;
    h.core.on_worker_line(res(&format!("FAIL {} {why}", uid(1))), T0 + 5).await;
    assert_eq!(h.fr.acked(), vec![uid(1)]);
    (h.fr.sent()[0]["body"].as_str().unwrap().to_string(), h.core.log.has(&format!("forward failed id={}: {why}", uid(1))))
}

#[tokio::test]
async fn 收發室說英文的失敗原因_寄件人看到白話_原文只在記錄檔() {
    assert_eq!(told(RAW).await, ("[收發室] 轉交給 T-乙 失敗。請先看一下它的狀況，再寄一次。".to_string(), true));
    assert_eq!(told("對方不收").await, ("[收發室] 轉交給 T-乙 失敗：對方不收".to_string(), true));
}
