//! #2479 一審修正：「有沒有可認的鍵」只有一份判斷（目錄認人的標準）。
//! 視窗唯一的鍵是格式不合的對話編號時，目錄當它沒有鍵、每輪發新代號；橋也要當它沒有鍵：
//! 這種代號不回報給後台（免得後台每輪多建一位夥伴），也不記進認得的夥伴存檔。
use super::*;

/// 最近一次夥伴同步裡，帶著這段對話編號的那個視窗有沒有帶代號；整列沒報（#2727：沒有可認鍵的視窗暫不上報）回 None
fn reported_with_id(rig: &Rig, session: &str) -> Option<bool> {
    rig.posted().iter().find(|w| w["session_id"] == json!(session)).map(|w| w["partner_id"].is_string())
}

/// 名單上這個程序編號的視窗現在的代號
fn id_of_pid(core: &Core, pid: u32) -> Option<crate::partner::id::PartnerId> {
    core.roster.iter().find(|w| w.pid == pid).and_then(|w| w.partner_id.clone())
}

#[tokio::test]
async fn 唯一的鍵是格式不合的對話編號_第二輪代號不回報給後台_也不灌認得的夥伴存檔() {
    let rig = Rig::new(ok());
    // 5001：只有一段太短的對話編號（不合格式）、查不到程序建立時間；5002：有合格式的對話編號
    put_session_with_id(rig.sessions.path(), 5001, "T-乙", "abc");
    put_session_with_id(rig.sessions.path(), 5002, "T-丙", "sess-0002-bbbb");
    let mut core = rig.core(T0);
    core.set_created(Arc::new(|_| None));
    core.refresh_roster(T0).await;
    let first = id_of_pid(&core, 5001).expect("5001 有代號");
    core.refresh_roster(T0 + 10_000).await;
    let second = id_of_pid(&core, 5001).expect("5001 有代號");
    assert_ne!(first, second, "前提：目錄把這個鍵當沒有，每輪換新代號");
    assert_eq!(reported_with_id(&rig, "abc"), None, "第二輪的代號不回報給後台：整列暫不上報（#2727），不是只拿掉代號");
    assert_eq!(reported_with_id(&rig, "sess-0002-bbbb"), Some(true), "對照：鍵合格式的照常回報");
    let known = core.name_tables().known;
    assert!(!known.contains(&"T-乙".to_string()), "不記進認得的夥伴存檔：{known:?}");
    assert!(known.contains(&"T-丙".to_string()), "對照：鍵合格式的照常記：{known:?}");
}
