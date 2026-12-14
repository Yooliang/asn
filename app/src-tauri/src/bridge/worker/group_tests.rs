//! #2374：收發室 worker 停止或重啟時，它開的子孫一起收（真程序、多層子孫）
use super::*;
use crate::bridge::orphans::test_tree::{running, Tree};

async fn start(t: &mut Tree, mode: &str) -> (ProcWorker, mpsc::UnboundedReceiver<WorkerLine>, u32) {
    // build_args 會在後面接 claude 的旗標，所以 pid 資料夾和模式要排在前面
    let spec = WorkerSpec {
        bin: "sh".into(),
        pre_args: vec![t.script().display().to_string(), t.dir().display().to_string(), mode.into()],
        mailbox_name: "T-收發室".into(),
        model: "haiku".into(),
        work_dir: t.dir().join("work"),
        nonce: "abcdef0123456789".into(),
        extra_env: vec![],
        respond: None,
    };
    let (w, mut rx) = ProcWorker::spawn(spec, |_| {});
    let Some(WorkerLine::Started(pid)) = rx.recv().await else { panic!("worker 沒起來") };
    t.ready().await;
    (w, rx, pid)
}

#[tokio::test]
async fn _2374_stop_收掉_worker_的子孫() {
    let mut t = Tree::new();
    let (w, _rx, pid) = start(&mut t, "sleep").await;
    t.assert_all_alive();
    w.stop();
    t.assert_stopped().await;
    assert!(!running(pid));
}

/// 核心要求重啟（`kill`）也一樣：舊 worker 的子孫不能留給新的
#[tokio::test]
async fn _2374_重啟_worker_時_舊的子孫也收掉() {
    let mut t = Tree::new();
    let (w, _rx, _) = start(&mut t, "sleep").await;
    w.kill();
    t.assert_stopped().await;
    w.stop();
}

/// worker 自己結束（不是叫停或重啟）：照舊不動它留下的程序
#[tokio::test]
async fn _2374_worker_自己結束_不收子孫() {
    let mut t = Tree::new();
    let (w, mut rx, _) = start(&mut t, "eof").await;
    // 直接關掉輸入通道讓它走「自己結束」的路，不經 stop()／kill()
    w.sh.stdin_tx.lock().unwrap().take();
    let end = std::time::Duration::from_secs(15);
    while !matches!(tokio::time::timeout(end, rx.recv()).await.expect("worker 沒結束"), Some(WorkerLine::Exited(_)) | None) {}
    t.assert_all_alive();
    w.stop();
}
