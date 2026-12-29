use super::*;

const ONE_TURN: &str = r#"{"inputTokens":2000,"outputTokens":100,"totalTokens":2100,"cachedReadTokens":600,"cacheCreationTokens":200,"reasoningTokens":14,"modelCalls":2}"#;

fn ledger(h: &EH) -> Value {
    serde_json::from_str(&std::fs::read_to_string(h.work.path().join("acp-sessions.json")).unwrap()).unwrap()
}

fn spent(h: &EH, wid: &str) -> Value {
    ledger(h)["workers"][wid]["spent"].clone()
}

fn turns(n: u64) -> Value {
    json!({ "input": 1200 * n, "output": 100 * n, "cache_write": 200 * n, "cache_read": 600 * n })
}

#[tokio::test]
async fn _7808_每一輪都加進這段對話_被取消的那一輪也算_重開後接著加() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let env = [("FAKE_ACP_STATE", st.as_str()), ("FAKE_ACP_LOAD", "1"), ("FAKE_ACP_TURN_USAGE", ONE_TURN)];
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &env, "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert_eq!(spent(&h, "wid-Gemini"), turns(1), "快取讀取與寫入從輸入裡扣掉、各自另列");
    h.put_pull(to_agent(2, "Gemini", "@@CANCELLED")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert_eq!(spent(&h, "wid-Gemini"), turns(2), "取消的那一輪也用掉了");
    let sid = session_of(&h, "wid-Gemini");
    h.restart().await;
    h.put_pull(to_agent(3, "Gemini", "three")).await;
    h.wait("回覆3", |h| h.fr.sent().len() == 3).await;
    assert_eq!((session_of(&h, "wid-Gemini"), spent(&h, "wid-Gemini")), (sid, turns(3)), "接回同一段對話，不歸零、不重算");
}

#[tokio::test]
async fn _7808_換了新對話從頭加_沒帶用量的不記() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_TURN_USAGE", ONE_TURN)], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let sid = session_of(&h, "wid-Gemini");
    h.restart().await;
    h.put_pull(to_agent(2, "Gemini", "two")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert_ne!(session_of(&h, "wid-Gemini"), sid);
    assert_eq!(spent(&h, "wid-Gemini"), turns(1), "前一段的不帶過來");

    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert_eq!(spent(&h, "wid-Gemini"), Value::Null);
}

#[tokio::test]
async fn _7808_登入失效丟掉舊對話又放回去時_累積跟著放回去() {
    for (name, spawn_fails) in [("StillOut", false), ("FailSpawn7808", true)] {
        let state = tempfile::tempdir().unwrap();
        let st = state.path().display().to_string();
        let mut h = eh(Some(json!([worker(name, "agy-stream", json!({}))])), &[("FAKE_AGY_STATE", &st)], "acp", &[]).await;
        let wid = format!("wid-{name}");
        h.put_pull(to_agent(1, name, "你好")).await;
        h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
        let mut l = ledger(&h);
        l["workers"][&wid]["spent"] = turns(5);
        h.set.stop();
        std::fs::write(h.work.path().join("acp-sessions.json"), l.to_string()).unwrap();
        h.restart().await;
        let before = session_of(&h, &wid);
        if spawn_fails {
            crate::bridge::engines::acp_worker::test_hooks::fail_spawn_in(name, 2);
        }
        let sent = h.fr.sent().len();
        h.put_pull(to_agent(2, name, "@@AUTH")).await;
        h.wait("丟掉舊對話", |h| h.log_text().contains("丟掉它，改開新對話再試一次")).await;
        h.wait("回報", |h| h.fr.sent().len() > sent).await;
        assert_eq!((session_of(&h, &wid), spent(&h, &wid)), (before, turns(5)), "{name}");
    }
}

#[tokio::test]
async fn _7808_開新對話沒開成_換回原本那一段時_累積跟著放回去() {
    let env = [("FAKE_ACP_LOAD", "1"), ("FAKE_ACP_TURN_USAGE", ONE_TURN)];
    let mut h = eh(Some(json!([worker("FailNew7808", "acp", json!({}))])), &env, "acp", &[]).await;
    h.put_pull(to_agent(1, "FailNew7808", "one")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    let before = (session_of(&h, "wid-FailNew7808"), spent(&h, "wid-FailNew7808"));
    assert_eq!(before.1, turns(1));
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_not_busy(&admin, "FailNew7808").await;
    crate::bridge::engines::acp_worker::test_hooks::fail_spawn_in("FailNew7808", 1);
    assert!(tokio::task::spawn_blocking(move || admin.new_chat("FailNew7808", "")).await.unwrap().is_err());
    assert_eq!((session_of(&h, "wid-FailNew7808"), spent(&h, "wid-FailNew7808")), before);
}
