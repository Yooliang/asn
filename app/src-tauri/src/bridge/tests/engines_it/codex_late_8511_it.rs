use super::*;

const DROPPED: &str = "過了一天，不再等它";

async fn drain(h: &mut EH, ms: u64) {
    let t0 = std::time::Instant::now();
    while t0.elapsed() < std::time::Duration::from_millis(ms) {
        while let Ok(ev) = h.rx.try_recv() {
            h.core.on_engine_event(ev, now()).await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}

fn own_turn(n: u64, at: u64) -> Value {
    json!({"id": format!("own{n}"), "status": "completed", "startedAt": at, "completedAt": at + 1, "items": [{"type": "userMessage", "content": [{"type": "text", "text": "本人自己打的"}]}, {"type": "agentMessage", "text": "ok", "phase": "final_answer"}]})
}

fn lists(cx: &Cx) -> usize {
    cx.calls().iter().filter(|c| c["method"] == "thread/turns/list").count()
}

#[tokio::test]
async fn asn_關著時做完_本人又聊了很多輪_打開後回覆照樣寄回() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_TURN", "never")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "請算報價")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    h.core.flush();
    h.set.stop();
    let at = now() / 1000 + 5;
    cx.set_state(|s| {
        let turns = s["threads"][0]["turns"].as_array_mut().unwrap();
        let t = turns.last_mut().unwrap();
        (t["status"], t["completedAt"]) = (json!("completed"), json!(at));
        t["items"].as_array_mut().unwrap().push(json!({"type": "agentMessage", "text": "報價是 3 萬", "phase": "final_answer"}));
        turns.extend((0..75).map(|n| own_turn(n, at + 10 + n)));
    });
    h.restart().await;
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    assert_eq!(h.bodies(), ["報價是 3 萬"]);
}

#[tokio::test]
async fn 往前只翻到寄出的時候_不把很久以前的都讀一遍() {
    let d = tempfile::tempdir().unwrap();
    let old: Vec<Value> = (0..400).map(|n| own_turn(n, 1_000 + n)).collect();
    let cx = codex_fx(d.path(), vec![json!({"id": CA, "name": "視窗甲", "updatedAt": 3000, "turns": old})], &[CA], true, false, &[("FAKE_CODEX_HOLD", "1"), ("IRORI_CODEX_POLL_MS", "60000")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "請算報價")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    h.core.flush();
    let mut env = h.env.clone();
    env.retain(|(k, _)| k != "IRORI_CODEX_POLL_MS");
    env.push(("IRORI_CODEX_POLL_MS".into(), "400".into()));
    h.env = env;
    h.restart().await;
    let before = lists(&cx);
    drain(&mut h, 1_000).await;
    let asked = lists(&cx) - before;
    assert!((1..=6).contains(&asked), "{asked}");
}

async fn expired(room: bool, hold: bool) -> (EH, Cx, tempfile::TempDir) {
    let d = tempfile::tempdir().unwrap();
    let mut extra = vec![("IRORI_CODEX_OUTSTANDING_MAX_MS", "1500"), ("FAKE_CODEX_TURN", "never")];
    if hold {
        extra.push(("FAKE_CODEX_HOLD", "1"));
    }
    let cx = codex_fx(d.path(), vec![json!({"id": CA, "name": "視窗甲", "updatedAt": 3000})], &[CA], true, false, &extra);
    let mut h = codex_eh(&cx, &[]).await;
    if room {
        let msg = json!({"seq": 2, "from": "W~W-政策", "trust": "member", "body": "請算報價", "at": "t", "forMe": {"視窗甲": true}});
        h.fr.st.lock().unwrap().rooms = vec![json!({"id": "R1", "name": "專案群", "last_seq": 2, "mine": [{"member": "T~視窗甲", "read_seq": 1}], "messages": [msg]})];
        h.core.pull_rooms(now()).await;
    } else {
        h.put_pull(to_agent(1, "視窗甲", "請算報價")).await;
    }
    drain(&mut h, 3_000).await;
    (h, cx, d)
}

#[tokio::test]
async fn 滿一天還沒做完_老實告訴寄件人一次_排著的和做到一半的都一樣() {
    for hold in [true, false] {
        let (h, _cx, _d) = expired(false, hold).await;
        let got = h.bodies();
        assert_eq!(got.len(), 1, "{hold} {got:?}");
        assert!(got[0].contains("視窗甲 收到了，但沒有做完") && got[0].contains(DROPPED), "{got:?}");
    }
}

#[tokio::test]
async fn 群組點名滿一天還沒做完_群組貼一則說明() {
    let (h, _cx, _d) = expired(true, true).await;
    let got: Vec<String> = h.fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].as_str().unwrap_or("").to_string()).collect();
    assert_eq!(got, [format!("（收發室）群組訊息 #2 視窗甲 收到了，但沒有做完：{DROPPED}。這一輪可能做了一半，先看一下再重新點名。")]);
}
