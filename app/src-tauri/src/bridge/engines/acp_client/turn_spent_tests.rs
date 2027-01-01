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

#[tokio::test]
async fn _7808_回應與結束通知都帶同一輪_只加一次_出錯的那一輪靠通知也算得到() {
    let dir = tempfile::tempdir().unwrap();
    let c = client(&dir, &[("FAKE_ACP_TURN_USAGE", r#"{"inputTokens":9,"outputTokens":1}"#), ("FAKE_ACP_TURN_TOLD", "1")]);
    c.initialize().await.unwrap();
    let sid = c.new_session(&dir.path().display().to_string()).await.unwrap();
    let one = Spent { input: 9, output: 1, ..Default::default() };
    c.prompt(&sid, "你好", 10_000).await.unwrap();
    assert_eq!(c.take_spent(), Some(one));
    c.prompt(&sid, "@@ERR 壞了", 10_000).await.unwrap_err();
    assert_eq!(c.take_spent(), Some(one), "出錯的也用掉了");
    c.prompt(&sid, "一", 10_000).await.unwrap();
    c.prompt(&sid, "二", 10_000).await.unwrap();
    assert_eq!(c.take_spent(), Some(one.plus(one)), "還沒拿走的兩輪加在一起");
    c.stop();
}

#[test]
fn _7808_同一輪先到先算_沒有編號的看這一輪有沒有通知過_別種通知不算() {
    let usage = serde_json::json!({ "inputTokens": 9, "outputTokens": 1 });
    let one = Some(Spent { input: 9, output: 1, ..Default::default() });
    let done = |id: &str| serde_json::json!({ "update": { "sessionUpdate": "turn_completed", "prompt_id": id, "usage": usage } });
    let answer = |id: Option<&str>| serde_json::json!({ "_meta": { "promptId": id, "usage": usage } });
    let mut t = super::Tally::default();
    t.answered(&answer(Some("p1")));
    t.noted(&done("p1"));
    assert_eq!((t.take(), t.take()), (one, None), "回應先到，通知後到");
    t.begin();
    t.noted(&done("p2"));
    t.answered(&answer(None));
    assert_eq!(t.take(), one, "回應沒有編號，但這一輪已經通知過");
    t.begin();
    t.answered(&answer(None));
    assert_eq!(t.take(), one, "沒有通知的代理照回應算");
    t.noted(&serde_json::json!({ "update": { "sessionUpdate": "task_completed", "prompt_id": "p3", "usage": usage } }));
    t.noted(&serde_json::json!({ "update": { "sessionUpdate": "turn_completed", "prompt_id": "p3" } }));
    assert_eq!(t.take(), None);
    t.answered(&answer(Some("p3")));
    assert_eq!(t.take(), one, "通知沒帶用量，等回應帶");
}

fn answered(response: serde_json::Value) -> Option<Spent> {
    let mut t = super::Tally::default();
    t.answered(&response);
    t.take()
}

#[test]
fn _9228_標準欄位回報的一輪用量_真的_mcode_回答算得到() {
    let real: serde_json::Value = serde_json::from_str(include_str!("../../../../tests/fixtures/mcode-acp/prompt-0.9.2.json")).unwrap();
    assert_eq!(answered(real["prompt"].clone()), Some(Spent { input: 50, output: 25, ..Default::default() }));
}

#[test]
fn _9228_快取另外算或含在輸入裡都不重複_對不起來不記() {
    let of = |total: u64| answered(serde_json::json!({ "usage": { "inputTokens": 100, "outputTokens": 10, "cachedReadTokens": 60, "cachedWriteTokens": 30, "totalTokens": total } }));
    assert_eq!(of(200), Some(Spent { input: 100, output: 10, cache_write: 30, cache_read: 60 }), "加起來才是總數，快取是另外的");
    assert_eq!(of(110), Some(Spent { input: 10, output: 10, cache_write: 30, cache_read: 60 }), "總數已經等於輸入加輸出，快取含在輸入裡");
    assert_eq!((of(150), of(5)), (None, None));
    assert_eq!(answered(serde_json::json!({ "usage": { "inputTokens": 9, "outputTokens": 1, "totalTokens": 10, "cachedReadTokens": null } })), Some(Spent { input: 9, output: 1, ..Default::default() }), "標準允許快取寫空的");
    assert_eq!(answered(serde_json::json!({ "usage": { "inputTokens": 9, "outputTokens": 1 } })), None, "沒有總數就分不出快取算在哪裡");
}

#[test]
fn _9228_兩種欄位都有_照原本那一種_只算一次() {
    let both = serde_json::json!({ "usage": { "inputTokens": 9, "outputTokens": 1, "totalTokens": 10 }, "_meta": { "usage": { "inputTokens": 9, "outputTokens": 1, "cachedReadTokens": 4 } } });
    assert_eq!(answered(both), Some(Spent { input: 5, output: 1, cache_write: 0, cache_read: 4 }));
    let broken = serde_json::json!({ "usage": { "inputTokens": 9, "outputTokens": 1, "totalTokens": 10 }, "_meta": { "usage": { "inputTokens": "9" } } });
    assert_eq!(answered(broken), None, "原本那一種讀不懂，不拿另一種來猜");
}
