use super::*;
use crate::bridge::partner_ops::{OpsDirs, OpsEnv, PartnerOps};
use crate::launch::config::LaunchConfig;
use crate::launch::switch::{Os, Plan, Timing};

struct Env;

impl OpsEnv for Env {
    fn os(&self) -> &dyn Os { &crate::launch::switch::RealOs }
    fn allow_remote(&self) -> bool { true }
    fn launch(&self, _plan: &Plan) -> Result<(), String> { Err("不開視窗".into()) }
    fn now_ms(&self) -> u64 { now() }
    fn timing(&self) -> Timing { Timing { close_grace_ms: 0, gone_wait_ms: 0, appear_wait_ms: 0, poll_ms: 1 } }
    fn mod_wait_ms(&self) -> u64 { 1_000 }
    fn mod_probe_ms(&self) -> u64 { 40 }
    fn launch_config(&self) -> Result<LaunchConfig, String> { Err("沒有啟動設定".into()) }
    fn tell(&self, _name: &str, _text: &str) -> Result<(), String> { Ok(()) }
    fn progress(&self, _op_id: &str, _detail: &str) -> Result<(), String> { Ok(()) }
    fn handoff_wait_ms(&self) -> u64 { 0 }
    fn handoff_poll_ms(&self) -> u64 { 1 }
}

async fn background() -> EH {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let dirs = OpsDirs { sessions: h.sessions.path().into(), status: h.core.cfg.status_dir.clone(), control: h.work.path().join("control"), projects: h.work.path().join("projects").into() };
    let ops = PartnerOps::new(h.core.relay.clone(), h.core.log.clone(), h.work.path().join("handoff"), Arc::new(Env), dirs, Arc::new(|_, _| false));
    h.core.set_partner_ops(ops);
    h
}

fn owner(n: u32, body: &str) -> Value {
    let mut m = to_agent(n, "Gemini", body);
    for (k, v) in [("trust", "owner"), ("from_agent", "u:3cda66252c34"), ("sender_display", "擁有者")] {
        m[k] = json!(v);
    }
    m
}

fn bodies(h: &EH) -> Vec<String> {
    h.fr.sent().iter().map(|m| m["body"].as_str().unwrap_or_default().to_string()).collect()
}

#[tokio::test]
async fn _1918_背景夥伴_本人打斜線指令_收發室處理_不當文字送進去_也不說沒有外掛() {
    let mut h = background().await;
    h.put_pull(owner(1, "/compact")).await;
    h.wait("擋下的說明", |h| h.fr.acked().contains(&uid(1))).await;
    let said = bodies(&h);
    assert!(said.len() == 1 && said[0].starts_with("沒執行 /compact：它在背景跑"), "{said:?}");
    h.put_pull(owner(2, "/stop")).await;
    h.wait("停下的結果", |h| h.fr.acked().contains(&uid(2))).await;
    assert_eq!(bodies(&h).len(), 2, "{:?}", bodies(&h));
    assert!(bodies(&h)[1].starts_with("沒執行 /stop："), "閒著的停不了：{:?}", bodies(&h));
}

#[tokio::test]
async fn _1918_背景夥伴_不是本人打的斜線_照舊當文字送() {
    let mut h = background().await;
    h.put_pull(to_agent(1, "Gemini", "/compact")).await;
    h.wait("夥伴自己的回覆", |h| !h.fr.sent().is_empty()).await;
    assert!(!bodies(&h)[0].contains("它在背景跑"), "{:?}", bodies(&h));
}

#[tokio::test]
async fn _1918_背景夥伴_斜線指令的結果寄回原來的房間() {
    let mut h = background().await;
    h.fr.pair(&[("n:T/Gemini", "Gemini")]);
    h.core.pull("startup", now()).await;
    h.fr.say_to("n:T/Gemini", 1, crate::bridge::tests::ledger_it::letter(1, json!({ "to_agent": "Gemini", "trust": "owner", "from_agent": "u:3cda66252c34", "sender_display": "擁有者", "body": "/compact" })));
    h.core.pull("test", now()).await;
    let sent = |h: &EH| h.fr.st.lock().unwrap().dm.posts.clone();
    h.wait("寄進房間的說明", |h| !sent(h).is_empty()).await;
    assert_eq!((&sent(&h)[0]["reply_to"], &sent(&h)[0]["from_agent"]), (&json!(1), &json!("Gemini")));
    assert!(h.fr.st.lock().unwrap().sent.is_empty(), "不走舊的寄法");
}
