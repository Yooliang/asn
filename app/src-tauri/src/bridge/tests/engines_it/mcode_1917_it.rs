use super::*;

fn mini() -> Value {
    worker("小迷", "acp", json!({"args": [fake("fake-mcode.mjs"), "acp"], "roster_engine": "minimax", "env_pass": ["FAKE_MCODE"]}))
}

async fn asks(h: &mut EH, n: u32, words: &str) -> String {
    h.put_pull(to_agent(n, "小迷", words)).await;
    h.wait("回信", |h| h.fr.sent().len() == n as usize).await;
    h.bodies()[n as usize - 1].clone()
}

#[tokio::test]
async fn mcode_1917_換得了型號_名單只寫型號_送出去是它自己的代號() {
    let mut h = eh(Some(json!([mini()])), &[], "acp", &[]).await;
    assert!(asks(&mut h, 1, "one").await.contains("用的是 custom_provider:fake/fake-1"));
    let admin = ByShown(h.set.acp_admin().unwrap());
    assert_eq!(admin.info("小迷").unwrap()["model"], json!("fake-1"));
    set_model_blocking(&admin, "小迷", "MiniMax-M3-thinking").await.unwrap();
    assert!(asks(&mut h, 2, "two").await.contains("用的是 minimax/MiniMax-M3#thinking"));
    assert_eq!(admin.info("小迷").unwrap()["model"], json!("MiniMax-M3-thinking"));
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    let row = h.last_roster()["agents"][0].clone();
    assert_eq!((row["engine"].clone(), row["context_used"].clone(), row["context_limit"].clone()), (json!("minimax"), json!(1254), json!(512000)), "用了多少照它回報的：{row}");
    assert!(set_model_blocking(&admin, "小迷", "MiniMax-M9").await.is_err(), "它沒列的不能換");
}

#[tokio::test]
async fn mcode_1917_調得了思考強度_重開後還記得_型號沒有檔位就說不能調() {
    let mut h = eh(Some(json!([mini()])), &[], "acp", &[]).await;
    assert!(asks(&mut h, 1, "one").await.contains("強度=無"));
    let admin = ByShown(h.set.acp_admin().unwrap());
    let set = grok_effort_6998_it::set_effort_blocking;
    assert_eq!(set(&admin, "小迷", "low").await.unwrap_err(), engines::acp_effort::NO_EFFORT);
    set_model_blocking(&admin, "小迷", "MiniMax-M4").await.unwrap();
    assert_eq!(admin.info("小迷").unwrap()["efforts"], json!(["low", "medium", "high", "xhigh", "max"]));
    assert_eq!(set(&admin, "小迷", "low").await.unwrap()["effort"], json!("low"));
    h.restart().await;
    assert!(asks(&mut h, 2, "two").await.contains("用的是 minimax/MiniMax-M4 接回=1 強度=low"));
}

#[tokio::test]
async fn mcode_1917_它反問時把問題寄回來_不替人選_也不寄空白() {
    let mut h = eh(Some(json!([mini()])), &[], "acp", &[]).await;
    let got = asks(&mut h, 1, "questionnaire").await;
    assert!(got.contains("要哪個？\n1. 甲\n2. 乙"), "{got}");
    assert!(!got.contains("被擋") && !got.contains("拒絕"), "反問不是被政策擋下：{got}");
}

#[tokio::test]
async fn mcode_1917_要改工作資料夾外的檔會被擋_執行指令照放行() {
    let mut h = eh(Some(json!([mini()])), &[], "acp", &[]).await;
    assert!(asks(&mut h, 1, "permission_write").await.contains("permission_write=deny"));
    assert!(asks(&mut h, 2, "questionnaire").await.contains("要哪個？"), "擋過一次之後照常");
    assert!(asks(&mut h, 3, "permission_execute").await.contains("permission_execute=allow"));
}

#[tokio::test]
async fn mcode_1917_重開後接回同一段對話() {
    let mut h = eh(Some(json!([mini()])), &[], "acp", &[]).await;
    asks(&mut h, 1, "one").await;
    h.restart().await;
    let got = asks(&mut h, 2, "two").await;
    assert!(got.contains("接回=1"), "{got}");
}

#[tokio::test]
async fn mcode_1917_沒登入的兩種說法_都回要登入_mcode() {
    let mut h = eh(Some(json!([mini()])), &[("FAKE_MCODE", "logged-out")], "acp", &[]).await;
    let got = asks(&mut h, 1, "one").await;
    assert!(got.contains("小迷 需要登入") && got.contains("執行 mcode login"), "{got}");
    let mut h = eh(Some(json!([mini()])), &[], "acp", &[]).await;
    let got = asks(&mut h, 1, "換型號沒登入").await;
    assert!(got.contains("小迷 需要登入") && got.contains("執行 mcode login"), "{got}");
}

#[tokio::test]
async fn mcode_1917_子代理做得比沒動靜的上限久_有在做就不中止_真的沒動才中止() {
    let mut one = mini();
    one["turn_timeout_ms"] = json!(1200);
    let mut h = eh(Some(json!([one])), &[], "acp", &[]).await;
    let got = asks(&mut h, 1, "子代理做很久").await;
    assert!(got.contains("子代理做完了"), "主對話三秒沒有動靜，但子代理有在做：{got}");
    let got = asks(&mut h, 2, "子代理做很久 卡住").await;
    assert!(got.contains("太久沒有動靜"), "{got}");
}

#[tokio::test]
async fn mcode_1917_帳本開著_換班時留著的信還沒回就重開_帳本不算做完_重開後照樣回_只回一次() {
    const SEAT: &str = "n:W/小迷";
    let mut h = eh(Some(json!([mini()])), &[], "acp", &[]).await;
    h.fr.pair(&[(SEAT, "小迷")]);
    h.core.pull("startup", now()).await;
    h.set.acp_admin().unwrap().hold_mail(&engines::acp_config::WorkerKey::new("wid-小迷").unwrap(), true);
    h.fr.say_to(SEAT, 1, super::super::ledger_it::letter(1, json!({ "to_agent": "小迷", "body": "one" })));
    h.core.pull("poll", now()).await;
    let handed = std::time::Instant::now();
    h.wait("引擎有話說也都收了", |_| handed.elapsed().as_millis() > 500).await;
    let steps = |h: &EH, step: &str| std::fs::read_to_string(h.work.path().join("ledger-home/ledger/rooms/dm-00000000000000000001.ledger.jsonl")).unwrap_or_default().lines().filter(|l| l.contains(&format!("\"{step}\""))).count();
    assert_eq!((h.fr.sent().len(), steps(&h, "claimed"), steps(&h, "done")), (0, 1, 0), "{:?}", h.core.log.recent());
    std::fs::remove_file(h.work.path().join("pending.json")).unwrap();
    h.restart().await;
    h.core.pull("startup", now()).await;
    h.core.pull("poll", now()).await;
    h.wait("重開後回信", |h| h.fr.sent().len() == 1).await;
    h.wait("這時才算做完", |h| steps(h, "done") == 1).await;
    h.core.pull("poll", now()).await;
    let again = std::time::Instant::now();
    h.wait("不再回一次", |_| again.elapsed().as_millis() > 500).await;
    assert_eq!(h.fr.sent().len(), 1);
}
