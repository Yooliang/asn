//! #2376：引擎停止時把整個 process group 收掉（真程序、多層子孫）
use super::*;
use crate::bridge::orphans::test_tree::{running, Tree};

fn spawn(t: &Tree, mode: &str) -> Rpc {
    let mut o = super::tests::opts("", Arc::new(|_| {}), Arc::new(|_| {}));
    o.command = "sh".into();
    o.args = vec![t.script().display().to_string(), t.dir().display().to_string(), mode.into()];
    Rpc::spawn(o).unwrap()
}

#[tokio::test]
async fn _2376_kill_now_收掉整個群組_另開_session_的不碰() {
    let mut t = Tree::new();
    let rpc = spawn(&t, "sleep");
    t.ready().await;
    rpc.kill_now();
    t.assert_stopped().await;
    assert!(!running(rpc.pid()));
}

#[tokio::test]
async fn _2376_stop_逾時強制結束時_收掉整個群組() {
    let mut t = Tree::new();
    let rpc = spawn(&t, "sleep");
    t.ready().await;
    rpc.stop();
    t.assert_stopped().await;
    assert!(!running(rpc.pid()));
}

/// 正常停止的主要走法：關 stdin 後引擎自己離開，它留下的子孫也要收
#[tokio::test]
async fn _2376_stop_引擎自己離開時_留下的子孫也收掉() {
    let mut t = Tree::new();
    let rpc = spawn(&t, "eof");
    t.ready().await;
    rpc.stop();
    t.assert_stopped().await;
}

/// 引擎自己離開（不是我們叫停的）：照舊不動它留下的程序
#[tokio::test]
async fn _2376_引擎自己結束_不是叫停的_不收子孫() {
    let mut t = Tree::new();
    let rpc = spawn(&t, "eof");
    t.ready().await;
    // 直接關掉輸入讓它自己離開，不經 stop()
    rpc.0.tx.lock().unwrap().take();
    let end = std::time::Instant::now() + std::time::Duration::from_secs(15);
    while rpc.alive() && std::time::Instant::now() < end {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(!rpc.alive(), "自己結束要照常察覺");
    t.assert_all_alive();
}

/// 橋要離開前會等群組收完：等到了，子孫就一定已經不在（不理 SIGTERM 的也是）
#[tokio::test]
async fn _2376_wait_stopping_回來時_群組已經收完() {
    let mut t = Tree::new();
    let rpc = spawn(&t, "sleep");
    t.ready().await;
    rpc.stop();
    assert!(crate::bridge::orphans::wait_stopping(std::time::Duration::from_secs(30)).await);
    t.assert_stopped_now();
    // 無視窗橋停下之後真的有等
    let src = include_str!("../../../headless.rs");
    let after = &src[src.find("running.stop();").unwrap()..];
    assert!(after[..after.find("\n        0\n").unwrap()].contains("orphans::wait_stopping("));
}
