use super::*;

#[tokio::test]
async fn acp_回允許的信帶著提示區段_照樣放行_不會被提示裡的字當成不准() {
    let ask = json!({"notify": ["sender"], "timeout_ms": 20000});
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({"permissions": {"execute": "ask"}, "ask": ask}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "@@EXEC ls -la")).await;
    h.wait("授權詢問寄出", |h| !h.notices.lock().unwrap().is_empty()).await;
    let tips = json!({"v": crate::bridge::mail::tips::now_v(), "at": "2026-12-27T12:15:00Z", "vendor": "auto", "acts": [], "status": [{"who": "self", "quota": {"state": "ok"}}]});
    h.put_pull(mail(2, json!({"to_agent": "Gemini", "body": "允許", "expects_reply": true, "tips": tips}))).await;
    h.wait("最後回覆", |h| h.bodies().iter().any(|b| b.contains("execute:"))).await;
    assert!(h.bodies().iter().any(|b| b.contains("execute:allowed")), "{:?}", h.bodies());
}
