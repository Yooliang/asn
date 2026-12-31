use super::super::{CodexEngine, Engine, EngineCtx};
use super::*;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

fn codex_at(at: &Path, version: &str) {
    std::fs::create_dir_all(at.parent().unwrap()).unwrap();
    std::fs::write(at, format!("#!/bin/sh\necho x >> '{}.runs'\necho 'codex-cli {version}'\n", at.display())).unwrap();
    std::fs::set_permissions(at, std::fs::Permissions::from_mode(0o755)).unwrap();
}
fn runs(at: &Path) -> usize {
    std::fs::read_to_string(format!("{}.runs", at.display())).unwrap_or_default().lines().count()
}

struct World {
    dir: tempfile::TempDir,
    found: Arc<Mutex<Option<PathBuf>>>,
    logs: Arc<Mutex<Vec<String>>>,
    engine: CodexEngine,
}

fn world() -> World {
    let dir = tempfile::tempdir().unwrap();
    let at = dir.path().to_path_buf();
    let found: Arc<Mutex<Option<PathBuf>>> = Arc::default();
    let logs: Arc<Mutex<Vec<String>>> = Arc::default();
    let (l, f) = (logs.clone(), found.clone());
    let (events, _rx) = tokio::sync::mpsc::unbounded_channel();
    let ctx = EngineCtx { log: Arc::new(move |m| l.lock().unwrap().push(m)), work_dir: at.clone(), home: at.clone(), agents_file: at.join("agents.json"), env: Arc::new(vec![]), events, notify: Arc::new(|_| {}), pids: crate::bridge::engines::PidBook::new(&at), data_dir: None, handoff_dir: None };
    let find = Box::new(move || f.lock().unwrap().clone().map(|p| CodexBin { command: p.display().to_string(), pre: vec![] }));
    World { engine: CodexEngine::finding(ctx, find), dir, found, logs }
}

#[tokio::test]
async fn asn_開著時才裝好_codex_也登入了_下一次更新名單就接上_不用重開() {
    let w = world();
    w.engine.probe().await;
    w.engine.probe().await;
    assert!(!w.engine.usable() && w.logs.lock().unwrap().is_empty(), "沒裝也沒登入過：不查、不寫紀錄");
    std::fs::create_dir(w.dir.path().join(".codex")).unwrap();
    w.engine.probe().await;
    w.engine.probe().await;
    assert!(!w.engine.usable());
    assert_eq!(w.logs.lock().unwrap().len(), 1, "找不到只寫一次：{:?}", w.logs.lock().unwrap());
    assert!(w.engine.deliver("m1", "視窗", "信").is_err(), "還沒接上時信留著，不當成送到");
    let bin = w.dir.path().join("0.154.0").join("codex");
    codex_at(&bin, "0.154.0");
    *w.found.lock().unwrap() = Some(bin.clone());
    w.engine.probe().await;
    assert!(w.engine.usable());
    assert_eq!(w.engine.i.bin().command, bin.display().to_string(), "寄信與讀名單用的是剛裝好的那一份");
    w.engine.probe().await;
    assert_eq!(runs(&bin), 1, "同一份能用就不再問版本");
}

#[tokio::test]
async fn 更新到新版換了資料夾_改用新的那份_舊的被清掉也不受影響() {
    let w = world();
    std::fs::create_dir(w.dir.path().join(".codex")).unwrap();
    let (old, new) = (w.dir.path().join("0.154.0").join("codex"), w.dir.path().join("0.167.0").join("codex"));
    codex_at(&old, "0.154.0");
    *w.found.lock().unwrap() = Some(old.clone());
    w.engine.probe().await;
    assert!(w.engine.usable());
    codex_at(&new, "0.167.0");
    *w.found.lock().unwrap() = Some(new.clone());
    std::fs::remove_dir_all(old.parent().unwrap()).unwrap();
    w.engine.probe().await;
    assert!(w.engine.usable());
    assert_eq!(w.engine.i.bin().command, new.display().to_string());
    *w.found.lock().unwrap() = None;
    w.engine.probe().await;
    assert!(!w.engine.usable(), "移除了就停用");
}

#[tokio::test]
async fn 版本太舊的那一份不會每次更新名單都再問_換一份才馬上再問() {
    let w = world();
    std::fs::create_dir(w.dir.path().join(".codex")).unwrap();
    let (old, new) = (w.dir.path().join("a").join("codex"), w.dir.path().join("b").join("codex"));
    codex_at(&old, "0.10.0");
    *w.found.lock().unwrap() = Some(old.clone());
    for _ in 0..3 {
        w.engine.probe().await;
    }
    assert_eq!((w.engine.usable(), runs(&old)), (false, 1));
    w.engine.i.probe.lock().await.settled_at_ms -= RECHECK_OLD_MS;
    w.engine.probe().await;
    assert_eq!(runs(&old), 2, "同一個位置可能被就地更新，隔一段時間再問一次");
    codex_at(&new, "0.154.0");
    *w.found.lock().unwrap() = Some(new);
    w.engine.probe().await;
    assert!(w.engine.usable());
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn 剛裝好的那一份還有人開著寫_等它放開再問_不當成不能用() {
    use crate::nowin::NoWindow;
    let w = world();
    std::fs::create_dir(w.dir.path().join(".codex")).unwrap();
    let at = w.dir.path().join("a").join("codex");
    codex_at(&at, "0.154.0");
    *w.found.lock().unwrap() = Some(at.clone());
    let held = std::fs::OpenOptions::new().append(true).open(&at).unwrap();
    assert_eq!(std::process::Command::new(&at).no_window().spawn().unwrap_err().kind(), std::io::ErrorKind::ExecutableFileBusy);
    let release = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(200));
        drop(held);
    });
    w.engine.probe().await;
    release.join().unwrap();
    assert_eq!((w.engine.usable(), runs(&at)), (true, 1), "{:?}", w.logs.lock().unwrap());
}
