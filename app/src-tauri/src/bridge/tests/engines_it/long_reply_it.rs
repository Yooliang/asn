use super::*;

fn long() -> String {
    (0..2000).map(|i| format!("第 {i} 行的內容。\n")).collect()
}

fn check(bodies: &[String]) {
    assert_eq!(bodies.len(), 2, "{:?}", bodies.iter().map(|b| b.chars().count()).collect::<Vec<_>>());
    assert!(bodies.iter().all(|b| b.encode_utf16().count() < 20_000));
    assert!(bodies[0].contains("第 0 行的內容。") && bodies[0].ends_with("（還有，接下一則）"));
    assert!(bodies[1].contains("第 1999 行的內容。"), "最後一行要送到");
}

#[tokio::test]
async fn 背景夥伴的長回信_分兩則寄_最後一行送得到_都接在同一封() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.put_pull(to_agent(1, "Gemini", &format!("@@ECHO_ALL {}", long()))).await;
    h.wait("最後一行", |h| h.bodies().iter().any(|b| b.contains("第 1999 行"))).await;
    check(&h.bodies());
    assert!(h.fr.sent().iter().all(|m| m["reply_to"] == uid(1).as_str()));
}

#[tokio::test]
async fn codex_的長回信_分兩則寄_不會整封被後台拒絕() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_REPLY", &long())]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "寫長一點")).await;
    h.wait("最後一行", |h| h.bodies().iter().any(|b| b.contains("第 1999 行"))).await;
    check(&h.bodies());
}

#[tokio::test]
async fn 群組裡的長回覆_分兩則貼() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    room_for(&h, vec![(2, &format!("@@ECHO_ALL {}", long()))]);
    h.core.pull_rooms(now()).await;
    h.wait("貼完", |h| h.fr.st.lock().unwrap().room_posts.iter().any(|p| p.to_string().contains("第 1999 行"))).await;
    let posts: Vec<String> = h.fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].as_str().unwrap().to_string()).collect();
    check(&posts);
}

#[tokio::test]
async fn 群組裡的長回覆_第一則貼不上去_後面不再貼() {
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    room_for(&h, vec![(2, &format!("@@ECHO_ALL {}", long()))]);
    h.fr.st.lock().unwrap().room_post_status = 403;
    h.core.pull_rooms(now()).await;
    h.wait("貼失敗", |h| h.core.log.recent().iter().any(|l| l.contains("posted=false"))).await;
    let st = h.fr.st.lock().unwrap();
    assert_eq!(st.room_posts.iter().filter(|p| p["body"].as_str().unwrap().contains("行的內容")).count(), 1);
}
