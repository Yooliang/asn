use super::*;

const H8: u64 = 8 * 3_600_000;
const NEW: &str = "小寶";

fn posted(h: &EH) -> Vec<(String, String)> {
    h.fr.st.lock().unwrap().room_posts.iter().map(|p| (p["from_agent"].as_str().unwrap_or("").to_string(), p["body"].as_str().unwrap_or("").to_string())).collect()
}

async fn asked(protocol: &str, body: &str) -> EH {
    let mut h = eh(Some(json!([worker("Gemini", protocol, json!({}))])), &[], "acp", &[]).await;
    h.core.cfg.upstream_retry_ms = [3_000, 6_000];
    room_for(&h, vec![(2, body)]);
    h.core.pull_rooms(now()).await;
    h
}

async fn renamed(h: &mut EH) {
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_not_busy(&admin, "Gemini").await;
    rename_blocking(&admin, "Gemini", NEW).await.unwrap();
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    h.fr.st.lock().unwrap().rooms[0]["mine"] = json!([{"member": format!("W~{NEW}"), "read_seq": 2}]);
    h.core.pull_rooms(now()).await;
}

#[tokio::test]
async fn _8712_背景工作做到一半改名_停掉的那句用新名字貼進群組() {
    let dir = tempfile::tempdir().unwrap();
    let gate = dir.path().join("bg");
    let mut h = asked("acp", &format!("@@BG 檢查={}", gate.display())).await;
    h.wait("先貼一句", |h| posted(h).len() == 1).await;
    h.core.tick(now() + h.core.cfg.reply_timeout_ms + 1_000).await;
    assert!(h.core.pending.is_empty(), "點名那一則已經收掉");
    renamed(&mut h).await;
    h.wait("停掉的那句貼進群組", |h| posted(h).len() == 2).await;
    let (who, said) = posted(&h)[1].clone();
    assert!(who == NEW && said.contains("還在背景做的事停掉了"), "{who}：{said}");
}

#[tokio::test]
async fn _8712_定時工作排好後改名又重開_結果用新名字貼進群組() {
    let mut h = asked("acp", "@@TIMER 每日").await;
    h.wait("先貼一句", |h| posted(h).len() == 1).await;
    renamed(&mut h).await;
    h.restart().await;
    h.put_pull(mail(5, json!({"to_agent": NEW, "from_node": "PC9", "from_agent": "別人", "expects_reply": true, "body": "@@FIRE 每日"}))).await;
    h.wait("結果貼進群組", |h| posted(h).len() == 2).await;
    assert_eq!(posted(&h)[1], (NEW.to_string(), "每日的結果".to_string()));
}

#[tokio::test]
async fn _8712_等著再試的點名_期間改名_回答用新名字貼() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let dir = tempfile::tempdir().unwrap();
    let mut h = asked("agy-stream", &format!("請處理這件事\n@@UP502_FIRST 2 {}", dir.path().join("n").display())).await;
    h.wait("過渡說明", |h| posted(h).len() == 1).await;
    renamed(&mut h).await;
    let read = h.fr.st.lock().unwrap().room_reads.len();
    tick_wait(&mut h, "回答貼進群組", |h| posted(h).iter().any(|p| p.1.contains("收到："))).await;
    assert_eq!(posted(&h).last().unwrap().0, NEW);
    let asked_as: Vec<Value> = h.fr.st.lock().unwrap().room_reads[read..].iter().map(|r| r["as_agent"].clone()).collect();
    assert!(!asked_as.is_empty() && asked_as.iter().all(|n| n == NEW), "{asked_as:?}");
}

#[tokio::test]
async fn _8712_等著再試的點名_時間往回調_不多等幾小時() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let dir = tempfile::tempdir().unwrap();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.core.cfg.upstream_retry_ms = [300, 600];
    room_for(&h, vec![(2, &format!("請處理這件事\n@@UP502_FIRST 2 {}", dir.path().join("n").display()))]);
    h.core.pull_rooms(now() + H8).await;
    let t0 = std::time::Instant::now();
    while posted(&h).is_empty() {
        assert!(t0.elapsed() < std::time::Duration::from_secs(60), "等不到過渡說明");
        while let Ok(ev) = h.rx.try_recv() {
            h.core.on_engine_event(ev, now() + H8).await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    h.core.clock_back(H8, now());
    tick_wait(&mut h, "回答貼進群組", |h| posted(h).iter().any(|p| p.1.contains("收到："))).await;
}

#[tokio::test]
async fn _8712_出錯期間改名_恢復的說明和補做的回答都用新名字貼() {
    crate::bridge::engines::acp_worker::set_net_retry_ms_for_test(400);
    let dir = tempfile::tempdir().unwrap();
    let mut h = eh(Some(json!([worker("Gemini", "agy-stream", json!({}))])), &[], "acp", &[]).await;
    h.core.cfg.upstream_retry_ms = [300, 600];
    room_for(&h, vec![(2, &format!("第一則\n@@UP502_FIRST 4 {}", dir.path().join("n").display()))]);
    h.core.pull_rooms(now()).await;
    tick_wait(&mut h, "補送用完", |h| posted(h).iter().any(|p| p.1.contains("這一輪沒有處理"))).await;
    tick_for(&mut h, 600).await;
    renamed(&mut h).await;
    let before = posted(&h).len();
    let more: Vec<Value> = (3..6).map(|seq| json!({"seq": seq, "from": "W~W-政策", "from_name": "政策", "trust": "member", "body": format!("第{seq}則"), "mentions": [], "at": "t", "forMe": {NEW: true}})).collect();
    h.fr.st.lock().unwrap().rooms = vec![json!({"id": "R1", "name": "專案群", "last_seq": 5, "mine": [{"member": format!("W~{NEW}"), "read_seq": 2}], "messages": more})];
    h.core.pull_rooms(now()).await;
    tick_wait(&mut h, "恢復說明和四則回答", |h| posted(h).len() == before + 5).await;
    let got = posted(&h)[before..].to_vec();
    assert!(got.iter().any(|p| p.1.contains("又能處理了")) && got.iter().all(|p| p.0 == NEW), "{got:?}");
}
