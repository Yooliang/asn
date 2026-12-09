//! #3201：`rt` 的有時限等待（`run_bounded`）與一次性 runtime（`block_on_oneshot`）。
//! #3197 在查額度那條路先做，#3201 抽成共用；那一路帶假伺服器的測試在 `claude_accounts/hold_tests.rs`，這裡測共用本身。
use super::*;
use std::time::{Duration, Instant};

#[test]
fn 一次性_runtime_回工作結果_收掉時不等背景池裡卡住的阻塞工作() {
    let t0 = Instant::now();
    let out = block_on_oneshot(async {
        // 像卡住的網址解析：丟進背景池、不等它，工作本身先做完
        let _ = tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_secs(4)));
        7
    });
    assert_eq!(out.unwrap(), 7);
    assert!(t0.elapsed() < Duration::from_secs(2), "一般丟棄 runtime 會等背景池做完（這裡會等 4 秒）：{:?}", t0.elapsed());
}

#[test]
fn 一次性_runtime_有計時器可用_包時限的寫法行得通() {
    let timed_out = block_on_oneshot(async { tokio::time::timeout(Duration::from_millis(50), std::future::pending::<()>()).await.is_err() });
    assert!(timed_out.unwrap(), "整件事包 timeout 要能到時取消（呼叫端靠這個放掉旗標）");
}

#[test]
fn 有時限的等待_卡住就放手_正常拿結果_執行緒出錯不當成逾時() {
    let (hold_tx, hold_rx) = std::sync::mpsc::channel::<()>();
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    let t0 = Instant::now();
    // 另開一條執行緒呼叫，免得被測的函式無限等時連測試一起掛住；卡住的工作永遠等不到訊號
    std::thread::spawn(move || {
        let r = run_bounded(Duration::from_millis(200), move || {
            let _ = hold_rx.recv();
            1
        });
        let _ = done_tx.send(r);
    });
    let got = done_rx.recv_timeout(Duration::from_secs(5));
    drop(hold_tx); // 放行卡住的執行緒，免得測試留著孤兒
    assert_eq!(got, Ok(Err(Unfinished::TooLong)), "要在時限附近回來，不是等到天荒地老：{:?}", t0.elapsed());
    assert_eq!(run_bounded(Duration::from_secs(5), || 7), Ok(7), "正常的工作照舊拿得到結果");
    let died: Result<i32, _> = run_bounded(Duration::from_secs(5), || panic!("執行緒出錯"));
    assert_eq!(died, Err(Unfinished::Died), "執行緒自己出錯：不當成逾時");
}
