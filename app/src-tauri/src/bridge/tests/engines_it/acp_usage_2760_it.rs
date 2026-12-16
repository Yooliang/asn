use super::*;

#[tokio::test]
async fn acp_名單帶內容用量_2760_usage_update_進共用欄位() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_USAGE", "262144,1048576")], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "你好")).await;
    h.wait("回覆寄回", |h| !h.fr.sent().is_empty()).await;
    h.wait("名單帶用量", |h| {
        h.last_roster()["agents"].as_array().map(|a| a.contains(&json!({"name":"Gemini","status":"idle","cwd_label":"工作者","engine":"gemini","context_pct":25,"context_used":262144,"context_limit":1048576}))).unwrap_or(false)
    }).await;
}

#[tokio::test]
async fn acp_沒送用量_2760_名單不放零() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "你好")).await;
    h.wait("回覆寄回", |h| !h.fr.sent().is_empty()).await;
    let agents = h.last_roster()["agents"].as_array().unwrap().clone();
    assert!(agents.contains(&json!({"name":"Gemini","status":"idle","cwd_label":"工作者","engine":"gemini"})), "{agents:?}");
}
