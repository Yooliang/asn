use super::*;
use super::grok_effort_6998_it::set_effort_blocking;

#[tokio::test]
async fn acp_只有_resume_和選項的程式_1917_換得了型號_重開後接回同一段對話和型號() {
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
async fn acp_送了換型號_1917_程式說還是舊的_不算成功() {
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
async fn acp_同一份選項裡的思考強度_1917_調得動_換型號和重開後還是這一檔() {
    let state = tempfile::tempdir().unwrap();
    let agent = worker("Deep", "acp", json!({"args": [fake("fake-acp-options.mjs")], "roster_engine": "deepseek"}));
    let mut h = eh(Some(json!([agent])), &[("FAKE_ACP_STATE", &state.path().display().to_string())], "acp", &[]).await;
    h.put_pull(to_agent(1, "Deep", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let shown = |a: &ByShown| { let v = a.info("Deep").unwrap(); (v["effort"].clone(), v["efforts"].clone()) };
    assert_eq!(shown(&admin), (json!("high"), json!(["off", "low", "high", "max"])));
    assert_eq!(set_effort_blocking(&admin, "Deep", "low").await.unwrap()["effort"], "low");
    set_model_blocking(&admin, "Deep", "deepseek-v4-pro").await.unwrap();
    assert_eq!(shown(&admin).0, "low");
    h.restart().await;
    h.put_pull(to_agent(2, "Deep", "two")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    assert_eq!(shown(&admin).0, "low", "接回對話時照程式說的");
}

async fn acp_送了換型號_1917_程式換到第三種_算沒成功_名單寫真正在用的() {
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

async fn dsh() -> (EH, tempfile::TempDir) {
    let state = tempfile::tempdir().unwrap();
    let agent = worker("Deep", "acp", json!({"args": [fake("fake-acp-options.mjs")], "roster_engine": "deepseek"}));
    let st = state.path().display().to_string();
    (eh(Some(json!([agent])), &[("FAKE_ACP_STATE", &st), ("HOME", &st), ("USERPROFILE", &st)], "acp", &[]).await, state)
}

#[tokio::test]
async fn deepseek_自己的程式_1917_沒有金鑰時說清楚去哪裡登入() {
    let (mut h, _home) = dsh().await;
    h.put_pull(to_agent(1, "Deep", "@@NOKEY")).await;
    h.wait("回覆", |h| h.fr.sent().len() == 1).await;
    let b = &h.bodies()[0];
    assert!(b.contains("Deep 需要登入") && b.contains("執行 dsh web") && !b.contains("DEEPSEEK_API_KEY"), "{b}");
}

#[tokio::test]
async fn acp_用選項換型號_1917_換完用量的上限照新型號算() {
    let set = [("FAKE_ACP_MODELS", "m/big,m/small"), ("FAKE_ACP_LIMITS", "200000,1000"), ("FAKE_ACP_EFFORTS", "m/big=low"), ("FAKE_ACP_TURN_SIZE", "600")];
    let agent = worker("小米", "acp", json!({ "roster_engine": "minimax", "env_pass": set.map(|v| v.0) }));
    let mut h = eh(Some(json!([agent])), &set, "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let mut limits = vec![];
    for (n, model) in [(1, "big"), (2, "small")] {
        if n == 2 {
            wait_not_busy(&admin, "小米").await;
            set_model_blocking(&admin, "小米", model).await.unwrap();
        }
        h.put_pull(to_agent(n, "小米", "信")).await;
        h.wait("回覆", |h| h.fr.sent().len() == n as usize).await;
        h.set.refresh_all().await;
        limits.push(h.set.windows().pop().and_then(|w| w.context_limit));
    }
    assert_eq!(limits, [Some(200_000), Some(1_000)]);
}
