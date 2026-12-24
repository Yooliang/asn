use super::*;
use crate::settings::account_security::current;

fn flags(perm_phone: bool) -> Value {
    json!({ "other_account_auto": true, "security": { "remote_launch": true, "perm_phone": perm_phone } })
}

#[tokio::test]
async fn 每分鐘同步_存下帳號值並更新權限框開關_後台沒帶或連不上就不動副本也不碰開關() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let data = tempfile::tempdir().unwrap();
    h.core.cfg.data_dir = Some(data.path().to_path_buf());
    let applied = Arc::new(Mutex::new(Vec::<std::path::PathBuf>::new()));
    let seen = applied.clone();
    h.core.set_security_applied(Arc::new(move |d| seen.lock().unwrap().push(d.to_path_buf())));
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
