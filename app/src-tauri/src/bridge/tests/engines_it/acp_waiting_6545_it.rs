use super::*;

async fn status_now(h: &mut EH, engine: &str) -> (Value, Value) {
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    let agents = h.last_roster()["agents"].as_array().cloned().unwrap_or_default();
    let a = agents.iter().find(|a| a["engine"] == engine).unwrap_or_else(|| panic!("{engine} 不在名單：{agents:?}"));
    (a["status"].clone(), a["state_source"].clone())
}

async fn ask_then_allow(protocol: &str, body: &str) {
    let ask = json!({"roster_engine": "grok", "permissions": {"execute": "ask"}, "ask": {"notify": ["sender"], "timeout_ms": 60000}});
    let mut h = eh(Some(json!([worker("小葛", protocol, ask), worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    assert_eq!(status_now(&mut h, "grok").await, (json!("idle"), json!("acp-worker")));
    h.put_pull(to_agent(1, "小葛", body)).await;
    h.wait("授權詢問寄出", |h| !h.notices.lock().unwrap().is_empty()).await;
    assert_eq!(status_now(&mut h, "grok").await, (json!("waiting"), json!("acp-worker")), "{}", h.last_roster());
    assert_eq!(admin.info("小葛").unwrap()["status"], "waiting", "詳情跟名單一樣");
    assert_eq!(status_now(&mut h, "gemini").await.0, "idle", "別位沒在問人");
    assert!(admin.restart("小葛").unwrap_err().contains("處理信件"), "等核准時這一輪還沒結束，照舊不能重開");
    let text = h.notices.lock().unwrap()[0].body.clone();
    let id: String = text.split("［授權詢問 ").nth(1).unwrap().chars().take(4).collect();
    h.put_pull(mail(2, json!({"to_agent": "小葛", "body": format!("允許 {id}")}))).await;
    h.wait("最後回覆", |h| h.fr.sent().iter().any(|m| m["reply_to"] == uid(1).as_str())).await;
    wait_not_busy(&admin, "小葛").await;
    assert_eq!(status_now(&mut h, "grok").await.0, "idle", "答完就不再是等你回應");
    assert_eq!(admin.info("小葛").unwrap()["status"], "ok");
}

#[tokio::test]
async fn acp_詢問寄出後名單與詳情變成_waiting_帶來源_答完回到閒置_6545() {
    ask_then_allow("acp", "@@EXEC ls -la").await;
}

#[tokio::test]
async fn agy_事後問人時名單與詳情也是_waiting_6545() {
    ask_then_allow("agy-stream", "@@RUN make").await;
}
