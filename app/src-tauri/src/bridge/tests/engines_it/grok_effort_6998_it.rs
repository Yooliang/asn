use super::*;

pub(super) async fn set_effort_blocking(admin: &ByShown, who: &str, level: &str) -> Result<Value, String> {
    let (a, n, l) = (admin.clone(), who.to_string(), level.to_string());
    tokio::task::spawn_blocking(move || a.set_effort(&n, &l)).await.unwrap()
}

async fn wait_effort(admin: &ByShown, want: Value) {
    let now = || admin.info("Grok").unwrap()["effort"].clone();
    for _ in 0..200 {
        if now() == want {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(now(), want, "十秒內沒有變成記下的那一檔");
}

#[tokio::test]
async fn _6998_grok_調思考強度_不重開_下一輪就生效_換型號後照它說的為準() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let mut h = eh(Some(json!([grok])), &[("FAKE_ACP_MODELS", "grok-4.6,grok-4.5,grok-mini"), ("FAKE_ACP_EFFORTS", "grok-4.6=low/xhigh/high,grok-4.5=low/high")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let pid = wait_pid(&admin, "Grok", |_| true).await;
    let r = set_effort_blocking(&admin, "Grok", "xhigh").await.unwrap();
    assert_eq!((&r["effort"], &r["restarted"], r["pid"].as_u64()), (&json!("xhigh"), &json!(false), Some(pid)));
    h.put_pull(to_agent(1, "Grok", "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    assert!(h.bodies()[0].contains("模型=grok-4.6 強度=xhigh"), "{}", h.bodies()[0]);
    assert_eq!(wait_pid(&admin, "Grok", |_| true).await, pid, "沒有重開");
    set_model_blocking(&admin, "Grok", "grok-4.5").await.unwrap();
    let e = set_effort_blocking(&admin, "Grok", "xhigh").await.unwrap_err();
    assert!(e.contains("沒有「xhigh」這一檔") && e.contains("low、high"), "換型號後檔位跟著換：{e}");
    set_effort_blocking(&admin, "Grok", "low").await.unwrap();
    set_model_blocking(&admin, "Grok", "grok-mini").await.unwrap();
    assert_eq!(set_effort_blocking(&admin, "Grok", "low").await.unwrap_err(), engines::acp_effort::no_effort(), "這個型號沒有檔位");
}

#[tokio::test]
async fn _6998_grok_調思考強度_它沒換成就說沒換成_沒列檔位的不能調() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let h = eh(Some(json!([grok.clone()])), &[("FAKE_ACP_MODELS", "grok-4.6"), ("FAKE_ACP_EFFORTS", "grok-4.6=low/high"), ("FAKE_ACP_EFFORT_STUCK", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Grok", |_| true).await;
    assert!(set_effort_blocking(&admin, "Grok", "low").await.unwrap_err().contains("沒有換成"));
    assert!(h.log_text().contains("reasoning effort low set, but the worker now says high"), "{}", h.log_text());
    let h2 = eh(Some(json!([grok])), &[("FAKE_ACP_MODELS", "grok-4.6")], "acp", &[]).await;
    let admin2 = ByShown(h2.set.acp_admin().unwrap());
    wait_pid(&admin2, "Grok", |_| true).await;
    assert_eq!(set_effort_blocking(&admin2, "Grok", "low").await.unwrap_err(), engines::acp_effort::no_effort());
}

#[tokio::test]
async fn 記下的型號沒套用成_名單寫它實際在用的那個() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let mut h = eh(Some(json!([grok])), &[("FAKE_ACP_MODELS", "grok-4.7,grok-4.6")], "acp", &[]).await;
    std::fs::write(h.work.path().join(engines::acp_models::MODELS_FILE), r#"{"version":1,"models":{"wid-Grok":"grok-0"}}"#).unwrap();
    h.restart().await;
    h.put_pull(to_agent(1, "Grok", "一")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    h.set.refresh_all().await;
    assert_eq!(h.set.windows().pop().and_then(|w| w.model.clone()).as_deref(), Some("grok-4.7"));
}

#[tokio::test]
async fn _6998_grok_的詳情_帶目前這一檔與可以選的_型號沒有檔位就都不帶() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let h = eh(Some(json!([grok])), &[("FAKE_ACP_MODELS", "grok-4.6,grok-mini"), ("FAKE_ACP_EFFORTS", "grok-4.6=xhigh/high/low")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Grok", |_| true).await;
    set_effort_blocking(&admin, "Grok", "xhigh").await.unwrap();
    let v = admin.info("Grok").unwrap();
    assert_eq!((&v["effort"], &v["efforts"]), (&json!("xhigh"), &json!(["low", "high", "xhigh"])));
    set_model_blocking(&admin, "Grok", "grok-mini").await.unwrap();
    let v = admin.info("Grok").unwrap();
    assert!(v.get("effort").is_none() && v.get("efforts").is_none(), "{v}");
}

#[tokio::test]
async fn _1917_別家走同一個引擎_思考強度那一項叫別的名字_一樣調得動也列得出() {
    let mini = worker("小米", "acp", json!({ "roster_engine": "minimax" }));
    let h = eh(Some(json!([mini])), &[("FAKE_ACP_MODELS", "m-3"), ("FAKE_ACP_EFFORTS", "m-3=low/high"), ("FAKE_ACP_EFFORT_ID", "thinking")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "小米", |_| true).await;
    assert_eq!(set_effort_blocking(&admin, "小米", "low").await.unwrap()["effort"], "low");
    let v = admin.info("小米").unwrap();
    assert_eq!((&v["effort"], &v["efforts"]), (&json!("low"), &json!(["low", "high"])));
}

#[tokio::test]
async fn _6998_調好的思考強度記得_開新對話_重開程式_重開_asn_都還是那一檔_型號沒有這一檔就照預設() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let mut h = eh(Some(json!([grok])), &[("FAKE_ACP_MODELS", "grok-4.6,grok-mini"), ("FAKE_ACP_EFFORTS", "grok-4.6=low/xhigh/high")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let pid = wait_pid(&admin, "Grok", |p| p > 0).await;
    wait_effort(&admin, json!("high")).await;
    set_effort_blocking(&admin, "Grok", "low").await.unwrap();
    let a = admin.clone();
    tokio::task::spawn_blocking(move || a.new_chat("Grok", "")).await.unwrap().unwrap();
    let pid = wait_pid(&admin, "Grok", move |p| p > 0 && p != pid).await;
    wait_effort(&admin, json!("low")).await;
    admin.restart("Grok").unwrap();
    wait_pid(&admin, "Grok", move |p| p > 0 && p != pid).await;
    wait_effort(&admin, json!("low")).await;
    h.restart().await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let pid = wait_pid(&admin, "Grok", |p| p > 0).await;
    wait_effort(&admin, json!("low")).await;
    set_model_blocking(&admin, "Grok", "grok-mini").await.unwrap();
    admin.restart("Grok").unwrap();
    wait_pid(&admin, "Grok", move |p| p > 0 && p != pid).await;
    wait_effort(&admin, Value::Null).await;
}

#[tokio::test]
async fn _6998_換去沒有這一檔的型號再換回來_還是調好的那一檔() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let h = eh(Some(json!([grok])), &[("FAKE_ACP_MODELS", "grok-4.6,grok-4.5"), ("FAKE_ACP_EFFORTS", "grok-4.6=low/xhigh/high,grok-4.5=max")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Grok", |p| p > 0).await;
    set_effort_blocking(&admin, "Grok", "low").await.unwrap();
    set_model_blocking(&admin, "Grok", "grok-4.5").await.unwrap();
    assert_eq!(admin.info("Grok").unwrap()["effort"], "max");
    assert!(h.log_text().contains("saved reasoning effort low not applied"), "{}", h.log_text());
    set_model_blocking(&admin, "Grok", "grok-4.6").await.unwrap();
    assert_eq!(admin.info("Grok").unwrap()["effort"], "low");
}
