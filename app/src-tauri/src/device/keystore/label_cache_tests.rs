use super::*;

static SLOW_CALLS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
static SLOW_OPEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn wait_until(done: impl Fn() -> bool) -> bool {
    let t = std::time::Instant::now();
    while t.elapsed() < std::time::Duration::from_secs(10) {
        if done() {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    done()
}

#[test]
fn 設定頁的保護方式不等_背景重算同時只有一個_算好再更新() {
    use std::sync::atomic::Ordering::SeqCst;
    fn slow(_: &Path) -> &'static str {
        SLOW_CALLS.fetch_add(1, SeqCst);
        wait_until(|| SLOW_OPEN.load(SeqCst));
        "keyring"
    }
    let dir = Path::new("/tmp/asn-cache-test-一次一個");
    assert_eq!(cached_label(dir, slow), "", "第一次：不等，先回空的");
    for _ in 0..5 {
        assert_eq!(cached_label(dir, slow), "", "還在算：照樣不等");
    }
    assert!(wait_until(|| SLOW_CALLS.load(SeqCst) == 1), "背景開始算了");
    assert_eq!(cached_label(dir, slow), "");
    assert_eq!(SLOW_CALLS.load(SeqCst), 1, "還在算的時候不再開新的");
    SLOW_OPEN.store(true, SeqCst);
    assert!(wait_until(|| cached_label(dir, slow) == "keyring"), "背景算好之後就有");
    assert_eq!(SLOW_CALLS.load(SeqCst), 1);
}

static A_CALLS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
static B_CALLS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
static AB_OPEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[test]
fn 兩個資料夾交錯問保護方式_各自算好_不互相打掉() {
    use std::sync::atomic::Ordering::SeqCst;
    fn a(_: &Path) -> &'static str {
        A_CALLS.fetch_add(1, SeqCst);
        wait_until(|| AB_OPEN.load(SeqCst));
        "keyring"
    }
    fn b(_: &Path) -> &'static str {
        B_CALLS.fetch_add(1, SeqCst);
        wait_until(|| AB_OPEN.load(SeqCst));
        "file_only"
    }
    let (da, db) = (Path::new("/tmp/asn-cache-test-甲"), Path::new("/tmp/asn-cache-test-乙"));
    assert_eq!(cached_label(da, a), "");
    assert_eq!(cached_label(db, b), "");
    assert_eq!(cached_label(da, a), "", "甲還在算");
    assert!(wait_until(|| A_CALLS.load(SeqCst) >= 1 && B_CALLS.load(SeqCst) >= 1));
    assert_eq!(A_CALLS.load(SeqCst), 1, "中間問過乙，甲也不會再開一條");
    AB_OPEN.store(true, SeqCst);
    assert!(wait_until(|| cached_label(da, a) == "keyring" && cached_label(db, b) == "file_only"), "兩邊各自算好");
    assert_eq!((A_CALLS.load(SeqCst), B_CALLS.load(SeqCst)), (1, 1));
}
