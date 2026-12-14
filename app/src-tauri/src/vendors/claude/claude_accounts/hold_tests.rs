//! #3197 的守門測試（帳號鎖持有者、鎖毒化、查詢不無限等）：全部走真的 `LOCK`、真的 `std::sync::Mutex` 毒化、真的 runtime 與本機假伺服器。
use super::*;
use std::time::{Duration, Instant};

#[test]
fn 帳號鎖_記得是誰佔著_放掉就清掉_忙碌看得到() {
    let (g, q) = lock_for_test("test_hold");
    std::thread::sleep(Duration::from_millis(60));
    let h = lock_holder().expect("佔著鎖就要記得是誰");
    assert_eq!(h.who, "test_hold");
    assert!(h.age >= Duration::from_millis(60), "要記得佔了多久：{:?}", h.age);
    assert!(switch_busy(), "鎖被佔著就是忙碌");
    drop(g);
    assert_eq!(lock_holder(), None, "放掉鎖就清掉持有者");
    assert!(!switch_busy());
    drop(q);
    // 換人再佔：序號不同，才分得出「同一次」
    let (g2, q2) = lock_for_test("test_hold_again");
    assert_eq!(lock_holder().unwrap().who, "test_hold_again");
    assert_ne!(lock_holder().unwrap().seq, h.seq);
    drop(g2);
    drop(q2);
}

#[test]
fn 正式入口拿鎖的測試也要排隊_放掉鎖後持有者仍是空的() {
    let (g, q) = lock_for_test("test_hold_queue");
    let (about_tx, about_rx) = std::sync::mpsc::channel();
    let (got_tx, got_rx) = std::sync::mpsc::channel();
    let t = std::thread::spawn(move || {
        let _ = about_tx.send(());
        let held = lock_as("auto_loop");
        let _ = got_tx.send(lock_holder().map(|h| h.who));
        drop(held);
    });
    about_rx.recv().unwrap();
    drop(g);
    assert_eq!(lock_holder(), None, "放掉鎖就清掉持有者");
    assert!(got_rx.recv_timeout(Duration::from_millis(300)).is_err(), "排隊的那把還沒放，auto_loop 不該先拿到鎖");
    assert_eq!(lock_holder(), None, "對方還在排隊，持有者要是空的");
    drop(q);
    assert_eq!(got_rx.recv_timeout(Duration::from_secs(5)), Ok(Some("auto_loop")), "排隊的那把放掉後對方才拿到鎖");
    t.join().unwrap();
}

#[test]
fn 帳號鎖_只有被別人佔著才算忙碌_毒化不算() {
    use std::sync::{Arc, Mutex};
    let m = Arc::new(Mutex::new(()));
    assert!(!switching::busy_of(m.try_lock()), "沒人佔著不忙");
    {
        let _held = m.lock().unwrap();
        assert!(switching::busy_of(m.try_lock()), "被別人佔著才是忙碌");
    }
    // 持有者 panic：鎖被毒化，但已經沒有人佔著
    let m2 = m.clone();
    let _ = std::thread::spawn(move || {
        let _g = m2.lock().unwrap();
        panic!("持有者異常結束");
    })
    .join();
    assert!(m.is_poisoned());
    assert!(!switching::busy_of(m.try_lock()), "毒化不是忙碌：不然額度每一輪都被略過、永遠不會好");
}

// ---------- fetch_json：不能無限等 ----------
#[test]
fn 查詢執行緒卡住_最多等到時限就回逾時_不無限等() {
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    let t0 = Instant::now();
    // 另開一條執行緒呼叫，免得被測的函式無限等時連測試一起掛住；卡住的工作永遠等不到訊號：模擬取消不了的網址解析卡死
    std::thread::spawn(move || {
        let r = profile::run_bounded(Duration::from_millis(200), move || {
            let _ = rx.recv();
            1
        });
        let _ = done_tx.send(r);
    });
    let got = done_rx.recv_timeout(Duration::from_secs(5));
    drop(tx); // 放行卡住的執行緒，免得測試留著孤兒
    assert_eq!(got, Ok(Err(profile::Unfinished::TooLong)), "要在時限附近回來，不是等到天荒地老：{:?}", t0.elapsed());
    assert_eq!(profile::run_bounded(Duration::from_secs(5), || 7), Ok(7), "正常的工作照舊拿得到結果");
    let died: Result<i32, _> = profile::run_bounded(Duration::from_secs(5), || panic!("執行緒出錯"));
    assert_eq!(died, Err(profile::Unfinished::Died), "執行緒自己出錯：不當成逾時");
}

#[test]
fn 一次性_runtime_收掉時不等背景池裡的阻塞工作() {
    let t0 = Instant::now();
    let r = profile::block_on_fresh(async {
        // 像卡住的網址解析：丟進背景池、不等它，呼叫端先回來
        let _ = tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_secs(4)));
        Ok::<_, HttpFail>(1)
    });
    assert_eq!(r, Ok(1));
    assert!(t0.elapsed() < Duration::from_secs(2), "一般丟棄 runtime 會等背景池做完（這裡會等 4 秒）：{:?}", t0.elapsed());
}

fn cred() -> Vec<u8> {
    br#"{"claudeAiOauth":{"accessToken":"FAKE-TOKEN-3197"}}"#.to_vec()
}

/// 本機假伺服器：`reply` 為 None＝收下連線但永遠不回；否則回這段原文
fn server(reply: Option<&'static str>) -> String {
    use std::io::{Read, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/api/oauth/profile", l.local_addr().unwrap());
    std::thread::spawn(move || {
        let mut keep = vec![];
        for s in l.incoming() {
            let Ok(mut s) = s else { break };
            let mut buf = [0u8; 2048];
            let _ = s.read(&mut buf);
            if let Some(r) = reply {
                let _ = s.write_all(r.as_bytes());
            } else {
                keep.push(s); // 握著不放，也不回
            }
        }
    });
    url
}

#[test]
fn 查詢_伺服器收了連線卻不回_兩個呼叫端都照舊回逾時() {
    let url = server(None);
    let t0 = Instant::now();
    assert_eq!(fetch_json(&url, &cred(), Duration::from_millis(300)), Err(HttpFail::Timeout));
    assert_eq!(fetch_profile(&url, &cred(), Duration::from_millis(300)), Lookup::Timeout, "帳號查詢那一路也是逾時");
    assert!(t0.elapsed() < Duration::from_secs(8), "{:?}", t0.elapsed());
}

#[test]
fn 查詢_正常回應與帳號查詢的結果照舊() {
    const OK: &str = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 63\r\nConnection: close\r\n\r\n{\"account\":{\"uuid\":\"u-1\",\"email\":\"a@x.test\"},\"organization\":{}}";
    let url = server(Some(OK));
    assert!(fetch_json(&url, &cred(), Duration::from_secs(5)).is_ok());
    assert_eq!(fetch_profile(&url, &cred(), Duration::from_secs(5)), Lookup::Account { uuid: "u-1".into(), email: "a@x.test".into() });
    assert_eq!(fetch_json(&url, b"{}", Duration::from_secs(5)), Err(HttpFail::Other), "沒有權杖不連網");
}
