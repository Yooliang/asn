//! #3201：背景取得 WezTerm 的「進行中」旗標不能永遠卡著（卡著就是之後再也不查、設定頁一直顯示取得中）。
//! 每個測試用自己的旗標，不碰正式的 `IN_FLIGHT`。
use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::time::Instant;

/// 等旗標放掉，最多等 `within`；放掉回 true
fn cleared(flag: &AtomicBool, within: Duration) -> bool {
    let t0 = Instant::now();
    while flag.load(SeqCst) {
        if t0.elapsed() > within {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    true
}

#[test]
fn 背景取得_工作永遠不結束_超過時限旗標就放掉_不永遠卡著() {
    static FLAG: AtomicBool = AtomicBool::new(false);
    spawn_job(&FLAG, Duration::from_millis(300), std::future::pending::<()>);
    assert!(FLAG.load(SeqCst), "一開始就搶到旗標");
    assert!(cleared(&FLAG, Duration::from_secs(5)), "超過時限要放掉旗標：不然設定頁一直顯示取得中、之後也不再查");
}

#[test]
fn 背景取得_卡住的阻塞工作不拖住旗標() {
    static FLAG: AtomicBool = AtomicBool::new(false);
    // 像卡住的網址解析：丟進背景池、不等它，工作本身先做完
    spawn_job(&FLAG, Duration::from_secs(60), || async {
        let _ = tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_secs(4)));
    });
    // 一般丟棄 runtime 會等背景池做完（這裡要等 4 秒）；shutdown_background 不等
    assert!(cleared(&FLAG, Duration::from_secs(2)), "旗標被卡住的阻塞工作拖住了");
}

#[test]
fn 背景取得_同時只跑一個_旗標還在就不做_做完會放掉() {
    static FLAG: AtomicBool = AtomicBool::new(true);
    static RAN: AtomicUsize = AtomicUsize::new(0);
    spawn_job(&FLAG, Duration::from_secs(60), || async {
        RAN.fetch_add(1, SeqCst);
    });
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(RAN.load(SeqCst), 0, "已經有一個在跑，這次不做");
    assert!(FLAG.load(SeqCst), "別人的旗標不能被我放掉");
    FLAG.store(false, SeqCst);
    spawn_job(&FLAG, Duration::from_secs(60), || async {
        RAN.fetch_add(1, SeqCst);
    });
    assert!(cleared(&FLAG, Duration::from_secs(5)), "做完要放掉旗標");
    assert_eq!(RAN.load(SeqCst), 1);
}
