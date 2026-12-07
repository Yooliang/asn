//! #2725 ② 收發室這一端：問帳號設定（舊後台＝不按）、把按完／按不完的通知寄給本人。
use super::*;
use crate::launch::auto_continue::{Answer, Notice};

fn notice(continued: bool) -> Notice {
    Notice { label: "T-乙".into(), partner_id: "p_0123456789abcdef0123".parse().ok(), continued }
}

fn account_notices(h: &H) -> Vec<Value> {
    h.fr.wait_notices().into_iter().filter(|b| b["kind"].as_str().is_some_and(|k| k.starts_with("account_"))).collect()
}

/// 假後台沒有 account_flags 這個動作（回 404），就是舊後台的樣子。回應內容怎麼算在 launch/auto_continue_tests.rs
#[tokio::test]
async fn 舊後台問不到帳號設定_不算開() {
    let h = harness(&[("T-乙", "idle")]).await;
    assert_ne!(h.core.account_flags().await, Answer::Yes);
    assert!(h.core.log.has("account-flags failed"), "{:?}", h.core.log.recent());
    let src = crate::settings::src_scan::prod_source(include_str!("../core/auto_continue_notice.rs"));
    assert!(src.contains(r#"self.relay.api("account_flags", None)"#), "問的是後台的 account_flags（GET）");
}

#[tokio::test]
async fn 按完和按不完各寄一種通知_帶夥伴代號_不帶畫面內容() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.auto_notice_enqueue(T0, notice(true));
    h.core.auto_notice_enqueue(T0, Notice { partner_id: None, ..notice(false) });
    h.core.auto_notice_send(T0).await;
    let sent = account_notices(&h);
    assert_eq!(sent.len(), 2, "{sent:?}");
    assert_eq!(sent[0]["kind"], "account_continued");
    assert_eq!(sent[0]["window"], "T-乙");
    assert_eq!(sent[0]["partner_id"], "p_0123456789abcdef0123");
    assert_eq!(sent[1]["kind"], "account_stuck");
    assert!(sent[1].get("partner_id").is_none(), "沒有代號就不帶這個鍵（帶 null 後台會整則拒收）");
    assert!(sent.iter().all(|b| b.get("detail").is_none()));
    h.core.auto_notice_send(T0 + 120_000).await;
    assert_eq!(account_notices(&h).len(), 2, "送完不重送");
}

#[tokio::test]
async fn 送不出去隔一陣子再試() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.st.lock().unwrap().wait_notice_status = 503;
    h.core.auto_notice_enqueue(T0, notice(true));
    h.core.auto_continue_tick(T0).await;
    h.fr.st.lock().unwrap().wait_notice_status = 0;
    h.core.auto_continue_tick(T0 + 30_000).await;
    assert!(account_notices(&h).is_empty(), "還沒到重試時間");
    h.core.auto_continue_tick(T0 + 60_000).await;
    assert_eq!(account_notices(&h).len(), 1);
}

/// 這一端不碰終端：按鍵只在背景讀畫面那邊
#[test]
fn 收發室這一端沒有任何送鍵函式() {
    let src = crate::settings::src_scan::prod_source(include_str!("../core/auto_continue_notice.rs"));
    for f in ["confirm_send", "send_line_and_enter", "send_input", "send_bytes", "send_text", "send_line", "send_enter", "term_send", "other_account_continue"] {
        assert!(!src.contains(f), "auto_continue_notice 不得出現送鍵函式 {f}");
    }
}
