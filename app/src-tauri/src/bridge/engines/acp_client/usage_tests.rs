use super::{store_usage, usage_of_update, AcpClient, AcpOpts, ContextRead};
use crate::bridge::engines::BoxFut;
use serde_json::json;
use std::sync::Arc;

fn fake_client(dir: &tempfile::TempDir, usage: &str, log: crate::bridge::engines::rpc::Log) -> AcpClient {
    let fake = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-acp-worker.mjs").display().to_string();
    let mut env = crate::bridge::engines::acp_sensitive::env_without_homes();
    env.push(("FAKE_ACP_USAGE".into(), usage.into()));
    AcpClient::spawn(AcpOpts {
        command: "node".into(),
        args: vec![fake],
        cwd: dir.path().to_path_buf(),
        env,
        log,
        on_permission: Arc::new(|_| -> BoxFut<'static, bool> { Box::pin(async { false }) }),
        on_aside: Arc::new(|_| {}),
        on_update: Arc::new(|_| {}),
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
