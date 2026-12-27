use super::*;

fn stopped_by_user() -> Value {
    json!({"id": CA, "name": "視窗甲", "cwdName": "proj-a", "updatedAt": 3000, "turns": [{"id": "esc", "status": "interrupted", "startedAt": 5, "completedAt": 9, "items": []}]})
}

fn detail_of(h: &EH) -> Value {
    h.last_roster()["agents"].as_array().unwrap().iter().find(|a| a["engine"] == "codex").cloned().unwrap()["detail"].clone()
}

fn resume(cx: &Cx) {
    let text = Cx::message(&cx.queues()[0]);
    let items = json!([{"type": "userMessage", "content": [{"type": "text", "text": text}]}, {"type": "agentMessage", "text": "補做完了", "phase": "final_answer"}]);
    cx.set_state(|s| {
        let turns = s["threads"][0]["turns"].as_array_mut().unwrap();
        turns.push(json!({"id": "later", "status": "completed", "startedAt": 20, "completedAt": 21, "items": items}));
    });
}

#[tokio::test]
async fn 按過中斷的視窗_名單寫明要送出一句話_送出以後就不寫() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), vec![stopped_by_user()], &[CA], true, false, &[]);
    let mut h = codex_eh(&cx, &[]).await;
    assert_eq!(detail_of(&h), "按過中斷，要在它的視窗送出一句話，才會繼續處理信");
    cx.set_state(|s| s["threads"][0]["turns"].as_array_mut().unwrap().push(json!({"id": "typed", "status": "completed", "startedAt": 20, "completedAt": 21, "items": []})));
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    assert_eq!(detail_of(&h), Value::Null);
}

#[tokio::test]
async fn 信卡在按過中斷的視窗_寄件人只收到一次說明_恢復後回覆照常寄回() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), vec![stopped_by_user()], &[CA], true, false, &[("FAKE_CODEX_HOLD", "1")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "x")).await;
    h.wait("說明", |h| !h.fr.sent().is_empty()).await;
    let s = h.fr.sent()[0].clone();
    assert_eq!(s["body"], "（收發室）視窗甲 還沒開始處理這封信：它的視窗被按過中斷，要有人在那個視窗送出一句話，才會接著處理。信沒有不見，不用再寄一次。");
    assert_eq!(s["reply_to"], uid(1));
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    while let Ok(ev) = h.rx.try_recv() {
        h.core.on_engine_event(ev, now()).await;
    }
    h.core.tick(now() + 3_600_000 * 2).await;
    assert_eq!(h.fr.sent().len(), 1, "同一封只說一次，也不催那個視窗");
    assert_eq!(cx.queues().len(), 1);
    resume(&cx);
    h.wait("回覆", |h| h.fr.sent().len() == 2).await;
    assert_eq!((h.fr.sent()[1]["body"].as_str(), h.fr.sent()[1]["reply_to"].as_str()), (Some("補做完了"), Some(uid(1).as_str())));
}

#[tokio::test]
async fn 正常排隊等前一輪做完_不通知_前一輪後來被中斷才說() {
    let d = tempfile::tempdir().unwrap();
    let busy = json!({"id": CA, "name": "視窗甲", "updatedAt": 3000, "turns": [{"id": "now", "status": "interrupted", "completedAt": null, "items": []}]});
    let cx = codex_fx(d.path(), vec![busy], &[CA], true, false, &[("FAKE_CODEX_HOLD", "1")]);
    let mut h = codex_eh(&cx, &[]).await;
    assert_eq!(detail_of(&h), Value::Null);
    h.put_pull(to_agent(1, "視窗甲", "x")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    while let Ok(ev) = h.rx.try_recv() {
        h.core.on_engine_event(ev, now()).await;
    }
    assert!(h.fr.sent().is_empty());
    h.core.tick(now() + 900_000).await;
    cx.set_state(|s| s["threads"][0]["turns"][0]["completedAt"] = json!(9));
    h.wait("說明", |h| !h.fr.sent().is_empty()).await;
    assert!(h.bodies()[0].contains("被按過中斷"), "等超過十分鐘才被中斷也要說");
}

#[tokio::test]
async fn 群組點名卡在按過中斷的視窗_群組說一次_很久以後恢復也貼得回群組() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), vec![stopped_by_user()], &[CA], true, false, &[("FAKE_CODEX_HOLD", "1")]);
    let mut h = codex_eh(&cx, &[]).await;
    let msg = json!({"seq": 2, "from": "W~W-政策", "from_name": "政策", "trust": "member", "body": "請看", "mentions": [], "at": "t", "forMe": {"視窗甲": true}});
    h.fr.st.lock().unwrap().rooms = vec![json!({"id": "R1", "name": "專案群", "last_seq": 2, "mine": [{"member": "W~視窗甲", "read_seq": 1}], "messages": [msg]})];
    h.core.pull_rooms(now()).await;
    let posts = |h: &EH| h.fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].as_str().unwrap_or("").to_string()).collect::<Vec<_>>();
    h.wait("群組說明", |h| !posts(h).is_empty()).await;
    assert_eq!(posts(&h), ["（收發室）群組訊息 #2 還排著，視窗甲 還沒開始處理：它的視窗被按過中斷，要有人在那個視窗送出一句話，才會接著處理。不用重新點名。"]);
    h.core.tick(now() + 3_600_000 * 2).await;
    resume(&cx);
    h.wait("貼回群組", |h| posts(h).len() == 2).await;
    assert_eq!(posts(&h)[1], "補做完了");
}

#[tokio::test]
async fn 信還排著視窗就關掉_寄件人收到說明_再打開做完照常寄回() {
    let d = tempfile::tempdir().unwrap();
    let idle = json!({"id": CA, "name": "視窗甲", "updatedAt": 3000});
    let cx = codex_fx(d.path(), vec![idle], &[CA], true, false, &[("FAKE_CODEX_HOLD", "1"), ("IRORI_CODEX_DRAIN_WARN_MS", "300")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "x")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    let home = &cx.env.iter().find(|(k, _)| k == "CODEX_HOME").unwrap().1;
    std::fs::remove_file(std::path::Path::new(home).join("thread-writer-locks").join(format!("{CA}.lock"))).unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(h.rx.try_recv().is_err(), "剛關掉先等一下：換模型、換班會關掉馬上再開");
    h.wait("說明", |h| !h.fr.sent().is_empty()).await;
    assert_eq!(h.fr.sent()[0]["body"], "（收發室）視窗甲 還沒開始處理這封信：它的視窗關掉了，下次打開時才會接著處理。信沒有不見，不用再寄一次。");
    resume(&cx);
    h.wait("回覆", |h| h.fr.sent().len() == 2).await;
    assert_eq!(h.fr.sent()[1]["body"], "補做完了");
}

#[tokio::test]
async fn 兩邊都停著時_對方寄來的說明不再回一封說明() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), vec![stopped_by_user()], &[CA], true, false, &[("FAKE_CODEX_HOLD", "1")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "（收發室）視窗乙 還沒開始處理這封信：它的視窗關掉了，下次打開時才會接著處理。信沒有不見，不用再寄一次。")).await;
    h.wait("停著", |h| h.core.log.has("mail held by")).await;
    assert!(h.fr.sent().is_empty());
}
