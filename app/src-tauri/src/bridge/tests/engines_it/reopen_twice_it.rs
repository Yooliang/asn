use super::*;

async fn twice(engine: &str) -> EH {
    let mut h = eh(Some(json!([worker("Gemini", engine, json!({}))])), &[], "acp", &[]).await;
    room_for(&h, vec![(2, "@@SLEEP")]);
    for _ in 0..2 {
        h.core.pull_rooms(now()).await;
        h.wait("交出去了", |h| h.core.log.recent().iter().any(|l| l.contains("handed room=R1 #2"))).await;
        assert!(posts(&h).is_empty(), "第一次重開會自己再交一次，不貼");
        h.restart().await;
    }
    h
}

fn posts(h: &EH) -> Vec<String> {
    h.fr.st.lock().unwrap().room_posts.iter().map(Value::to_string).collect()
}

#[tokio::test]
async fn 群組點名做到一半_重開兩次_群組說沒有做完_只說一次() {
    for engine in ["agy-stream", "acp"] {
        let mut h = twice(engine).await;
        h.core.pull_rooms(now()).await;
        let t = posts(&h);
        assert_eq!(t.len(), 1, "{engine}：{t:?}");
        assert!(t[0].contains("（收發室）群組訊息 #2 Gemini 收到了，但沒有做完：ASN 中途重開了兩次。這一輪可能做了一半，先看一下再重新點名。") && !t[0].contains('@'), "{t:?}");
        h.core.pull_rooms(now()).await;
        h.restart().await;
        h.core.pull_rooms(now()).await;
        assert_eq!(posts(&h).len(), 1, "{engine}：之後拉群組、再重開都不重說");
        assert_eq!(room_cursor(&h), 2);
    }
}

#[tokio::test]
async fn 還沒說出去又重開一次_之後照樣說() {
    let mut h = twice("agy-stream").await;
    h.restart().await;
    assert!(posts(&h).is_empty());
    h.core.pull_rooms(now()).await;
    assert_eq!(posts(&h).len(), 1, "{:?}", posts(&h));
}
