use super::*;
use crate::bridge::engines::partner_queue::protocol_and_roster;

fn muse() -> Value {
    let (protocol, roster) = protocol_and_roster("muse");
    let mut w = worker("小繆", protocol, json!({ "roster_engine": roster }));
    for k in ["FAKE_ACP_OPTIONS", "FAKE_ACP_STUCK_OPTION"] {
        w["env_pass"].as_array_mut().unwrap().push(json!(k));
    }
    w
}

const TWO: (&str, &str) = ("FAKE_ACP_OPTIONS", "muse-spark-1.2,muse-ember-1.1");

#[tokio::test]
async fn 電腦上的_muse_收信會回_asn_重開後接回同一段對話_名單寫的是_muse_code() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([muse()])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1"), TWO], "acp", &[]).await;
    h.put_pull(to_agent(1, "小繆", "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("第1輪"), "{}", h.bodies()[0]);
    h.set.refresh_all().await;
    let row = h.set.windows().into_iter().next().expect("名單上要有它");
    assert_eq!((row.engine_label.as_deref(), row.model.as_deref()), (Some("muse-code"), Some("muse-spark-1.2")));
    h.restart().await;
    h.put_pull(to_agent(2, "小繆", "二")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("第2輪"), "要接著同一段對話：{}", h.bodies()[1]);
}

#[tokio::test]
async fn 用設定選項列型號的也能換型號_換完記住_重開照新的() {
    let state = tempfile::tempdir().unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([muse()])), &[("FAKE_ACP_STATE", &st), TWO], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let pid = wait_pid(&admin, "小繆", |_| true).await;
    let r = set_model_blocking(&admin, "小繆", "muse-ember-1.1").await.unwrap();
    assert_eq!((r["pid"].as_u64(), r["restarted"].clone(), r["saved"].clone()), (Some(pid), json!(false), json!(true)));
    h.put_pull(to_agent(1, "小繆", "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("模型=muse-ember-1.1"), "{}", h.bodies()[0]);
    let e = set_model_blocking(&admin, "小繆", "muse-9").await.unwrap_err();
    assert!(e.contains("muse-spark-1.2、muse-ember-1.1"), "{e}");
    h.restart().await;
    h.put_pull(to_agent(2, "小繆", "二")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("模型=muse-ember-1.1"), "重開後照新的：{}", h.bodies()[1]);
}

#[tokio::test]
async fn 它說換了其實沒換_要說失敗_不能記成已換() {
    let h = eh(Some(json!([muse()])), &[TWO, ("FAKE_ACP_STUCK_OPTION", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "小繆", |_| true).await;
    let e = set_model_blocking(&admin, "小繆", "muse-ember-1.1").await.unwrap_err();
    assert!(e.contains("回報用的是 muse-spark-1.2"), "{e}");
    assert_eq!(admin.info("小繆").unwrap()["model"], json!("muse-spark-1.2"));
    assert!(!h.work.path().join(engines::acp_models::MODELS_FILE).exists());
}

#[tokio::test]
async fn 還沒登入時_寄件人會收到要到那台電腦登入() {
    let mut h = eh(Some(json!([muse()])), &[("FAKE_ACP_AUTH", "1")], "acp", &[]).await;
    h.put_pull(to_agent(1, "小繆", "一")).await;
    h.wait("登入說明", |h| h.fr.sent().len() == 1).await;
    let b = h.bodies()[0].clone();
    assert!(b.contains("小繆 需要登入") && b.contains("終端機執行 muse login，用 Meta 帳號登入"), "{b}");
}
