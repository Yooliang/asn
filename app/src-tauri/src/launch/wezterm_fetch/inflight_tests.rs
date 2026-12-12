//! #3201：背景取得 WezTerm 的「進行中」旗標不能永遠卡著（卡著就是之後再也不查、設定頁一直顯示取得中）；
//! 超時被取消時要留一筆失敗紀錄（設定頁只認失敗紀錄：沒有紀錄，「取得中」一消失畫面就什麼都沒有、也沒有重試鈕）。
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

fn tmp_base(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("asn-wez-inflight-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[test]
fn 背景取得_工作永遠不結束_超過時限旗標就放掉_不永遠卡著() {
    static FLAG: AtomicBool = AtomicBool::new(false);
    spawn_job(&FLAG, Duration::from_millis(300), std::future::pending::<()>, || {});
    assert!(FLAG.load(SeqCst), "一開始就搶到旗標");
    assert!(cleared(&FLAG, Duration::from_secs(5)), "超過時限要放掉旗標：不然設定頁一直顯示取得中、之後也不再查");
}

#[test]
fn 背景取得_卡住的阻塞工作不拖住旗標() {
    static FLAG: AtomicBool = AtomicBool::new(false);
    // 像卡住的網址解析：丟進背景池、不等它，工作本身先做完
    spawn_job(&FLAG, Duration::from_secs(60), || async {
        let _ = tokio::task::spawn_blocking(|| std::thread::sleep(Duration::from_secs(4)));
    }, || {});
    // 一般丟棄 runtime 會等背景池做完（這裡要等 4 秒）；shutdown_background 不等
    assert!(cleared(&FLAG, Duration::from_secs(2)), "旗標被卡住的阻塞工作拖住了");
}

#[test]
fn 背景取得_同時只跑一個_旗標還在就不做_做完會放掉() {
    static FLAG: AtomicBool = AtomicBool::new(true);
    static RAN: AtomicUsize = AtomicUsize::new(0);
    spawn_job(&FLAG, Duration::from_secs(60), || async {
        RAN.fetch_add(1, SeqCst);
    }, || {});
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(RAN.load(SeqCst), 0, "已經有一個在跑，這次不做");
    assert!(FLAG.load(SeqCst), "別人的旗標不能被我放掉");
    FLAG.store(false, SeqCst);
    spawn_job(&FLAG, Duration::from_secs(60), || async {
        RAN.fetch_add(1, SeqCst);
    }, || {});
    assert!(cleared(&FLAG, Duration::from_secs(5)), "做完要放掉旗標");
    assert_eq!(RAN.load(SeqCst), 1);
}

#[test]
fn 背景取得_超過時限才做逾時要做的事_而且在放掉旗標之前() {
    static FLAG: AtomicBool = AtomicBool::new(false);
    static CALLED: AtomicUsize = AtomicUsize::new(0);
    static FLAG_WAS_SET: AtomicBool = AtomicBool::new(false);
    spawn_job(&FLAG, Duration::from_millis(300), std::future::pending::<()>, || {
        // 先寫失敗紀錄、再放旗標：設定頁不會看到「取得中」和「失敗」之間空一格
        FLAG_WAS_SET.store(FLAG.load(SeqCst), SeqCst);
        CALLED.fetch_add(1, SeqCst);
    });
    assert!(cleared(&FLAG, Duration::from_secs(5)));
    assert_eq!(CALLED.load(SeqCst), 1, "超時要做一次逾時要做的事");
    assert!(FLAG_WAS_SET.load(SeqCst), "逾時要做的事要在旗標放掉之前做完");
}

#[test]
fn 背景取得_正常做完不做逾時要做的事() {
    static FLAG: AtomicBool = AtomicBool::new(false);
    static CALLED: AtomicUsize = AtomicUsize::new(0);
    spawn_job(&FLAG, Duration::from_secs(60), || async {}, || {
        CALLED.fetch_add(1, SeqCst);
    });
    assert!(cleared(&FLAG, Duration::from_secs(5)));
    assert_eq!(CALLED.load(SeqCst), 0, "沒超時就不能記成失敗");
}

#[test]
fn 背景取得_超過時限留下網路失敗紀錄_設定頁看得到失敗與重試() {
    static FLAG: AtomicBool = AtomicBool::new(false);
    let base = tmp_base("timeout");
    let root = fetch_root(&base);
    std::fs::create_dir_all(&root).unwrap();
    spawn_fetch(&FLAG, Duration::from_millis(300), base.clone(), |_| std::future::pending::<()>());
    assert!(cleared(&FLAG, Duration::from_secs(5)));
    assert_eq!(read_fail(&root).map(|(k, _)| k), Some(FailKind::Network), "超時要記一筆失敗，退避才會自然生效");
    let st = status_with(&FLAG, &base);
    assert_eq!((st.state, st.kind), ("failed", "network"), "設定頁要顯示失敗（並有重試鈕），不能一聲不響地消失");
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn 背景取得_取得狀態只看傳進來的旗標_不看正式旗標() {
    static ON: AtomicBool = AtomicBool::new(true);
    static OFF: AtomicBool = AtomicBool::new(false);
    let base = tmp_base("status-flag");
    assert_eq!(status_with(&ON, &base).state, "fetching");
    assert_eq!(status_with(&OFF, &base).state, "");
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn 背景取得_正常做完不留失敗紀錄() {
    static FLAG: AtomicBool = AtomicBool::new(false);
    let base = tmp_base("normal");
    let root = fetch_root(&base);
    std::fs::create_dir_all(&root).unwrap();
    spawn_fetch(&FLAG, Duration::from_secs(60), base.clone(), |_| async {});
    assert!(cleared(&FLAG, Duration::from_secs(5)));
    assert!(read_fail(&root).is_none(), "沒超時，就不能憑空記一筆失敗");
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn 背景取得_整件事的時限比下載本身的上限長() {
    // 下載最多 TOTAL_TIMEOUT，後面還有解壓縮與版本檢查；時限比它短，正常的慢速下載會被誤判成卡住
    assert!(FETCH_CAP > TOTAL_TIMEOUT, "{FETCH_CAP:?} 要比 {TOTAL_TIMEOUT:?} 長");
}
