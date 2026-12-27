use super::*;

#[tokio::test]
async fn acp_只有_resume_和選項的程式_1917_換得了型號_重開後接回同一段對話和型號() {
    let state = tempfile::tempdir().unwrap();
    let agent = worker("Deep", "acp", json!({"args": [fake("fake-acp-options.mjs")], "roster_engine": "deepseek"}));
    let mut h = eh(Some(json!([agent])), &[("FAKE_ACP_STATE", &state.path().display().to_string())], "acp", &[]).await;
    h.put_pull(to_agent(1, "Deep", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("[第1輪 模型=deepseek-v4-flash]"), "{}", h.bodies()[0]);
    let before = session_of(&h, "wid-Deep");
    let admin = ByShown(h.set.acp_admin().unwrap());
    set_model_blocking(&admin, "Deep", "deepseek-v4-pro").await.unwrap();
    assert!(set_model_blocking(&admin, "Deep", "deepseek-v9").await.is_err(), "沒列出的型號不准換");
    h.restart().await;
    h.put_pull(to_agent(2, "Deep", "two")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("[第2輪 模型=deepseek-v4-pro]"), "接回同一段對話和選好的型號：{}", h.bodies()[1]);
    assert_eq!(session_of(&h, "wid-Deep"), before);
    assert!(!h.log_text().contains("接回對話失敗"), "{}", h.log_text());
}
