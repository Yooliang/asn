use super::*;
use crate::bridge::engines::partner_queue::protocol_and_roster;

fn muse() -> Value {
    let (protocol, roster) = protocol_and_roster("muse");
    worker("小繆", protocol, json!({ "roster_engine": roster }))
}

#[tokio::test]
async fn _3410_電腦上的_muse_收信會回_重開後接回同一段對話_名單跟雲端的分開() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([muse()])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    h.put_pull(to_agent(1, "小繆", "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("第1輪"), "{}", h.bodies()[0]);
    h.set.refresh_all().await;
    let row = h.set.windows().into_iter().next().expect("名單上要有它");
    assert_eq!(row.engine_label.as_deref(), Some("muse-code"));
    h.restart().await;
    h.put_pull(to_agent(2, "小繆", "二")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("第2輪"), "要接著同一段對話：{}", h.bodies()[1]);
}

#[tokio::test]
async fn _3410_muse_還沒登入_寄件人知道要在那台打哪個指令() {
    let mut h = eh(Some(json!([muse()])), &[("FAKE_ACP_AUTH", "1")], "acp", &[]).await;
    h.put_pull(to_agent(1, "小繆", "一")).await;
    h.wait("登入說明", |h| h.fr.sent().len() == 1).await;
    let said = h.bodies()[0].clone();
    assert!(said.contains("小繆 需要登入") && said.contains("執行 muse login，"), "{said}");
}
