use super::*;

const OWNER_WINDOW: &str = "u:3cda66252c34";

fn owner_types(n: u32, line: &str) -> Value {
    mail(n, json!({ "trust": "owner", "from_node": "W", "from_agent": OWNER_WINDOW, "sender_display": "擁有者", "body": line, "to_agent": "Gemini", "expects_reply": false }))
}

fn answers(h: &EH, n: u32) -> Vec<String> {
    h.fr.sent().iter().filter(|s| s["reply_to"] == uid(n).as_str()).map(|s| s["body"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn _1917_本人對背景的_gemini_打斜線指令_不當一般文字送_回一句原因_再拉到同一封不重做() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let d = h.work.path().to_path_buf();
    let ops = crate::bridge::partner_ops::PartnerOps::system(h.core.relay.clone(), h.core.log.clone(), d.clone(), d.join("handoff"), h.sessions.path().to_path_buf(), h.core.cfg.status_dir.clone(), h.home.path(), "T-收發室".into(), Arc::new(|| 0));
    h.core.set_partner_ops(ops);
    h.core.refresh_roster(now()).await;
    h.put_pull(owner_types(1, "/compact")).await;
    h.wait("回一句原因", |h| h.fr.acked().contains(&uid(1))).await;
    let said = answers(&h, 1);
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(said[0].starts_with("沒執行 /compact：它在背景跑"), "{said:?}");
    h.put_pull(owner_types(1, "/compact")).await;
    h.put_pull(to_agent(2, "Gemini", "第一句")).await;
    h.wait("一般的信照常送", |h| !answers(h, 2).is_empty()).await;
    assert!(answers(&h, 2)[0].contains("第1輪"), "前面那句指令沒有送進對話：{:?}", answers(&h, 2));
    assert_eq!(answers(&h, 1).len(), 1);
}
