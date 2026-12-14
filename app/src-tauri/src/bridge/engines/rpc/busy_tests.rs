use super::*;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::time::{Duration, Instant};

#[tokio::test]
async fn 剛裝好的引擎執行檔寫入端還開著_忙碌時等一下再試_不當成失敗() {
    let d = tempfile::tempdir().unwrap();
    let exe = d.path().join("engine");
    let mut writer = std::fs::File::create(&exe).unwrap();
    writer.write_all(b"#!/bin/sh\necho '{\"ok\":1}'\n").unwrap();
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
    let closer = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        drop(writer);
    });
    let got: Arc<Mutex<Vec<Value>>> = Arc::default();
    let g2 = got.clone();
    let mut o = super::tests::opts("", Arc::new(move |v| g2.lock().unwrap().push(v)), Arc::new(|_| {}));
    o.command = exe.to_string_lossy().into_owned();
    o.args = vec![];
    let r = Rpc::spawn(o);
    closer.join().unwrap();
    let rpc = r.expect("忙碌是暫時的，要等到能跑");
    let start = Instant::now();
    while got.lock().unwrap().is_empty() && start.elapsed() < Duration::from_secs(10) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(got.lock().unwrap().first(), Some(&json!({ "ok": 1 })));
    rpc.stop();
}
