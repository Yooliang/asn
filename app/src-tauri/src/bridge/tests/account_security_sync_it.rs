use super::*;
use crate::settings::account_security::current;

fn flags(perm_phone: bool) -> Value {
    json!({ "other_account_auto": true, "security": { "remote_launch": true, "perm_phone": perm_phone } })
}

static TICK_TESTS: Mutex<()> = Mutex::new(());

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 每分鐘同步_存下帳號值並更新權限框開關_後台沒帶或連不上就不動副本也不碰開關() {
    let _g = TICK_TESTS.lock().unwrap_or_else(|e| e.into_inner());
    let mut h = harness(&[("T-乙", "idle")]).await;
    let data = tempfile::tempdir().unwrap();
    h.core.cfg.data_dir = Some(data.path().to_path_buf());
    let applied = Arc::new(Mutex::new(Vec::<std::path::PathBuf>::new()));
    let seen = applied.clone();
    h.core.security_applied = Arc::new(move |d| seen.lock().unwrap().push(d.to_path_buf()));
    let far = u64::MAX / 4;
    h.fr.st.lock().unwrap().account_flags = Some(flags(false));
    h.core.account_security_tick(far).await;
    assert!(!current(data.path()).perm_phone, "存下帳號的值");
    assert_eq!(applied.lock().unwrap().as_slice(), [data.path().to_path_buf()], "存好就照新值更新權限框開關");
    h.fr.st.lock().unwrap().account_flags = Some(json!({ "other_account_auto": true }));
    h.core.account_security_tick(far + SYNC_GAP).await;
    assert!(!current(data.path()).perm_phone, "沒帶安全性設定就留著上一份");
    h.fr.st.lock().unwrap().account_flags = None;
    h.core.account_security_tick(far + 2 * SYNC_GAP).await;
    assert!(!current(data.path()).perm_phone, "後台沒這個動作也留著");
    assert_eq!(applied.lock().unwrap().len(), 1, "沒存成就不碰開關");
    h.fr.st.lock().unwrap().account_flags = Some(flags(true));
    h.core.account_security_tick(far + 3 * SYNC_GAP).await;
    assert!(current(data.path()).perm_phone);
    assert_eq!(applied.lock().unwrap().len(), 2);
    h.fr.st.lock().unwrap().account_flags = Some(flags(false));
    crate::settings::account_security::forget(data.path()).unwrap();
    h.core.account_security_tick(far + 3 * SYNC_GAP + 10_000).await;
    assert!(!current(data.path()).perm_phone, "登入、換帳號清掉副本後，十秒內就再讀，不等下一分鐘");
    assert_eq!(applied.lock().unwrap().len(), 3);
    use crate::settings::account_security::{known, Known};
    let t = far + 3 * SYNC_GAP + 20_000;
    crate::settings::account_security::forget(data.path()).unwrap();
    h.fr.st.lock().unwrap().account_flags = Some(json!({ "other_account_auto": false }));
    h.core.account_security_tick(t).await;
    assert_eq!(known(data.path()), Known::NotYet, "不是帳號主人的電腦：後台有回、沒帶安全性設定，不算讀到");
    h.fr.st.lock().unwrap().account_flags = Some(flags(true));
    h.core.account_security_tick(t + 10_000).await;
    assert_eq!(known(data.path()), Known::NotYet, "有回但沒帶就退回一分鐘一次，不再十秒一問");
    h.core.account_security_tick(t + SYNC_GAP).await;
    assert_eq!(known(data.path()), Known::Read);
}

#[test]
fn 同步間隔_讀到後一分鐘一次_還沒讀到或副本壞了十秒再試() {
    use crate::bridge::core::account_security_sync::due;
    assert!(due(5, 0, true), "開機第一次馬上讀");
    assert!(!due(60_999, 1_000, true) && due(61_000, 1_000, true));
    assert!(due(1_000, 28_800_000, true), "時間往回調，不等時鐘追上（#8734）");
    assert!(!due(10_999, 1_000, false) && due(11_000, 1_000, false));
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 權限框開關的正式接線_同步存好後照帳號值改這台的開關() {
    let _g = crate::perm_remote::ask_tests::USER_OFF_TEST.lock().unwrap_or_else(|e| e.into_inner());
    let h = harness(&[("T-乙", "idle")]).await;
    let d = tempfile::tempdir().unwrap();
    crate::settings::account_security::put(d.path(), "remote_launch", true).unwrap();
    for perm in [false, true, false, true] {
        crate::settings::account_security::put(d.path(), "perm_phone", perm).unwrap();
        (h.core.security_applied)(d.path());
        assert_eq!(crate::perm_remote::user_off(), !perm, "預設接到 refresh_perm_phone：帳號權限框 {perm}");
    }
    crate::bridge::refresh_perm_phone(d.path());
    assert!(!crate::perm_remote::user_off());
}

const SYNC_GAP: u64 = 60_000;

#[test]
fn 權限框開關只有一個算法_無視窗版另外要遠端管理開著() {
    let d = tempfile::tempdir().unwrap();
    for (manage, perm, needs, off) in [(true, true, false, false), (false, true, false, false), (false, true, true, true), (true, false, false, true), (true, true, true, false)] {
        crate::settings::account_security::put(d.path(), "remote_launch", manage).unwrap();
        crate::settings::account_security::put(d.path(), "perm_phone", perm).unwrap();
        assert_eq!(crate::bridge::perm_phone_off(d.path(), needs), off, "遠端管理 {manage}、權限框 {perm}、要遠端管理 {needs}");
    }
    assert_eq!(crate::headless::perm_off(d.path()), crate::bridge::perm_phone_off(d.path(), true));
    let head = crate::settings::src_scan::prod_source(include_str!("../../headless.rs"));
    assert_eq!(head.matches("crate::bridge::perm_needs_management();").count(), 2, "無視窗版不論有沒有內建終端，啟動時都先說好要看遠端管理，每分鐘同步才照同一個算法");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 連不上帳號安全性設定_只在開始連不上和恢復時各記一行() {
    let _g = TICK_TESTS.lock().unwrap_or_else(|e| e.into_inner());
    let mut h = harness(&[("T-乙", "idle")]).await;
    let data = tempfile::tempdir().unwrap();
    h.core.cfg.data_dir = Some(data.path().to_path_buf());
    h.core.security_applied = Arc::new(|_| {});
    let far = u64::MAX / 4;
    let count = |h: &H, what: &str| h.core.log.recent().iter().filter(|l| l.contains(what)).count();
    h.fr.st.lock().unwrap().account_flags = None;
    for i in 0..3 {
        h.core.account_security_tick(far + i * SYNC_GAP).await;
    }
    assert_eq!(count(&h, "account-security failed"), 1, "一直連不上只記第一次");
    h.fr.st.lock().unwrap().account_flags = Some(flags(true));
    h.core.account_security_tick(far + 3 * SYNC_GAP).await;
    assert_eq!(count(&h, "account-security: reachable again"), 1);
    h.fr.st.lock().unwrap().account_flags = None;
    h.core.account_security_tick(far + 4 * SYNC_GAP).await;
    assert_eq!(count(&h, "account-security failed"), 2, "恢復後又斷，再記一次");
}
