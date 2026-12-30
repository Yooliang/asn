use crate::bridge::engines::acp_client::{AcpClient, AcpOpts, Spent};
use crate::bridge::engines::BoxFut;
use std::sync::Arc;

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
