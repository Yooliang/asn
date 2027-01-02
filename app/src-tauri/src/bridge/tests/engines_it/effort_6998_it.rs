use super::*;

pub(super) async fn set_effort_blocking(admin: &ByShown, who: &str, level: &str) -> Result<Value, String> {
    let (a, n, l) = (admin.clone(), who.to_string(), level.to_string());
    tokio::task::spawn_blocking(move || a.set_effort(&n, &l)).await.unwrap()
}

fn efforts_file(h: &EH) -> Value {
    std::fs::read_to_string(h.work.path().join(engines::acp_effort::EFFORTS_FILE)).map_or(Value::Null, |t| serde_json::from_str(&t).unwrap())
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
    assert_eq!(set_effort_blocking(&admin, "Grok", "low").await.unwrap_err(), "目前的型號不能調思考強度", "這個型號沒有檔位");
}

#[tokio::test]
async fn _6998_grok_調思考強度_它沒換成就說沒換成_沒列檔位的不能調() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let h = eh(Some(json!([grok.clone()])), &[("FAKE_ACP_MODELS", "grok-4.6"), ("FAKE_ACP_EFFORTS", "grok-4.6=low/high"), ("FAKE_ACP_EFFORT_STUCK", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Grok", |_| true).await;
    assert_eq!(set_effort_blocking(&admin, "Grok", "low").await.unwrap_err(), "思考強度沒有換成，請再試一次");
    assert!(h.log_text().contains(r#"thinking effort low sent, the agent says it is "high""#), "{}", h.log_text());
    assert_eq!(efforts_file(&h), Value::Null, "沒換成就不記");
    let h2 = eh(Some(json!([grok])), &[("FAKE_ACP_MODELS", "grok-4.6")], "acp", &[]).await;
    let admin2 = ByShown(h2.set.acp_admin().unwrap());
    wait_pid(&admin2, "Grok", |_| true).await;
    assert_eq!(set_effort_blocking(&admin2, "Grok", "low").await.unwrap_err(), "目前的型號不能調思考強度");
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
    assert_eq!(v["model_efforts"], json!({ "grok-4.6": ["low", "high", "xhigh"] }), "沒有檔位的型號不列");
    set_model_blocking(&admin, "Grok", "grok-mini").await.unwrap();
    let v = admin.info("Grok").unwrap();
    assert_eq!((v.get("effort"), &v["efforts"]), (None, &json!([])), "空的清單＝這台會換，只是這個型號沒有檔位");
}

#[tokio::test]
async fn _6998_別家走同一個引擎_思考強度那一項叫別的名字_一樣調得動也列得出() {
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
    let r = set_effort_blocking(&admin, "Grok", "low").await.unwrap();
    assert_eq!((&r["effort_saved"], &efforts_file(&h)["models"]), (&json!(true), &json!({ "wid-Grok": "low" })));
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
async fn _6998_記下的那一檔套不回去_照預設跑_記錄寫原因_信照樣處理() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let run = |env: Vec<(&'static str, &'static str)>, saved: &'static str| {
        let grok = grok.clone();
        async move {
            let mut h = eh(Some(json!([grok])), &env, "acp", &[]).await;
            std::fs::write(h.work.path().join(engines::acp_effort::EFFORTS_FILE), saved).unwrap();
            h.restart().await;
            h.put_pull(to_agent(1, "Grok", "一")).await;
            h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
            assert!(h.bodies()[0].contains("強度=high"), "{}", h.bodies()[0]);
            h.log_text()
        }
    };
    let levels = ("FAKE_ACP_EFFORTS", "grok-4.6=low/high");
    let log = run(vec![("FAKE_ACP_MODELS", "grok-4.6"), levels], r#"{"version":1,"models":{"wid-Grok":"max"}}"#).await;
    assert!(log.contains(r#"saved thinking effort max not applied, staying on "high""#), "{log}");
    assert!(!log.contains("thinking effort max refused"), "清單裡沒有的不送出去：{log}");
    let log = run(vec![("FAKE_ACP_MODELS", "grok-4.6"), levels, ("FAKE_ACP_EFFORT_STUCK", "refuse")], r#"{"version":1,"models":{"wid-Grok":"low"}}"#).await;
    assert!(log.contains("thinking effort low refused") && log.contains("saved thinking effort low not applied"), "{log}");
    let log = run(vec![("FAKE_ACP_MODELS", "grok-4.6"), levels], "壞掉的檔").await;
    assert!(log.contains("saved thinking effort unreadable"), "{log}");
}

#[tokio::test]
async fn _6998_換了但記不下來_照實說_不蓋掉較新版本寫的檔() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let h = eh(Some(json!([grok])), &[("FAKE_ACP_MODELS", "grok-4.6"), ("FAKE_ACP_EFFORTS", "grok-4.6=low/high")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Grok", |_| true).await;
    let newer = json!({ "version": 2, "models": {} });
    std::fs::write(h.work.path().join(engines::acp_effort::EFFORTS_FILE), newer.to_string()).unwrap();
    let r = set_effort_blocking(&admin, "Grok", "low").await.unwrap();
    assert_eq!((&r["effort"], &r["effort_saved"]), (&json!("low"), &json!(false)));
    assert_eq!(efforts_file(&h), newer);
    assert!(h.log_text().contains("for this run only, not saved"), "{}", h.log_text());
}

#[tokio::test]
async fn _6998_換到沒有檔位的型號再換回來_記下的那一檔還在() {
    let grok = worker("Grok", "acp", json!({ "roster_engine": "grok" }));
    let h = eh(Some(json!([grok])), &[("FAKE_ACP_MODELS", "grok-4.6,grok-mini"), ("FAKE_ACP_EFFORTS", "grok-4.6=low/high")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, "Grok", |_| true).await;
    set_effort_blocking(&admin, "Grok", "low").await.unwrap();
    set_model_blocking(&admin, "Grok", "grok-mini").await.unwrap();
    assert!(admin.info("Grok").unwrap().get("effort").is_none());
    set_model_blocking(&admin, "Grok", "grok-4.6").await.unwrap();
    assert_eq!(admin.info("Grok").unwrap()["effort"], "low", "它自己會回到預設的 high");
}

#[tokio::test]
async fn _6998_移除夥伴時_記下的思考強度也刪掉() {
    let state = tempfile::tempdir().unwrap();
    std::fs::write(state.path().join("sess-grok1.json"), r#"{"turns":2}"#).unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([grok_base()])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1"), ("FAKE_ACP_MODELS", "grok-4.6"), ("FAKE_ACP_EFFORTS", "grok-4.6=low/high")], "acp", &[]).await;
    let cwd = h.work.path().join("專案");
    std::fs::create_dir_all(&cwd).unwrap();
    let (name, cwd) = ("grok-接手-專案", cwd.display().to_string());
    let row = json!({ "name": name, "session_id": "sess-grok1", "cwd": cwd, "worker_id": "0123456789abcdef0123" });
    std::fs::write(h.work.path().join("acp-adopted.json"), json!({ "version": 1, "adopted": [row] }).to_string()).unwrap();
    h.restart().await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, name, |_| true).await;
    set_effort_blocking(&admin, name, "low").await.unwrap();
    assert_eq!(efforts_file(&h)["models"][adopted_key(&h)], json!("low"));
    remove_blocking(&admin, name).await.unwrap();
    assert_eq!(efforts_file(&h)["models"], json!({}));
}
