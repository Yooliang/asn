use super::effort_6998_it::set_effort_blocking;
use super::*;

fn mini() -> Value {
    worker("小米", "acp", json!({ "args": [fake("fake-mcode.mjs"), "acp"], "roster_engine": "minimax" }))
}

async fn says(h: &mut EH, n: u32) -> String {
    h.put_pull(to_agent(n, "小米", "你好")).await;
    h.wait("回信", |h| h.fr.sent().len() == n as usize).await;
    h.bodies()[n as usize - 1].clone()
}

#[tokio::test]
async fn _9227_真的_mcode_的回答_換型號換強度都真的換成_詳情說的是實際的_重開後記得() {
    let mut h = eh(Some(json!([mini()])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    assert!(says(&mut h, 1).await.contains("模型=minimax/MiniMax-M3.1-Flash 強度=high"));
    set_model_blocking(&admin, "小米", "MiniMax-M4").await.unwrap();
    assert_eq!(set_effort_blocking(&admin, "小米", "low").await.unwrap()["effort"], "low");
    let v = admin.info("小米").unwrap();
    assert_eq!((&v["model"], &v["effort"], &v["efforts"]), (&json!("MiniMax-M4"), &json!("low"), &json!(["low", "medium", "high", "xhigh", "max"])));
    assert!(says(&mut h, 2).await.contains("模型=minimax/MiniMax-M4 強度=low"));
    h.restart().await;
    assert!(says(&mut h, 3).await.contains("模型=minimax/MiniMax-M4 強度=low"), "重開後照記下的");
}

#[tokio::test]
async fn _9227_mcode_不能調的型號就說不能調_沒列的型號和檔位都不收() {
    let mut h = eh(Some(json!([mini()])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    says(&mut h, 1).await;
    assert!(set_effort_blocking(&admin, "小米", "ultra").await.unwrap_err().contains("沒有「ultra」這一檔"));
    assert!(set_model_blocking(&admin, "小米", "MiniMax-M9").await.is_err());
    set_model_blocking(&admin, "小米", "MiniMax-M3-none-thinking").await.unwrap();
    assert_eq!(set_effort_blocking(&admin, "小米", "low").await.unwrap_err(), "目前的型號不能調思考強度");
    let v = admin.info("小米").unwrap();
    assert_eq!((&v["model"], v.get("effort"), &v["efforts"]), (&json!("MiniMax-M3-none-thinking"), None, &json!([])));
}
