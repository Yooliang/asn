use super::*;

#[tokio::test]
async fn 信還在做的時候_asn_重開_做完以後回覆照常寄回() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_TURN", "never")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "x")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    h.core.flush();
    h.restart().await;
    cx.set_state(|s| {
        let t = s["threads"][0]["turns"].as_array_mut().unwrap().last_mut().unwrap();
        t["status"] = json!("completed");
        t["completedAt"] = json!(9);
        t["items"].as_array_mut().unwrap().push(json!({"type": "agentMessage", "text": "完成了", "phase": "final_answer"}));
    });
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    assert_eq!((h.fr.sent()[0]["body"].as_str(), h.fr.sent()[0]["reply_to"].as_str()), (Some("完成了"), Some(uid(1).as_str())));
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    h.restart().await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    while let Ok(ev) = h.rx.try_recv() {
        h.core.on_engine_event(ev, now()).await;
    }
    assert_eq!(h.fr.sent().len(), 1, "回過的不會再回一次");
}

#[tokio::test]
async fn 等回覆的紀錄壞掉_記一行照常收信_沒有紀錄不出聲() {
    const SAYS: &str = "等 Codex 回覆的信讀不回來";
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_TURN", "never")]);
    let mut h = codex_eh(&cx, &[]).await;
    assert!(!h.log_text().contains(SAYS), "{}", h.log_text());
    std::fs::write(h.work.path().join("codex-outstanding.json"), "{壞").unwrap();
    h.restart().await;
    h.put_pull(to_agent(1, "視窗甲", "x")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    assert!(h.log_text().contains(SAYS), "{}", h.log_text());
}
