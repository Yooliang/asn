use crate::bridge::engines::acp_client::{AcpClient, AcpOpts};
use crate::bridge::engines::BoxFut;
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn client(dir: &tempfile::TempDir, said: &Arc<Mutex<Vec<String>>>) -> AcpClient {
    let said = said.clone();
    let fake = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-acp-children.mjs").display().to_string();
    AcpClient::spawn(AcpOpts {
        command: "node".into(),
        args: vec![fake],
        cwd: dir.path().to_path_buf(),
        env: crate::bridge::engines::acp_sensitive::env_without_homes(),
        log: Arc::new(move |l| said.lock().unwrap().push(l)),
        on_permission: Arc::new(|_| -> BoxFut<'static, bool> { Box::pin(async { false }) }),
        on_activity: Arc::new(|| {}),
        on_exit: Arc::new(|_| {}),
        on_end: None,
        on_plan: Arc::new(|_| -> BoxFut<'static, bool> { Box::pin(async { false }) }),
        on_aside: Arc::new(|_| {}),
    })
    .unwrap()
}

async fn stopped(words: &str, ready: impl Fn(&AcpClient) -> bool) -> (Arc<AcpClient>, Arc<Mutex<Vec<String>>>, tempfile::TempDir) {
    let (dir, said) = (tempfile::tempdir().unwrap(), Arc::default());
    let c = Arc::new(client(&dir, &said));
    let asked = c.clone();
    c.initialize().await.unwrap();
    let sid = c.new_session(&dir.path().display().to_string()).await.unwrap();
    let turn = asked.prompt(&sid, words, 60_000);
    tokio::pin!(turn);
    while !ready(&c) {
        tokio::select! {
            _ = &mut turn => panic!("還沒叫停就結束了"),
            _ = tokio::time::sleep(Duration::from_millis(10)) => {}
        }
    }
    c.cancel(&sid);
    assert_eq!(turn.await.unwrap().1.as_deref(), Some("cancelled"));
    (c.clone(), said, dir)
}

async fn soon(what: &str, f: impl Fn() -> bool) {
    for _ in 0..3000 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("等不到：{what}");
}

#[tokio::test]
async fn _9229_叫停時子代理也一起停_名單上不再留著() {
    let (c, said, _dir) = stopped("做很久 不出聲", |c| !c.background().is_empty()).await;
    soon("只停主對話的話，子代理會繼續做、繼續用額度", || c.background().is_empty()).await;
    assert!(said.lock().unwrap().is_empty(), "{:?}", said.lock().unwrap());
    c.stop();
}

#[tokio::test]
async fn _9229_剛開好還沒查到就叫停_照樣去停子代理_停不掉的記下來() {
    let (c, said, _dir) = stopped("做很久 停不掉 還沒查到", |c| c.children.met()).await;
    soon("記下還有沒停掉的", || said.lock().unwrap().iter().any(|l| l == "1 subagents are still running after stop")).await;
    c.stop();
}
