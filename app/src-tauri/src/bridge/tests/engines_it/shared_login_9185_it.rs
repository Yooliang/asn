use super::*;
use crate::bridge::login_alert::LOGIN_GAP_MS;

const GAP: u64 = LOGIN_GAP_MS + 1;

fn grok(shown: &str) -> Value {
    worker(shown, "acp", json!({ "roster_engine": "grok" }))
}

impl EH {
    async fn try_mail(&mut self, n: u32, shown: &str, text: &str, back: &str) {
        self.put_pull(to_agent(n, shown, text)).await;
        self.wait(back, |h| h.fr.sent().iter().any(|s| s["reply_to"] == uid(n).as_str() && s["body"].as_str().unwrap().contains(back))).await;
        self.see().await;
    }
    async fn see(&mut self) {
        self.set.refresh_all().await;
        self.core.refresh_roster(now()).await;
    }
    async fn told(&mut self, at: u64) -> Vec<String> {
        self.core.login_notice_tick(at).await;
        self.fr.wait_notices().iter().map(|n| format!("{} {} {}", n["window"].as_str().unwrap(), n["tool"].as_str().unwrap(), n["detail"].as_str().unwrap())).collect()
    }
}

#[tokio::test]
async fn _9185_同一家共用登入_失效只通知一次_寫幾位_好了再失效才又說_別家各說各的() {
    let t = now();
    let mut h = eh(Some(json!([worker("小吉", "agy-stream", json!({})), worker("小米", "agy-stream", json!({})), grok("小葛")])), &[], "acp", &[]).await;
    assert!(h.told(t).await.is_empty());
    h.try_mail(1, "小米", "@@AUTH", "需要登入").await;
    assert_eq!(h.told(t).await, ["小米 gemini 2"]);
    let sent = h.fr.wait_notices().remove(0);
    assert_eq!(sent["kind"], "login");
    assert!(!sent.to_string().contains("not logged"), "錯誤原文不往外送：{sent}");

    h.try_mail(2, "小吉", "@@AUTH", "需要登入").await;
    assert_eq!(h.told(t + 3 * GAP).await.len(), 1, "同一家第二位也失效，是同一件事");
    h.try_mail(3, "小葛", "@@GROK_LOST", "需要登入").await;
    assert_eq!(h.told(t + 3 * GAP).await[1..], ["小葛 grok 1"]);

    h.try_mail(4, "小吉", "好了", "收到：好了").await;
    assert_eq!(h.told(t + 4 * GAP).await.len(), 2, "小吉好了就是登入好了，小米只是還沒再試");
    h.try_mail(5, "小吉", "@@AUTH", "需要登入").await;
    assert_eq!(h.told(t + 5 * GAP).await[2..], ["小吉 gemini 2"]);
}

#[tokio::test]
async fn _9185_帶是哪一位_重開_asn_還是失效_不再寄一次() {
    let t = now();
    let mut h = eh(Some(json!([worker("小吉", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.try_mail(1, "小吉", "@@AUTH", "需要登入").await;
    assert_eq!(h.told(t).await.len(), 1);
    let who = h.last_roster()["agents"][0]["partner_id"].clone();
    assert!(who.is_string());
    assert_eq!(h.fr.wait_notices()[0]["partner_id"], who, "按鈕帶去那一位");
    h.restart().await;
    h.try_mail(2, "小吉", "@@AUTH", "需要登入").await;
    assert_eq!(h.told(t + GAP).await.len(), 1);
}

#[tokio::test]
async fn _9185_grok_換登入時剛好斷網_不當成登入失效_寄信的人看得懂() {
    let t = now();
    let mut h = eh(Some(json!([grok("小葛")])), &[], "acp", &[]).await;
    h.try_mail(1, "小葛", "@@GROK_BLIP", "連不上登入伺服器，不是登入失效").await;
    assert_eq!(h.last_roster()["agents"][0]["status"], "idle");
    assert!(h.told(t).await.is_empty());
    h.try_mail(2, "小葛", "@@GROK_LOST", "需要登入").await;
    assert_eq!(h.last_roster()["agents"][0]["status"], "login-required");
    assert_eq!(h.told(t).await, ["小葛 grok 1"]);
}

#[tokio::test]
async fn _9185_grok_換登入時斷網_原本的對話留著接著用() {
    let state = tempfile::tempdir().unwrap();
    let mut h = eh(Some(json!([grok("小葛")])), &[("FAKE_ACP_STATE", &state.path().display().to_string()), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    h.try_mail(1, "小葛", "先聊一句", "第1輪").await;
    let talk = session_of(&h, "wid-小葛");
    h.try_mail(2, "小葛", "@@GROK_BLIP", "連不上登入伺服器").await;
    assert_eq!(session_of(&h, "wid-小葛"), talk);
    assert_eq!(std::fs::read_dir(state.path()).unwrap().count(), 1, "沒有另外開新對話");
    h.try_mail(3, "小葛", "接著做", "第2輪").await;
}

#[tokio::test]
async fn _9185_codex_登出後兩個視窗都要登入_只寄一封_登回來就好了() {
    let t = now();
    let d = tempfile::tempdir().unwrap();
    let threads = vec![json!({"id": CA, "name": "視窗甲", "cwdName": "proj-a", "updatedAt": 3000}), json!({"id": CB, "name": "視窗乙", "cwdName": "proj-b", "updatedAt": 2000})];
    let cx = codex_fx(d.path(), threads, &[CA, CB], false, false, &[]);
    let mut h = codex_eh(&cx, &[]).await;
    assert_eq!(h.told(t).await, ["視窗甲 codex 2"]);
    cx.set_state(|s| s["login"] = json!(true));
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    h.see().await;
    assert_eq!(h.told(t + 2 * GAP).await.len(), 1);
    cx.set_state(|s| s["login"] = json!(false));
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    h.see().await;
    assert_eq!(h.told(t + 2 * GAP + 1).await.len(), 2);
}
