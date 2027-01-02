use super::{keep_effort, meta_limit, no_effort, store_usage, usage_of_prompt, usage_of_update, AcpClient, AcpOpts, ContextRead, Effort, SessionIdTable};
use crate::bridge::engines::BoxFut;
use serde_json::json;
use std::sync::{Arc, Mutex};

fn fake_client(dir: &tempfile::TempDir, usage: &str, log: crate::bridge::engines::rpc::Log) -> AcpClient {
    fake_client_env(dir, usage, &[], log)
}

pub(super) fn fake_client_env(dir: &tempfile::TempDir, usage: &str, extra: &[(&str, &str)], log: crate::bridge::engines::rpc::Log) -> AcpClient {
    fake_client_as("node", dir, usage, extra, log)
}

pub(super) fn fake_client_as(command: &str, dir: &tempfile::TempDir, usage: &str, extra: &[(&str, &str)], log: crate::bridge::engines::rpc::Log) -> AcpClient {
    let fake = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-acp-worker.mjs").display().to_string();
    let mut env = crate::bridge::engines::acp_sensitive::env_without_homes();
    env.push(("FAKE_ACP_USAGE".into(), usage.into()));
    for (k, v) in extra {
        env.push((k.to_string(), v.to_string()));
    }
    AcpClient::spawn(AcpOpts {
        command: command.into(),
        args: vec![fake],
        cwd: dir.path().to_path_buf(),
        env,
        log,
        on_permission: Arc::new(|_| -> BoxFut<'static, bool> { Box::pin(async { false }) }),
        on_aside: Arc::new(|_| {}),
        on_plan: Arc::new(|_| -> BoxFut<'static, bool> { Box::pin(async { false }) }),
        on_activity: Arc::new(|| {}),
        on_exit: Arc::new(|_| {}),
        on_end: None,
    })
    .unwrap()
}

#[test]
fn 用量更新_2760_只收合理的一對() {
    let up = |used: serde_json::Value, size: serde_json::Value| usage_of_update(&json!({"sessionUpdate":"usage_update","used":used,"size":size}));
    assert_eq!(up(json!(262144), json!(1048576)), Some(ContextRead::Known(262144, 1048576)));
    assert_eq!(up(json!(0), json!(1048576)), Some(ContextRead::Known(0, 1048576)));
    assert_eq!(up(json!(262144.0), json!(1048576.0)), Some(ContextRead::Known(262144, 1048576)), "整數值的浮點照收");
    assert_eq!(up(json!(1000.5), json!(4000.4)), Some(ContextRead::Known(1001, 4000)), "小數四捨五入，不整筆丟掉");
    for (used, size) in [
        (json!(10), json!(0)),
        (json!(10), json!(0.4)),
        (json!(-1), json!(100)),
        (json!(10), json!(-100)),
        (json!("10"), json!(100)),
        (json!(null), json!(100)),
        (json!(10), json!(null)),
        (json!(true), json!(100)),
        (json!(1e300), json!(100)),
        (json!(10), json!(1e300)),
    ] {
        assert_eq!(up(used.clone(), size.clone()), Some(ContextRead::Unknown), "{used} / {size}");
    }
    assert_eq!(usage_of_update(&json!({"sessionUpdate":"usage_update","size":100})), Some(ContextRead::Unknown));
    assert_eq!(usage_of_update(&json!({"sessionUpdate":"usage_update","used":10})), Some(ContextRead::Unknown));
    assert_eq!(usage_of_update(&json!({"sessionUpdate":"agent_message_chunk","used":10,"size":100})), None);
}

#[test]
fn 用量更新_9228_真的_mcode_送來的讀得到用了多少和上限() {
    let seen: serde_json::Value = serde_json::from_str(include_str!("../../../../tests/fixtures/mcode-acp/0.9.2.json")).unwrap();
    assert_eq!(usage_of_update(&seen["usage_update"]["params"]["update"]), Some(ContextRead::Known(1254, 512000)));
}

#[test]
fn 用量不合理_2760_每段對話變成不合理時記一次原文() {
    let mut t = std::collections::HashMap::new();
    assert!(!store_usage(&mut t, "s1".into(), ContextRead::Known(10, 100)));
    assert!(store_usage(&mut t, "s1".into(), ContextRead::Unknown), "由合理變不合理要記");
    assert!(!store_usage(&mut t, "s1".into(), ContextRead::Unknown), "一直不合理不重複記");
    assert!(store_usage(&mut t, "s2".into(), ContextRead::Unknown), "另一段對話第一次不合理也要記");
    assert!(!store_usage(&mut t, "s1".into(), ContextRead::Known(20, 100)));
    assert!(store_usage(&mut t, "s1".into(), ContextRead::Unknown));
    assert!(!store_usage(&mut t, String::new(), ContextRead::Unknown), "沒有對話編號的不收");
    assert!(!t.contains_key(""));
    assert_eq!(t.get("s1"), Some(&ContextRead::Unknown));
}

#[tokio::test]
async fn 用量不合理_2760_真的接收端每段對話只記一次_帶原文() {
    let dir = tempfile::tempdir().unwrap();
    let lines = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let sink = lines.clone();
    let c = fake_client(&dir, "-1,4000", Arc::new(move |l| sink.lock().unwrap().push(l)));
    c.initialize().await.unwrap();
    let bad = || lines.lock().unwrap().iter().filter(|l| l.contains("內容用量不合理")).cloned().collect::<Vec<_>>();
    let a = c.new_session(&dir.path().display().to_string()).await.unwrap();
    c.prompt(&a, "你好", 10_000).await.unwrap();
    c.prompt(&a, "再一句", 10_000).await.unwrap();
    assert_eq!(c.context_read(&a), ContextRead::Unknown);
    let got = bad();
    assert_eq!(got.len(), 1, "同一段對話一直不合理只記一次：{got:?}");
    assert!(got[0].contains("\"used\":-1") && got[0].contains("\"size\":4000"), "要帶原文：{}", got[0]);
    let b = c.new_session(&dir.path().display().to_string()).await.unwrap();
    c.prompt(&b, "換一段", 10_000).await.unwrap();
    assert_eq!(bad().len(), 2, "新的一段對話第一次不合理再記一次");
    assert_eq!(c.context_read(&b), ContextRead::Unknown);
    c.stop();
}

#[tokio::test]
async fn 換對話_2760_舊對話的用量與回覆文字都不留() {
    let dir = tempfile::tempdir().unwrap();
    let c = fake_client(&dir, "1000,4000", Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let a = c.new_session(&dir.path().display().to_string()).await.unwrap();
    c.prompt(&a, "你好", 10_000).await.unwrap();
    assert_eq!(c.context_read(&a), ContextRead::Known(1000, 4000));
    let b = c.new_session(&dir.path().display().to_string()).await.unwrap();
    assert_ne!(a, b);
    assert_eq!(c.context_read(&a), ContextRead::Unheard, "舊對話的用量要收掉");
    assert!(c.usage.lock().unwrap().is_empty());
    assert!(!c.chunks.lock().unwrap().contains_key(&a), "舊對話累積的回覆文字也要收掉");
    c.prompt(&b, "再一句", 10_000).await.unwrap();
    assert_eq!(c.context_read(&b), ContextRead::Known(1000, 4000));
    assert_eq!(c.usage.lock().unwrap().len(), 1);
    c.stop();
}

#[test]
fn 用量_7762_prompt_回應的_total_tokens_配上開對話的上限() {
    let prompt = |used: serde_json::Value| json!({ "_meta": { "totalTokens": used } });
    assert_eq!(usage_of_prompt(&prompt(json!(1600)), Some(Some(200_000))), Some(ContextRead::Known(1600, 200_000)));
    assert_eq!(usage_of_prompt(&prompt(json!(1600)), None), Some(ContextRead::UsedOnly(1600)), "沒給上限只顯示已用");
    assert_eq!(usage_of_prompt(&prompt(json!(1600)), Some(None)), Some(ContextRead::Unknown), "上限不合理不顯示");
    assert_eq!(usage_of_prompt(&prompt(json!(-1)), Some(Some(200_000))), Some(ContextRead::Unknown));
    assert_eq!(usage_of_prompt(&json!({ "stopReason": "end_turn" }), Some(Some(200_000))), None, "沒帶 totalTokens 不動原本的讀數");
    let opened = |limit: serde_json::Value| json!({ "models": { "currentModelId": "a", "availableModels": [{ "modelId": "a", "_meta": { "totalContextTokens": limit } }, { "modelId": "b" }] } });
    assert_eq!(meta_limit(&opened(json!(200_000))), Some(Some(200_000)), "上限在型號清單目前那一筆");
    assert_eq!(meta_limit(&opened(json!(0))), Some(None));
    assert_eq!(meta_limit(&opened(json!(-5))), Some(None));
    assert_eq!(meta_limit(&json!({ "_meta": { "totalContextTokens": 200_000 } })), None, "回應最外層的上限不算");
    assert_eq!(meta_limit(&json!({ "sessionId": "s1" })), None);
}

#[tokio::test]
async fn 用量_7762_不送_usage_update_的代理回完一輪看得到用量_換型號換上限() {
    let dir = tempfile::tempdir().unwrap();
    let c = fake_client_env(&dir, "", &[("FAKE_ACP_META_USAGE", "1600"), ("FAKE_ACP_MODELS", "a,b,c"), ("FAKE_ACP_MODEL_LIMITS", "a=200000,b=100000")], Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let a = c.new_session(&dir.path().display().to_string()).await.unwrap();
    assert_eq!(c.context_read(&a), ContextRead::Unheard, "還沒回話前沒有數字");
    c.prompt(&a, "你好", 10_000).await.unwrap();
    assert_eq!(c.context_read(&a), ContextRead::Known(1600, 200_000));
    c.set_model(&a, "b").await.unwrap();
    assert_eq!(c.context_read(&a), ContextRead::Known(1600, 100_000), "換型號後上限跟著換");
    c.prompt(&a, "再一句", 10_000).await.unwrap();
    assert_eq!(c.context_read(&a), ContextRead::Known(1600, 100_000));
    c.set_model(&a, "c").await.unwrap();
    assert_eq!(c.context_read(&a), ContextRead::UsedOnly(1600), "清單裡沒有上限的型號要清掉舊上限");
    c.prompt(&a, "第三句", 10_000).await.unwrap();
    assert_eq!(c.context_read(&a), ContextRead::UsedOnly(1600));
    c.stop();
}

#[tokio::test]
async fn 用量_7762_接回舊對話記得上限_換新對話清掉舊上限() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().display().to_string();
    let env = [("FAKE_ACP_META_USAGE", "1600"), ("FAKE_ACP_MODELS", "a,b"), ("FAKE_ACP_MODEL_LIMITS", "a=200000,b=100000"), ("FAKE_ACP_STATE", state.as_str())];
    let c = fake_client_env(&dir, "", &env, Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let a = c.new_session(&state).await.unwrap();
    c.prompt(&a, "你好", 10_000).await.unwrap();
    assert_eq!(c.context_read(&a), ContextRead::Known(1600, 200_000));
    let b = c.new_session(&state).await.unwrap();
    assert!(!c.meta.lock().unwrap().contains_key(&a), "換新對話要清掉舊對話記的上限");
    c.stop();
    let c2 = fake_client_env(&dir, "", &env, Arc::new(|_| {}));
    c2.initialize().await.unwrap();
    c2.load_session(&a, &state).await.unwrap();
    c2.prompt(&a, "接著說", 10_000).await.unwrap();
    assert_eq!(c2.context_read(&a), ContextRead::Known(1600, 200_000), "另開用戶端接回舊對話也要記上限");
    c2.stop();
    let _ = b;
}

#[tokio::test]
async fn 用量_7762_兩邊都有時以_usage_update_為準() {
    let dir = tempfile::tempdir().unwrap();
    let c = fake_client_env(&dir, "1000,4000", &[("FAKE_ACP_META_USAGE", "1600"), ("FAKE_ACP_MODELS", "a"), ("FAKE_ACP_MODEL_LIMITS", "a=200000")], Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let a = c.new_session(&dir.path().display().to_string()).await.unwrap();
    c.prompt(&a, "你好", 10_000).await.unwrap();
    assert_eq!(c.context_read(&a), ContextRead::Known(1000, 4000));
    c.stop();
}

#[tokio::test]
async fn _6998_換思考強度不動用量的上限_換型號後照它送來的更新() {
    let dir = tempfile::tempdir().unwrap();
    let env = [("FAKE_ACP_META_USAGE", "1600"), ("FAKE_ACP_MODELS", "a,b,c"), ("FAKE_ACP_MODEL_LIMITS", "a=200000,b=100000"), ("FAKE_ACP_EFFORTS", "a=low/high,b=low")];
    let c = fake_client_env(&dir, "", &env, Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let a = c.new_session(&dir.path().display().to_string()).await.unwrap();
    c.prompt(&a, "你好", 10_000).await.unwrap();
    c.set_effort(&a, "low").await.unwrap();
    assert_eq!(c.effort(&a).unwrap().now, "low");
    assert_eq!(c.context_read(&a), ContextRead::Known(1600, 200_000), "換思考強度沒換型號，上限要留著");
    c.set_effort(&a, "high").await.unwrap();
    c.set_model(&a, "b").await.unwrap();
    let e = c.effort(&a).unwrap();
    assert_eq!((e.now.as_str(), e.levels), ("low", vec!["low".to_string()]), "它說自己改用哪一檔，就照它說的");
    c.set_model(&a, "c").await.unwrap();
    assert_eq!(c.effort(&a), None);
    assert_eq!(c.set_effort(&a, "low").await.unwrap_err().message, no_effort(), "這個型號沒有檔位，就不送出去");
    let b = c.new_session(&dir.path().display().to_string()).await.unwrap();
    assert!(!c.effort.lock().unwrap().contains_key(&a), "換新對話要清掉舊對話那一份");
    let _ = b;
    c.stop();
}

#[tokio::test]
async fn _6998_換型號後它什麼都沒說_檔位照開場那份清單換() {
    let dir = tempfile::tempdir().unwrap();
    let env = [("FAKE_ACP_MODELS", "a,b,c"), ("FAKE_ACP_EFFORTS", "a=low/xhigh/high,b=low/medium"), ("FAKE_ACP_EFFORT_QUIET", "1")];
    let c = fake_client_env(&dir, "", &env, Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let a = c.new_session(&dir.path().display().to_string()).await.unwrap();
    c.set_effort(&a, "low").await.unwrap();
    let seen = |now: &str, levels: &[&str]| Some((now.to_string(), levels.iter().map(|l| l.to_string()).collect::<Vec<_>>()));
    let now = || c.effort(&a).map(|e| (e.now, e.levels));
    c.set_model(&a, "b").await.unwrap();
    assert_eq!(now(), seen("low", &["low", "medium"]), "選好的那一檔會跟著帶過去");
    c.set_effort(&a, "medium").await.unwrap();
    c.set_model(&a, "a").await.unwrap();
    assert_eq!(now(), seen("", &["low", "high", "xhigh"]), "帶不過去時不猜是哪一檔");
    c.set_model(&a, "c").await.unwrap();
    assert_eq!(now(), None);
    c.set_model(&a, "b").await.unwrap();
    c.set_effort(&a, "low").await.unwrap();
    assert_eq!(now(), seen("low", &["low", "medium"]), "從沒有檔位的型號換過來也調得動");
    c.stop();
}

#[test]
fn _6998_它說現在沒有思考強度這一項_就不留舊的那一檔_沒提到就照舊() {
    let table: Mutex<SessionIdTable<Effort>> = Mutex::default();
    let told = json!({ "configOptions": [{ "id": "reasoning_effort", "category": "thought_level", "currentValue": "low", "options": [{ "value": "low" }, { "value": "high" }] }] });
    let now = || table.lock().unwrap().get("s").map(|e| e.now.clone());
    keep_effort(&table, "s", &told);
    keep_effort(&table, "s", &json!({}));
    assert_eq!(now().as_deref(), Some("low"));
    keep_effort(&table, "s", &json!({ "configOptions": [{ "id": "model", "category": "model", "options": [] }] }));
    assert_eq!(now(), None);
}
