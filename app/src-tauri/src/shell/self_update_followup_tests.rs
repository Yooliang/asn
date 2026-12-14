//! 無視窗版自己更新的後續（#3175）：重複請求要回話、失敗當場清下載資料夾、換回上一版失敗不留半套。
use super::tests::*;
use super::*;
use crate::relay::tests::fake_server;

// ---- #3175 後續 ----------------------------------------------------------------------------------

#[tokio::test]
async fn 手機又按一次更新_正在更新時回一句話不是靜默丟掉() {
    let d = tempfile::tempdir().unwrap();
    let (url, seen) = crate::relay::tests::fake_server_with(200, r#"{"ok":true,"update_requested":true}"#);
    let r = relay(url);
    let agent = Agent::new(r.clone(), Install::at(d.path().join("asn-bridge"), "1.0.0"), d.path().to_path_buf(), Arc::new(|| false));
    agent.running.store(true, Ordering::SeqCst); // 第一次按的更新還在做
    r.report_presence("1.0.0", Duration::from_secs(5)).await;
    agent.clone().on_report().await;
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 2, "{s:?}");
    assert!(s[1].contains("asn_update_result") && s[1].contains(r#""ok":false"#) && s[1].contains("已經有一個更新在進行"), "{}", s[1]);
    assert!(read_log(d.path()).contains("requested again"), "原因寫進 log");
}

#[cfg(unix)]
fn leftover(d: &Path) -> PathBuf {
    let work = d.join(DOWNLOAD_DIR);
    std::fs::create_dir_all(&work).unwrap();
    std::fs::write(work.join("asn-bridge_0.0.1_linux_x86_64"), "舊的殘檔").unwrap();
    work
}

#[cfg(unix)]
#[test]
fn 準備階段失敗_下載資料夾當場清掉() {
    let d = installed();
    let good = [("asn-bridge", BRIDGE), ("asn-cli", CLI)];
    let source = source();
    // 試跑沒過：兩個檔都已寫進下載資料夾
    let files = site("9.9.9", &good);
    let exec = Trial("asn-bridge 9.9.9", 2);
    let env = Env { source: &source, latest: &files, assets: &files, exec: &exec, current: "0.3.12", arch: "x86_64" };
    assert_eq!(prepare(&env, d.path()).unwrap_err().say, TRIAL_FAILED);
    assert!(!d.path().join(DOWNLOAD_DIR).exists(), "試跑失敗");
    // 第二個檔還沒發：第一個檔已經放在裡面
    assert_eq!(plan_with(&site("9.9.9", &good[..1]), "0.3.12", d.path()).unwrap_err(), NOT_READY);
    assert!(!d.path().join(DOWNLOAD_DIR).exists(), "檔還沒發");
    // 簽章版本不符
    assert_eq!(plan_with(&site("9.9.8", &good), "0.3.12", d.path()).unwrap_err(), BAD_SIGNATURE);
    assert!(!d.path().join(DOWNLOAD_DIR).exists(), "簽章版本對不上");
}

#[cfg(unix)]
#[tokio::test]
async fn 等太久沒換成_下載資料夾清掉() {
    let d = installed();
    let work = leftover(d.path());
    let new = work.join("new");
    std::fs::write(&new, "new bridge").unwrap();
    let files = [("asn-bridge", new)];
    let agent = Agent::new(relay("http://127.0.0.1:1/relay".into()), Install::at(d.path().join("asn-bridge"), "1.0.0"), d.path().to_path_buf(), Arc::new(|| true));
    assert_eq!(agent.apply("2.0.0", &files, Duration::ZERO, Duration::from_millis(1)).await.unwrap_err().say, STAYED_BUSY);
    assert!(!work.exists(), "沒換成就清掉");
}

#[cfg(unix)]
#[test]
fn 啟動時清掉上次留下的下載資料夾() {
    let d = installed();
    let work = leftover(d.path());
    Install::at(d.path().join("asn-bridge"), "1.0.0").on_start();
    assert!(!work.exists());
}

/// 換回上一版時寫不進檔案：用真的檔案系統做出複製失敗（暫存檔的位置被資料夾佔住）
#[cfg(unix)]
#[test]
fn 啟動時換回上一版失敗_不留半套_記號留著_原文記下來() {
    let d = installed();
    for b in BINS {
        std::fs::write(d.path().join(format!("{b}.prev")), format!("prev {b}")).unwrap();
    }
    std::fs::write(d.path().join("asn-bridge"), "new bridge").unwrap();
    std::fs::write(d.path().join("asn-cli"), "new cli").unwrap();
    std::fs::write(d.path().join(PENDING), mark("1.0.0", "2.0.0")).unwrap();
    std::fs::create_dir(d.path().join("asn-cli.back.tmp")).unwrap();
    let install = Install::at(d.path().join("asn-bridge"), "1.0.0");
    assert!(!install.check_pending());
    assert_eq!((read(d.path(), "asn-bridge"), read(d.path(), "asn-cli")), ("new bridge".into(), "new cli".into()), "兩個檔一起不動");
    assert!(d.path().join(PENDING).exists() && !d.path().join(ROLLED_BACK).exists(), "記號留著");
    assert!(read(d.path(), ROLLBACK_FAILED).starts_with("error="));
    assert!(!d.path().join("asn-bridge.back.tmp").exists(), "暫存檔收乾淨");
    // 排除原因後再啟動：換回成功，失敗記號清掉
    std::fs::remove_dir(d.path().join("asn-cli.back.tmp")).unwrap();
    assert!(!install.check_pending());
    assert_eq!((read(d.path(), "asn-bridge"), read(d.path(), "asn-cli")), ("prev asn-bridge".into(), "prev asn-cli".into()));
    assert!(!d.path().join(PENDING).exists() && d.path().join(ROLLED_BACK).exists());
}

#[cfg(unix)]
#[tokio::test]
async fn 換回失敗的記號回報給手機_送到才清() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join(PENDING), mark("1.0.0", "2.0.0")).unwrap();
    std::fs::write(d.path().join(ROLLBACK_FAILED), "error=No space left on device\n").unwrap();
    let install = Install::at(d.path().join("asn-bridge"), "1.0.0");
    let (down, _) = fake_server(500);
    install.after_report(&relay(down)).await;
    assert!(d.path().join(ROLLBACK_FAILED).exists(), "沒送到就留著");
    assert!(d.path().join(PENDING).exists(), "舊版還在跑，等確認記號不能清");
    let (url, seen) = fake_server(200);
    install.after_report(&relay(url)).await;
    assert!(!d.path().join(ROLLBACK_FAILED).exists());
    let s = seen.lock().unwrap();
    assert!(s[0].contains(r#""ok":false"#) && s[0].contains(ROLLBACK_FAILED_TEXT), "{}", s[0]);
}

#[cfg(unix)]
fn with_prev(d: &Path) {
    for b in BINS {
        std::fs::write(d.join(format!("{b}.prev")), format!("prev {b}")).unwrap();
        std::fs::write(d.join(b), format!("new {b}")).unwrap();
    }
    std::fs::write(d.join(PENDING), mark("1.0.0", "2.0.0")).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn 先換回失敗_排除後換回成功_失敗記號作廢_只回報已換回() {
    let d = tempfile::tempdir().unwrap();
    with_prev(d.path());
    std::fs::create_dir(d.path().join("asn-cli.back.tmp")).unwrap();
    let install = Install::at(d.path().join("asn-bridge"), "1.0.0");
    assert!(!install.check_pending());
    assert!(d.path().join(ROLLBACK_FAILED).exists());
    std::fs::remove_dir(d.path().join("asn-cli.back.tmp")).unwrap();
    assert!(!install.check_pending());
    assert!(!d.path().join(ROLLBACK_FAILED).exists(), "換回成功就不留失敗記號");
    let (url, seen) = fake_server(200);
    install.after_report(&relay(url)).await;
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 1, "{s:?}");
    assert!(s[0].contains(ROLLED_BACK_TEXT) && !s[0].contains(ROLLBACK_FAILED_TEXT), "{}", s[0]);
}

/// 第二個檔改名失敗（留底的位置被非空資料夾佔住）：第一個已經換回去的要還原，兩個檔一起不動、暫存檔收乾淨
#[cfg(unix)]
#[test]
fn 換回到一半改名失敗_已換的還原_不留半套與暫存檔() {
    let d = tempfile::tempdir().unwrap();
    with_prev(d.path());
    std::fs::create_dir_all(d.path().join("asn-cli.undo/x")).unwrap();
    let install = Install::at(d.path().join("asn-bridge"), "1.0.0");
    assert!(!install.check_pending());
    assert_eq!((read(d.path(), "asn-bridge"), read(d.path(), "asn-cli")), ("new asn-bridge".into(), "new asn-cli".into()));
    assert!(d.path().join(PENDING).exists() && d.path().join(ROLLBACK_FAILED).exists());
    let left: Vec<String> = std::fs::read_dir(d.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n.ends_with(".back.tmp") || n == "asn-bridge.undo").collect();
    assert!(left.is_empty(), "{left:?}");
    std::fs::remove_dir_all(d.path().join("asn-cli.undo")).unwrap();
    assert!(!install.check_pending());
    assert_eq!((read(d.path(), "asn-bridge"), read(d.path(), "asn-cli")), ("prev asn-bridge".into(), "prev asn-cli".into()));
}

#[cfg(unix)]
#[test]
fn 啟動時別的程序握著更新鎖就不清下載資料夾() {
    let d = installed();
    let work = leftover(d.path());
    let held = lock(d.path()).unwrap(); // 同資料夾的另一支橋正在更新
    Install::at(d.path().join("asn-bridge"), "1.0.0").on_start();
    assert!(work.exists(), "別人握著鎖就不碰");
    drop(held);
    Install::at(d.path().join("asn-bridge"), "1.0.0").on_start();
    assert!(!work.exists());
}
