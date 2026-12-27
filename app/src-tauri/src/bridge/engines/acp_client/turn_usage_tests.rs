use super::spent_of;
use crate::bridge::engines::acp_client::{AcpClient, AcpOpts, ContextRead, Spent};
use crate::bridge::engines::BoxFut;
use std::sync::Arc;

const TWO_MODELS: [(&str, &str); 2] = [("FAKE_ACP_MODELS", "grok-a,grok-b,grok-c"), ("FAKE_ACP_LIMITS", "200000,1000,0")];

fn client(dir: &tempfile::TempDir, set: &[(&str, &str)]) -> AcpClient {
    let fake = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-acp-worker.mjs").display().to_string();
    let mut env = crate::bridge::engines::acp_sensitive::env_without_homes();
    env.extend(set.iter().map(|(k, v)| (k.to_string(), v.to_string())));
    AcpClient::spawn(AcpOpts {
        command: "node".into(),
        args: vec![fake],
        cwd: dir.path().to_path_buf(),
        env,
        log: Arc::new(|_| {}),
        on_permission: Arc::new(|_| -> BoxFut<'static, bool> { Box::pin(async { false }) }),
        on_aside: Arc::new(|_| {}),
        on_plan: Arc::new(|_| -> BoxFut<'static, bool> { Box::pin(async { false }) }),
        on_activity: Arc::new(|| {}),
        on_exit: Arc::new(|_| {}),
        on_end: None,
    })
    .unwrap()
}

async fn after_a_turn(set: &[(&str, &str)]) -> ContextRead {
    let dir = tempfile::tempdir().unwrap();
    let c = client(&dir, set);
    c.initialize().await.unwrap();
    let sid = c.new_session(&dir.path().display().to_string()).await.unwrap();
    assert_eq!(c.context_read(&sid), ContextRead::Unheard);
    c.prompt(&sid, "你好", 10_000).await.unwrap();
    let read = c.context_read(&sid);
    c.stop();
    read
}

#[tokio::test]
async fn _7762_一輪結束時回的用量_用目前型號的上限_換型號下一輪跟著換() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().display().to_string();
    let c = client(&dir, &[TWO_MODELS[0], TWO_MODELS[1], ("FAKE_ACP_TURN_TOKENS", "600"), ("FAKE_ACP_LOAD", "1"), ("FAKE_ACP_STATE", &cwd)]);
    c.initialize().await.unwrap();
    let sid = c.new_session(&cwd).await.unwrap();
    c.prompt(&sid, "你好", 10_000).await.unwrap();
    assert_eq!(c.context_read(&sid), ContextRead::Known(600, 200_000));
    c.set_model(&sid, "grok-b").await.unwrap();
    c.prompt(&sid, "再一句", 10_000).await.unwrap();
    assert_eq!(c.context_read(&sid), ContextRead::Known(600, 1000));
    c.load_session(&sid, &cwd).await.unwrap();
    c.prompt(&sid, "接回以後", 10_000).await.unwrap();
    assert_eq!(c.context_read(&sid), ContextRead::Known(600, 1000), "接回時的型號看回應裡寫的");
    let next = c.new_session(&cwd).await.unwrap();
    assert_eq!((c.context_read(&sid), c.context_read(&next)), (ContextRead::Unheard, ContextRead::Unheard), "換了對話，舊的不留");
    c.stop();
}

#[tokio::test]
async fn _7762_沒有上限只顯示已用_數字不合理就不顯示() {
    assert_eq!(after_a_turn(&[("FAKE_ACP_TURN_TOKENS", "600")]).await, ContextRead::UsedOnly(600), "沒給型號上限");
    assert_eq!(after_a_turn(&[TWO_MODELS[0], ("FAKE_ACP_LIMITS", "0"), ("FAKE_ACP_TURN_TOKENS", "600")]).await, ContextRead::UsedOnly(600));
    assert_eq!(after_a_turn(&[TWO_MODELS[0], TWO_MODELS[1], ("FAKE_ACP_TURN_TOKENS", "-1")]).await, ContextRead::Unknown);
    assert_eq!(after_a_turn(&TWO_MODELS).await, ContextRead::Unheard, "回應沒帶數字的代理照舊");
}

#[tokio::test]
async fn _7762_兩邊都有時_以_usage_update_為準() {
    let both = [TWO_MODELS[0], TWO_MODELS[1], ("FAKE_ACP_TURN_TOKENS", "600"), ("FAKE_ACP_USAGE", "1000,4000")];
    assert_eq!(after_a_turn(&both).await, ContextRead::Known(1000, 4000));
}

async fn spent_in_a_turn(usage: &str) -> Option<Spent> {
    let dir = tempfile::tempdir().unwrap();
    let c = client(&dir, &[("FAKE_ACP_TURN_USAGE", usage)]);
    c.initialize().await.unwrap();
    let sid = c.new_session(&dir.path().display().to_string()).await.unwrap();
    assert_eq!(c.take_spent(), None);
    c.prompt(&sid, "你好", 10_000).await.unwrap();
    let spent = c.take_spent();
    assert_eq!(c.take_spent(), None, "拿過就沒有，不會加兩次");
    c.stop();
    spent
}

#[tokio::test]
async fn _7808_一輪用掉的_輸入含快取要扣掉_四個數互不重疊() {
    let real = r#"{"inputTokens":1000,"outputTokens":50,"totalTokens":1050,"cachedReadTokens":300,"cacheCreationTokens":200,"reasoningTokens":7,"modelCalls":1,"modelUsage":{"m":{"inputTokens":1000}}}"#;
    assert_eq!(spent_in_a_turn(real).await, Some(Spent { input: 500, output: 50, cache_write: 200, cache_read: 300 }));
    assert_eq!(spent_in_a_turn(r#"{"inputTokens":9,"outputTokens":1}"#).await, Some(Spent { input: 9, output: 1, cache_write: 0, cache_read: 0 }), "沒有快取的代理");
}

#[tokio::test]
async fn _7808_數字缺了或不合理_整輪不記_不用猜的() {
    for bad in [
        r#"{"outputTokens":1}"#,
        r#"{"inputTokens":9}"#,
        r#"{"inputTokens":-1,"outputTokens":1}"#,
        r#"{"inputTokens":"9","outputTokens":1}"#,
        r#"{"inputTokens":9,"outputTokens":1,"cachedReadTokens":10}"#,
        r#"{"inputTokens":9,"outputTokens":1,"cachedReadTokens":5,"cacheCreationTokens":5}"#,
        r#"{"inputTokens":9,"outputTokens":1,"cachedReadTokens":null}"#,
        r#"{"inputTokens":0,"outputTokens":0}"#,
    ] {
        assert_eq!(spent_in_a_turn(bad).await, None, "{bad}");
    }
}

#[tokio::test]
async fn _1917_程式說壓縮好了才算一次_失敗不算_用量要看壓縮後那一輪的() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().display().to_string();
    let c = client(&dir, &[]);
    c.initialize().await.unwrap();
    let sid = c.new_session(&cwd).await.unwrap();
    c.prompt(&sid, "@@NOCOMPACT", 10_000).await.unwrap();
    assert_eq!(c.compacted(&sid), None, "壓縮沒成功不算");
    c.prompt(&sid, "@@COMPACT", 10_000).await.unwrap();
    c.prompt(&sid, "@@COMPACT", 10_000).await.unwrap();
    let seen = c.compacted(&sid).unwrap();
    assert_eq!(seen.times, 2);
    assert!(seen.last_ms > 0 && seen.read_ms >= seen.last_ms, "{seen:?}");
    c.new_session(&cwd).await.unwrap();
    assert_eq!(c.compacted(&sid), None, "換了對話就從零算");
    c.stop();
}

#[test]
fn _1917_標準欄位回報的一輪用量_快取另外算或算在輸入裡都不重複_對不起來不記() {
    let v: serde_json::Value = serde_json::from_str(include_str!("../../../../tests/fixtures/mcode-acp/delegation-0.9.2.json")).unwrap();
    assert_eq!(spent_of(&v["prompt"]), Some(Spent { input: 50, output: 25, cache_write: 0, cache_read: 0 }));
    let of = |total: u64| spent_of(&serde_json::json!({ "usage": { "inputTokens": 100, "outputTokens": 10, "cachedReadTokens": 60, "cachedWriteTokens": 30, "totalTokens": total } }));
    assert_eq!(of(200), Some(Spent { input: 100, output: 10, cache_write: 30, cache_read: 60 }), "加起來才是總數，快取是另外的");
    assert_eq!(of(110), Some(Spent { input: 10, output: 10, cache_write: 30, cache_read: 60 }), "總數已經等於輸入加輸出，快取含在輸入裡");
    assert_eq!((of(150), of(5)), (None, None));
}
