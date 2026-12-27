use super::*;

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

async fn dsh() -> (EH, tempfile::TempDir) {
    let state = tempfile::tempdir().unwrap();
    let agent = worker("Deep", "acp", json!({"args": [fake("fake-acp-options.mjs")], "roster_engine": "deepseek"}));
    let st = state.path().display().to_string();
    (eh(Some(json!([agent])), &[("FAKE_ACP_STATE", &st), ("HOME", &st), ("USERPROFILE", &st)], "acp", &[]).await, state)
}

#[tokio::test]
async fn deepseek_自己的程式_1917_沒先問就去讀放金鑰的地方_當場停掉_讀一般的檔照常() {
    let (mut h, home) = dsh().await;
    let key = home.path().join(".ssh").join("id_ed25519");
    h.put_pull(to_agent(1, "Deep", &format!("@@READ {}", key.display()))).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let b = &h.bodies()[0];
    assert!(b.contains("想做不被允許的事") && b.contains("已立刻中止") && !b.contains("讀完了"), "{b}");
    h.put_pull(to_agent(2, "Deep", "@@READ /opt/readme.txt")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("讀完了"), "停掉之後下一封要照常：{}", h.bodies()[1]);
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
async fn deepseek_自己的程式_1917_每次都帶上_asn_的限制_而且排在最後() {
    let (mut h, home) = dsh().await;
    h.put_pull(to_agent(1, "Deep", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let started = std::fs::read_to_string(home.path().join("argv.jsonl")).unwrap();
    let args: Vec<String> = serde_json::from_str(started.lines().last().unwrap()).unwrap();
    assert_eq!(args.len(), 2, "{args:?}");
    assert_eq!(args[0], "--patch");
    let limits = std::fs::read_to_string(&args[1]).unwrap();
    for must in ["mode: workspace-write", "policy: ask", "defaultPreset: workspace-write", "additionalWritableRoots: []", "runnerCommand: []"] {
        assert!(limits.contains(must), "少了 {must}");
    }
    assert!(!limits.contains("sandbox: danger-full-access") && !limits.contains("never"), "{limits}");
}

#[tokio::test]
async fn deepseek_自己的程式_1917_對話被改成不先問_或看不出來_就不接回_改開新的() {
    let real: Value = serde_json::from_str(include_str!("../../../../tests/fixtures/acp-options/dsh-session-record-0.3.0-rc.4.json")).unwrap();
    for changed in [Some(real["full_access"].to_string()), Some("看不懂".into()), None] {
        let (mut h, home) = dsh().await;
        h.put_pull(to_agent(1, "Deep", "one")).await;
        h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
        let before = session_of(&h, "wid-Deep");
        let record = home.path().join(".dsh/storages/session_projcache/sessions").join(format!("{}.json", before));
        match &changed {
            Some(text) => std::fs::write(&record, text).unwrap(),
            None => std::fs::remove_file(&record).unwrap(),
        }
        h.restart().await;
        h.put_pull(to_agent(2, "Deep", "two")).await;
        h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
        assert!(h.bodies()[1].contains("[第1輪"), "{changed:?}：{}", h.bodies()[1]);
        assert_ne!(session_of(&h, "wid-Deep"), before);
        assert!(h.log_text().contains("擋不住它，所以不接回"), "{}", h.log_text());
    }
}

#[tokio::test]
async fn deepseek_自己的程式_1917_對話的紀錄比狀態新_看不出最後設成什麼_也不接回() {
    let (mut h, home) = dsh().await;
    h.put_pull(to_agent(1, "Deep", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let before = session_of(&h, "wid-Deep");
    let log = home.path().join(".dsh/sessions/--work--").join(&before).join("session.v4.jsonl.zstd");
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
    std::fs::File::options().write(true).open(&log).unwrap().set_modified(later).unwrap();
    h.restart().await;
    h.put_pull(to_agent(2, "Deep", "two")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert_ne!(session_of(&h, "wid-Deep"), before);
}
