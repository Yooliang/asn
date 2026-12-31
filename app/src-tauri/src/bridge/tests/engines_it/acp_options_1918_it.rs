use super::*;

#[tokio::test]
async fn acp_只有_resume_和選項的程式_1918_換得了型號_重開後接回同一段對話和型號() {
    let state = tempfile::tempdir().unwrap();
    let agent = worker("Deep", "acp", json!({"args": [fake("fake-acp-options.mjs")], "roster_engine": "deepseek"}));
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([agent])), &[("FAKE_ACP_STATE", &st), ("HOME", &st), ("USERPROFILE", &st)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Deep", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("[第1輪 模型=deepseek-v4-flash]"), "{}", h.bodies()[0]);
    let before = session_of(&h, "wid-Deep");
    let admin = ByShown(h.set.acp_admin().unwrap());
    set_model_blocking(&admin, "Deep", "deepseek-v4-pro").await.unwrap();
    assert!(set_model_blocking(&admin, "Deep", "deepseek-v9").await.is_err(), "沒列出的型號不准換");
    let gone = set_model_blocking(&admin, "Deep", "deepseek-v4-flash").await.unwrap_err();
    assert!(gone.contains("deepseek-v4-pro") && gone.contains("deepseek-flash"), "換完以後程式給的清單少了這一個，要照新的清單擋：{gone}");
    h.restart().await;
    h.put_pull(to_agent(2, "Deep", "two")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("[第2輪 模型=deepseek-v4-pro]"), "接回同一段對話和選好的型號：{}", h.bodies()[1]);
    assert_eq!(session_of(&h, "wid-Deep"), before);
    assert!(!h.log_text().contains("接回對話失敗"), "{}", h.log_text());
}

#[tokio::test]
async fn acp_送了換型號_1918_程式說還是舊的_不算成功() {
    let state = tempfile::tempdir().unwrap();
    let agent = worker("Deep", "acp", json!({"args": [fake("fake-acp-options.mjs")], "env_pass": ["FAKE_ACP_STATE", "FAKE_ACP_STUCK"]}));
    let stuck = r#"["deepseek-official","deepseek-v4-pro"]"#;
    let mut h = eh(Some(json!([agent])), &[("FAKE_ACP_STATE", &state.path().display().to_string()), ("FAKE_ACP_STUCK", stuck)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Deep", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let e = set_model_blocking(&admin, "Deep", "deepseek-v4-pro").await.unwrap_err();
    assert!(e.contains("deepseek-v4-flash"), "{e}");
    assert_eq!(admin.info("Deep").unwrap()["model"], json!("deepseek-v4-flash"));
}

#[tokio::test]
async fn acp_送了換型號_1918_程式換到第三種_算沒成功_名單寫真正在用的() {
    let state = tempfile::tempdir().unwrap();
    let agent = worker("Deep", "acp", json!({"args": [fake("fake-acp-options.mjs")], "env_pass": ["FAKE_ACP_STATE", "FAKE_ACP_LANDS"]}));
    let lands = r#"["deepseek-official","deepseek-flash"]"#;
    let mut h = eh(Some(json!([agent])), &[("FAKE_ACP_STATE", &state.path().display().to_string()), ("FAKE_ACP_LANDS", lands)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Deep", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let e = set_model_blocking(&admin, "Deep", "deepseek-v4-pro").await.unwrap_err();
    assert!(e.contains("deepseek-flash"), "{e}");
    assert_eq!(admin.info("Deep").unwrap()["model"], json!("deepseek-flash"));
}

#[tokio::test]
async fn acp_送了換型號_1918_程式沒說現在用哪個_算沒成功_名單照舊() {
    for silent in ["none", "no-current"] {
        let state = tempfile::tempdir().unwrap();
        let agent = worker("Deep", "acp", json!({"args": [fake("fake-acp-options.mjs")], "env_pass": ["FAKE_ACP_STATE", "FAKE_ACP_SILENT"]}));
        let mut h = eh(Some(json!([agent])), &[("FAKE_ACP_STATE", &state.path().display().to_string()), ("FAKE_ACP_SILENT", silent)], "acp", &[]).await;
        h.put_pull(to_agent(1, "Deep", "one")).await;
        h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
        let admin = ByShown(h.set.acp_admin().unwrap());
        let e = set_model_blocking(&admin, "Deep", "deepseek-v4-pro").await.unwrap_err();
        assert!(e.contains("沒有說現在用哪個型號"), "{silent}：{e}");
        assert_eq!(admin.info("Deep").unwrap()["model"], json!("deepseek-v4-flash"), "{silent}");
    }
}

#[tokio::test]
async fn acp_只有_resume_的程式_1918_舊對話不見了_開新的_記錄講明() {
    let state = tempfile::tempdir().unwrap();
    let agent = worker("Deep", "acp", json!({"args": [fake("fake-acp-options.mjs")]}));
    let mut h = eh(Some(json!([agent])), &[("FAKE_ACP_STATE", &state.path().display().to_string())], "acp", &[]).await;
    h.put_pull(to_agent(1, "Deep", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let before = session_of(&h, "wid-Deep");
    for f in std::fs::read_dir(state.path()).unwrap() {
        std::fs::remove_file(f.unwrap().path()).unwrap();
    }
    h.restart().await;
    h.put_pull(to_agent(2, "Deep", "two")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("[第1輪"), "{}", h.bodies()[1]);
    assert_ne!(session_of(&h, "wid-Deep"), before);
    assert!(h.log_text().contains("接回對話失敗（Resume），改開新的") && h.log_text().contains("先前的對話找不到了，已開新的"), "{}", h.log_text());
}
