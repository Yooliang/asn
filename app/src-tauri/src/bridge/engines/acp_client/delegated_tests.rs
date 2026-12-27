use crate::bridge::engines::acp_client::{AcpClient, AcpOpts, Spent};
use crate::bridge::engines::BoxFut;
use std::sync::Arc;
use std::time::Duration;

#[tokio::test]
async fn _1917_mcode_開的子代理_做的時候看得到名字_做完就沒有_那一輪用掉的照記() {
    let dir = tempfile::tempdir().unwrap();
    let fake = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-mcode.mjs").display().to_string();
    let c = AcpClient::spawn(AcpOpts {
        command: "node".into(),
        args: vec![fake],
        cwd: dir.path().to_path_buf(),
        env: crate::bridge::engines::acp_sensitive::env_without_homes(),
        log: Arc::new(|_| {}),
        on_permission: Arc::new(|_| -> BoxFut<'static, bool> { Box::pin(async { false }) }),
        on_activity: Arc::new(|| {}),
        on_exit: Arc::new(|_| {}),
        on_end: None,
        on_plan: Arc::new(|_| -> BoxFut<'static, bool> { Box::pin(async { false }) }),
        on_aside: Arc::new(|_| {}),
    })
    .unwrap();
    c.initialize().await.unwrap();
    let sid = c.new_session(&dir.path().display().to_string()).await.unwrap();
    let mut seen: Vec<Vec<String>> = vec![];
    let turn = c.prompt(&sid, "開子代理", 10_000);
    tokio::pin!(turn);
    loop {
        tokio::select! {
            r = &mut turn => { r.unwrap(); break }
            _ = tokio::time::sleep(Duration::from_millis(5)) => {
                let now: Vec<String> = c.background().into_iter().map(|l| l.name).collect();
                if seen.last() != Some(&now) { seen.push(now); }
            }
        }
    }
    assert_eq!(seen, [vec![], vec!["查設定檔"], vec!["查設定檔", "改 README"], vec!["改 README"], vec![]]);
    assert_eq!(c.take_spent(), Some(Spent { input: 50, output: 25, cache_write: 0, cache_read: 0 }));
    c.stop();
}
