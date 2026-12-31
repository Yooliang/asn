use super::*;
use crate::bridge::compact::{Ctx, Quota, Win};
use crate::bridge::engines::acp_admin::AcpAdmin;

async fn mail(h: &mut EH, n: u32, body: &str) {
    h.put_pull(to_agent(n, "Gemini", body)).await;
    h.wait("回覆", |h| h.fr.sent().iter().any(|s| s["reply_to"] == uid(n).as_str())).await;
}

#[tokio::test]
async fn _1917_背景夥伴說壓縮過才列進自動換班_帶次數和用量_背景工作還在跑就先不換() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[("FAKE_ACP_USAGE", "850,1000")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    mail(&mut h, 1, "先聊一句").await;
    assert!(admin.0.compact_wins().is_empty(), "還沒壓縮過，不用管");
    mail(&mut h, 2, "@@COMPACT 接著做").await;
    wait_not_busy(&admin, "Gemini").await;
    let talk = session_of(&h, "wid-Gemini");
    let wins = admin.0.compact_wins();
    let [Win { sid, name, count: 1, custom_config: false, context: Some(Ctx { pct: 85, at }), last_compact_ms, own_quota: Some(Quota::Unknown) }] = wins.as_slice() else { panic!("{wins:?}") };
    assert_eq!((sid, name.as_str()), (&talk, "Gemini"));
    assert!(at >= last_compact_ms && *last_compact_ms > 0, "{wins:?}");
    assert!(!admin.0.in_the_middle(&talk), "閒著");
    assert!(!admin.0.in_the_middle("別段對話"));
    let dir = tempfile::tempdir().unwrap();
    let gate = dir.path().join("bg");
    mail(&mut h, 3, &format!("@@BG 建置={}", gate.display())).await;
    wait_not_busy(&admin, "Gemini").await;
    assert!(admin.0.in_the_middle(&talk), "丟到背景的還在跑");
    std::fs::write(&gate, "").unwrap();
    h.wait("做完了", |_| !admin.0.in_the_middle(&talk)).await;
}
