//! #3201：關閉時回報離線不能無限等（`report_offline_blocking` 原本的 `join` 沒有時限）。
//! 假網路＝本機收下連線、握著不放也不回；請求逾時另外拉長到 30 秒，模擬「請求自己的逾時沒起作用」（卡住的工作、重試拖長）。
use super::*;
use std::time::{Duration, Instant};

/// 收下連線、握著不放也不回的本機假伺服器
fn silent_server() -> String {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}/relay", l.local_addr().unwrap().port());
    std::thread::spawn(move || {
        let mut keep = vec![];
        for c in l.incoming() {
            let Ok(c) = c else { break };
            keep.push(c); // 握著不放，也不回
        }
    });
    url
}

#[test]
fn 關閉回報_假網路永遠不回_最多等到時限_不無限等() {
    let r = std::sync::Arc::new(Relay::new(silent_server(), "k".into(), "H".into(), "H-ASN".into()));
    let logs = std::sync::Arc::new(Mutex::new(String::new()));
    let l2 = logs.clone();
    r.set_log_sink(std::sync::Arc::new(move |s: &str| l2.lock().unwrap().push_str(s)));
    // 另開執行緒呼叫，免得被測的函式無限等時連測試一起掛住
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    let r2 = r.clone();
    let t0 = Instant::now();
    std::thread::spawn(move || {
        r2.report_offline_within("0.1.13", Duration::from_secs(30), Duration::from_millis(400));
        let _ = done_tx.send(());
    });
    let got = done_rx.recv_timeout(Duration::from_secs(10));
    let took = t0.elapsed();
    assert!(got.is_ok(), "要在時限附近回來，不是等到請求自己的逾時（30 秒）：{took:?}");
    assert!(took >= Duration::from_millis(300), "有等到時限才放手：{took:?}");
    assert!(logs.lock().unwrap().contains("離線回報超過"), "放手要寫一行原因：{:?}", logs.lock().unwrap());
    // 只送一次：已經送過（不論有沒有成功）再呼叫立刻返回
    let t1 = Instant::now();
    r.report_offline_within("0.1.13", Duration::from_secs(30), Duration::from_secs(30));
    assert!(t1.elapsed() < Duration::from_secs(1), "第二次不再送也不再等：{:?}", t1.elapsed());
}

#[test]
fn 關閉回報_正常的後台照舊送到_不寫放手那一行() {
    let (url, seen) = tests::fake_server(200);
    let r = std::sync::Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()));
    let logs = std::sync::Arc::new(Mutex::new(String::new()));
    let l2 = logs.clone();
    r.set_log_sink(std::sync::Arc::new(move |s: &str| l2.lock().unwrap().push_str(s)));
    r.report_offline_blocking("0.1.13");
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 1, "離線送到了");
    assert!(s[0].contains(r#""status":"offline""#));
    assert!(!logs.lock().unwrap().contains("離線回報超過"), "沒卡住就不用寫放手那一行");
}

#[test]
fn 關閉回報_正式的時限是請求逾時加寬限_不拖住關閉太久() {
    // 守住常數的關係：請求逾時 3 秒 + 寬限 2 秒＝最多等 5 秒（app_exit.rs 的註解也寫 5 秒）
    assert_eq!(client::OFFLINE_REQUEST_TIMEOUT, Duration::from_secs(3));
    assert_eq!(client::OFFLINE_REQUEST_TIMEOUT + client::OFFLINE_GRACE, Duration::from_secs(5));
}
