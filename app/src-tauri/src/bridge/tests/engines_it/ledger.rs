use super::*;

#[tokio::test]
async fn _5162_群組走帳本_交給通道沒做完就重開_只補那一則_已經回過的不補() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.fr.st.lock().unwrap().dm = super::super::ledger_it::DmFake::switched_on();
    let gate = h.work.path().join("gate-room9");
    room_for(&h, vec![(2, &format!("第二則\n@@GATE {}", gate.display())), (3, "第三則")]);
    h.core.pull_rooms(now()).await;
    h.wait("兩則都交出去了", |h| h.core.log.recent().iter().any(|l| l.contains("handed room=R1 #3"))).await;
    let f = h.work.path().join("pending.json");
    let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    v["pending"].as_array_mut().unwrap().retain(|p| p["room"]["seq"] != json!(3));
    std::fs::write(&f, v.to_string()).unwrap();
    h.restart().await;
    std::fs::write(&gate, "go").unwrap();
    h.core.pull("startup", now()).await;
    h.core.pull_rooms(now()).await;
    let log = h.core.log.recent();
    let handed = |n: u64| log.iter().filter(|l| l.contains(&format!("handed room=R1 #{n} "))).count();
    assert_eq!((handed(2), handed(3)), (1, 0), "{log:?}");
    assert_eq!(room_cursor(&h), 3);
}

#[tokio::test]
async fn _5162_群組走帳本_點名做到一半重開兩次_群組說沒有做完_只說一次() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.fr.st.lock().unwrap().dm = super::super::ledger_it::DmFake::switched_on();
    room_for(&h, vec![(2, "@@SLEEP")]);
    for _ in 0..2 {
        h.core.pull_rooms(now()).await;
        h.wait("交出去了", |h| h.core.log.recent().iter().any(|l| l.contains("handed room=R1 #2"))).await;
        h.restart().await;
    }
    h.core.pull("startup", now()).await;
    h.core.pull("poll", now()).await;
    h.restart().await;
    h.core.pull("startup", now()).await;
    let posts: Vec<String> = h.fr.st.lock().unwrap().room_posts.iter().map(Value::to_string).collect();
    assert_eq!(posts.len(), 1, "{posts:?}");
    assert!(posts[0].contains("收到了，但沒有做完"), "{posts:?}");
}
