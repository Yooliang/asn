use super::*;
use crate::bridge::compact::{Ctx, Own, Quota, Win};
use crate::bridge::engines::acp_admin::AcpAdmin;

fn busy(admin: &ByShown) -> bool {
    admin.0.compact_wins()[0].own.as_ref().unwrap().busy
}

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
    let [Win { sid, name, count: 1, custom_config: false, context: Some(Ctx { pct: 85, at }), last_compact_ms, own: Some(Own { quota: Quota::Unknown, busy: false }) }] = wins.as_slice() else { panic!("{wins:?}") };
    assert_eq!((sid, name.as_str()), (&talk, "Gemini"));
    assert!(at >= last_compact_ms && *last_compact_ms > 0, "{wins:?}");
    let dir = tempfile::tempdir().unwrap();
    let (gate, turn) = (dir.path().join("bg"), dir.path().join("turn"));
    h.put_pull(to_agent(4, "Gemini", &format!("@@GATE {}", turn.display()))).await;
    h.wait("開始做", |_| busy(&admin)).await;
    std::fs::write(&turn, "").unwrap();
    h.wait("這一輪做完", |_| !busy(&admin)).await;
    mail(&mut h, 3, &format!("@@BG 建置={}", gate.display())).await;
    wait_not_busy(&admin, "Gemini").await;
    assert!(busy(&admin), "丟到背景的還在跑");
    std::fs::write(&gate, "").unwrap();
    h.wait("做完了", |_| !busy(&admin)).await;
}
