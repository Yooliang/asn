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

async fn muse_effort(admin: &ByShown, level: &str) -> Result<Value, String> {
    let (a, l) = (admin.clone(), level.to_string());
    tokio::task::spawn_blocking(move || a.set_effort("小繆", &l)).await.unwrap()
}

#[tokio::test]
async fn _9231_muse_code_調思考強度_檔位照它自己講的_下一封信就用_重開_asn_還記得() {
    let env = [("FAKE_ACP_MODELS", "muse-spark-1.2,muse-ember-1.1"), ("FAKE_ACP_EFFORTS", "muse-spark-1.2=medium/ultra/max/high,muse-ember-1.1=low/high"), ("FAKE_ACP_EFFORT_ID", "effort")];
    let mut h = eh(Some(json!([muse()])), &env, "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let pid = wait_pid(&admin, "小繆", |p| p > 0).await;
    let done = muse_effort(&admin, "ultra").await.unwrap();
    assert_eq!((&done["effort"], &done["restarted"], &done["effort_saved"]), (&json!("ultra"), &json!(false), &json!(true)));
    let v = admin.info("小繆").unwrap();
    assert_eq!((&v["effort"], &v["efforts"], v["pid"].as_u64()), (&json!("ultra"), &json!(["medium", "high", "max", "ultra"]), Some(pid)));
    h.put_pull(to_agent(1, "小繆", "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("強度=ultra"), "{}", h.bodies()[0]);
    h.restart().await;
    h.put_pull(to_agent(2, "小繆", "二")).await;
    h.wait("回覆2", |h| h.fr.sent().len() == 2).await;
    assert!(h.bodies()[1].contains("強度=ultra"), "{}", h.bodies()[1]);
    let admin = ByShown(h.set.acp_admin().unwrap());
    set_model_blocking(&admin, "小繆", "muse-ember-1.1").await.unwrap();
    let e = muse_effort(&admin, "ultra").await.unwrap_err();
    assert!(e.contains("沒有「ultra」這一檔") && e.contains("low、high"), "{e}");
}

#[tokio::test]
async fn _9231_muse_code_沒換成就照實說_沒講檔位就說不能調() {
    let models = ("FAKE_ACP_MODELS", "muse-spark-1.2");
    let stuck = eh(Some(json!([muse()])), &[models, ("FAKE_ACP_EFFORTS", "muse-spark-1.2=low/high"), ("FAKE_ACP_EFFORT_STUCK", "1")], "acp", &[]).await;
    let quiet = eh(Some(json!([muse()])), &[models], "acp", &[]).await;
    for (h, want) in [(&stuck, "思考強度沒有換成，請再試一次"), (&quiet, "目前的型號不能調思考強度")] {
        let admin = ByShown(h.set.acp_admin().unwrap());
        wait_pid(&admin, "小繆", |p| p > 0).await;
        assert_eq!(muse_effort(&admin, "low").await.unwrap_err(), want);
    }
}
