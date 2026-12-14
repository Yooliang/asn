//! #2376：Codex 引擎的停止要當下就登記要收的群組，wait_stopping 才等得到
use super::*;
use crate::bridge::orphans::test_tree::Tree;
use std::os::unix::fs::PermissionsExt;

/// app-server 起來後一直不回 initialize（`reader` 的鎖握著），這時停引擎
#[tokio::test]
async fn _2376_codex_停止後_wait_stopping_回來時群組已經收完() {
    let mut t = Tree::new();
    let bin = t.dir().join("codex");
    std::fs::write(&bin, format!("#!/bin/sh\nexec sh '{}' '{}' sleep\n", t.script().display(), t.dir().display())).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    let (events, _rx) = tokio::sync::mpsc::unbounded_channel();
    let at = t.dir().to_path_buf();
    let env = Arc::new(vec![("ASN_CODEX_BIN".to_string(), bin.display().to_string())]);
    let ctx = EngineCtx { log: Arc::new(|_| {}), work_dir: at.clone(), home: at.clone(), agents_file: at.join("a.json"), env, events, notify: Arc::new(|_| {}), pids: super::super::PidBook::new(&at), data_dir: None, handoff_dir: None };
    let e = CodexEngine::new(ctx);
    let i = e.i.clone();
    let asking = tokio::spawn(async move { i.request("account/read", json!({})).await });
    t.ready().await;
    e.stop();
    assert!(crate::bridge::orphans::wait_stopping(std::time::Duration::from_secs(30)).await);
    t.assert_stopped_now();
    asking.abort();
}
