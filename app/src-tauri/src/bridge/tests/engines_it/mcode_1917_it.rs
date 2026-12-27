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
    assert!(asks(&mut h, 2, "two").await.contains("用的是 minimax/MiniMax-M4 權限=default 接回=1 強度=low"));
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
async fn mcode_1917_開對話時核對權限設定_改不過來就不開() {
    let mut h = eh(Some(json!([mini()])), &[("FAKE_MCODE", "open")], "acp", &[]).await;
    assert!(asks(&mut h, 1, "one").await.contains("權限=default"));
    let mut h = eh(Some(json!([mini()])), &[("FAKE_MCODE", "stuck-open")], "acp", &[]).await;
    let got = asks(&mut h, 1, "one").await;
    assert!(got.contains("改不過來，所以沒有讓它開始") && !got.contains("用的是"), "{got}");
}

#[tokio::test]
async fn mcode_1917_讀不到權限設定_不讓它開始() {
    let mut h = eh(Some(json!([mini()])), &[("FAKE_MCODE", "renamed")], "acp", &[]).await;
    let got = asks(&mut h, 1, "one").await;
    assert!(got.contains("讀不到它的權限設定") && !got.contains("用的是"), "{got}");
}

#[tokio::test]
async fn mcode_1917_換型號後再核對一次權限設定() {
    let mut h = eh(Some(json!([mini()])), &[("FAKE_MCODE", "flips")], "acp", &[]).await;
    asks(&mut h, 1, "one").await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    set_model_blocking(&admin, "小迷", "MiniMax-M3-thinking").await.unwrap();
    assert!(asks(&mut h, 2, "two").await.contains("用的是 minimax/MiniMax-M3#thinking 權限=default"));
}

#[tokio::test]
async fn mcode_1917_套用記下的型號後核對沒過_寄件人看得到原因() {
    let mut h = eh(Some(json!([mini()])), &[("FAKE_MCODE", "flips-stuck")], "acp", &[]).await;
    std::fs::write(h.work.path().join(engines::acp_models::MODELS_FILE), r#"{"version":1,"models":{"wid-小迷":"MiniMax-M3-thinking"}}"#).unwrap();
    h.restart().await;
    let got = asks(&mut h, 1, "one").await;
    assert!(got.contains("改不過來，所以沒有讓它開始") && !got.contains("用的是"), "{got}");
}

#[tokio::test]
async fn mcode_1917_接回時沒帶權限設定_改一次確認過就照常接回() {
    let mut h = eh(Some(json!([mini()])), &[("FAKE_MCODE", "bare-load")], "acp", &[]).await;
    asks(&mut h, 1, "one").await;
    h.restart().await;
    let got = asks(&mut h, 2, "two").await;
    assert!(got.contains("權限=default 接回=1"), "{got}");
}

#[tokio::test]
async fn mcode_1917_權限設定中途變了就停_閒著時變的下一封信前核對() {
    let mut h = eh(Some(json!([mini()])), &[], "acp", &[]).await;
    let got = asks(&mut h, 1, "做到一半改設定").await;
    assert!(got.contains("做到一半改了權限設定"), "{got}");
    assert!(asks(&mut h, 2, "改設定").await.contains("先答"));
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(asks(&mut h, 3, "three").await.contains("權限=default"));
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
