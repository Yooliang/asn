use super::*;
use crate::bridge::compact::{Ctx, Quota, Win, WorkerWin};
use crate::bridge::engines::acp_admin::AcpAdmin;

fn busy(admin: &ByShown) -> bool {
    admin.0.compact_wins()[0].busy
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
    let [WorkerWin { win: Win { sid, name, count: 1, custom_config: false, context: Some(Ctx { pct: 85, at }), last_compact_ms, own_quota: Some(Quota::Unknown) }, busy: false }] = wins.as_slice() else { panic!("{wins:?}") };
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

#[cfg(unix)]
#[tokio::test]
async fn _1918_重開_asn_壓縮次數不歸零_詳情也寫得出來_醒來讀到用量才判斷() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().display().to_string();
    let mcode = crate::bridge::engines::acp_client::compacted_tests::named(&dir, "mcode");
    let env = [("FAKE_ACP_STATE", state.as_str()), ("FAKE_ACP_LOAD", "1")];
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({ "command": mcode }))])), &env, "acp", &[]).await;
    let count = |h: &EH| h.set.acp_admin().unwrap().compact_wins().first().map(|w| w.win.count);
    let shown = |h: &EH| ByShown(h.set.acp_admin().unwrap()).info("Gemini").unwrap()["compactions"].clone();
    mail(&mut h, 1, "@@USED 505005,512000").await;
    assert_eq!((count(&h), shown(&h)), (None, json!(0)));
    mail(&mut h, 2, "@@USED 15005,512000").await;
    wait_not_busy(&ByShown(h.set.acp_admin().unwrap()), "Gemini").await;
    assert_eq!((count(&h), shown(&h)), (Some(1), json!(1)));
    h.restart().await;
    assert_eq!((count(&h), shown(&h)), (None, json!(1)), "還沒醒來讀到用量，先不判斷");
    mail(&mut h, 3, "@@USED 480000,512000").await;
    assert_eq!(count(&h), Some(1));
    mail(&mut h, 4, "@@USED 15005,512000").await;
    wait_not_busy(&ByShown(h.set.acp_admin().unwrap()), "Gemini").await;
    assert_eq!((count(&h), shown(&h)), (Some(2), json!(2)));
}

#[tokio::test]
async fn _1918_背景的_gemini_壓縮過才列進自動換班_沒有用量百分比_重開後接著數() {
    let state = tempfile::tempdir().unwrap();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[("FAKE_AGY_STATE", &state.path().display().to_string())], "acp", &[]).await;
    let wins = |h: &EH| h.set.acp_admin().unwrap().compact_wins();
    let packed = r#"@@STEPS [{"state":"DONE","step_type":"checkpoint"}]"#;
    mail(&mut h, 1, "先聊一句").await;
    assert!(wins(&h).is_empty(), "還沒壓縮過，不用管");
    mail(&mut h, 2, packed).await;
    wait_not_busy(&ByShown(h.set.acp_admin().unwrap()), "Gemini").await;
    let seen = wins(&h);
    assert!(matches!(seen.as_slice(), [WorkerWin { win: Win { count: 1, context: None, last_compact_ms: 1.., .. }, busy: false }]), "{seen:?}");
    h.restart().await;
    mail(&mut h, 3, packed).await;
    wait_not_busy(&ByShown(h.set.acp_admin().unwrap()), "Gemini").await;
    let seen = wins(&h);
    assert!(matches!(seen.as_slice(), [WorkerWin { win: Win { count: 2, .. }, .. }]), "{seen:?}");
}
