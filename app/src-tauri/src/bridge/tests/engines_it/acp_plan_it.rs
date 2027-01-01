use super::*;
use crate::bridge::engines::acp_approvals::OWNER_NODE;

async fn grok(notify: Value, ask_ms: u64) -> EH {
    eh(Some(json!([worker("小格", "acp", json!({"permissions": {"write": "allow"}, "ask": {"notify": notify, "timeout_ms": ask_ms}}))])), &[], "acp", &[]).await
}

fn answer_to(h: &EH, n: u32) -> Option<String> {
    h.fr.sent().iter().find(|m| m["reply_to"] == uid(n).as_str()).map(|m| m["body"].as_str().unwrap().to_string())
}

async fn still_edits(h: &mut EH, n: u32) {
    h.put_pull(to_agent(n, "小格", "@@EDIT ok.txt")).await;
    h.wait("下一封", |h| answer_to(h, n).is_some()).await;
    let b = answer_to(h, n).unwrap();
    assert!(b.contains("edit:allowed"), "離開規劃模式，改得了檔：{b}");
}

#[tokio::test]
async fn _7970_規劃完請人核准_允許就照做_拒絕就離開規劃_下一封都改得了檔() {
    for (n, (word, outcome)) in [("允許", "plan:approved,edit:allowed"), ("拒絕", "plan:abandoned,edit:denied")].into_iter().enumerate() {
        let mut h = grok(json!(["sender"]), 20_000).await;
        h.put_pull(to_agent(1, "小格", "@@PLAN 一、先寫檔 二、再看一次 Authorization: Bearer abcdef0123456789abcdef\n@@EDIT ok.txt")).await;
        h.wait("詢問", |h| !h.notices.lock().unwrap().is_empty()).await;
        let asked = h.notices.lock().unwrap()[0].body.clone();
        assert!(asked.contains("照計畫動手") && asked.contains("一、先寫檔 二、再看一次"), "計畫寫在詢問裡：{asked}");
        assert!(asked.contains("［已遮蔽］") && !asked.contains("abcdef0123"), "跟其他詢問一樣先遮過：{asked}");
        let id: String = asked.split("［授權詢問 ").nth(1).unwrap().chars().take(4).collect();
        h.put_pull(mail(2, json!({"to_agent": "小格", "body": format!("{word} {id}"), "expects_reply": true}))).await;
        h.wait("回信", |h| answer_to(h, 1).is_some()).await;
        let b = answer_to(&h, 1).unwrap();
        assert!(b.contains(outcome) && !b.contains("轉交"), "拒絕以後這一輪也不能動手：{b}");
        assert_eq!(b.contains("照計畫動手"), n == 1, "拒絕時寫出哪個動作：{b}");
        still_edits(&mut h, 3).await;
    }
}

#[tokio::test]
async fn _7970_沒人回_沒有人可以問_計畫是空的_都不會停在規劃模式() {
    for (notify, ms, plan) in [(json!(["sender"]), 200, "@@PLAN 做這個"), (json!([]), 20_000, "@@PLAN 做這個"), (json!(["sender"]), 200, "@@PLAN")] {
        let mut h = grok(notify, ms).await;
        h.put_pull(to_agent(1, "小格", plan)).await;
        h.wait("回信", |h| answer_to(h, 1).is_some()).await;
        assert!(answer_to(&h, 1).unwrap().contains("plan:abandoned"));
        still_edits(&mut h, 3).await;
    }
}

#[tokio::test]
async fn _7970_先拒絕_改了計畫再問_這次允許就改得了檔() {
    let mut h = grok(json!(["sender"]), 20_000).await;
    h.put_pull(to_agent(1, "小格", "@@PLAN 第一版\n@@PLAN 第二版\n@@EDIT ok.txt")).await;
    for (n, word) in ["拒絕", "允許"].into_iter().enumerate() {
        h.wait("詢問", |h| h.notices.lock().unwrap().len() > n).await;
        let asked = h.notices.lock().unwrap()[n].body.clone();
        let id: String = asked.split("［授權詢問 ").nth(1).unwrap().chars().take(4).collect();
        h.put_pull(mail(n as u32 + 2, json!({"to_agent": "小格", "body": format!("{word} {id}"), "expects_reply": true}))).await;
    }
    h.wait("回信", |h| answer_to(h, 1).is_some()).await;
    let b = answer_to(&h, 1).unwrap();
    assert!(b.contains("plan:abandoned,plan:approved,edit:allowed"), "{b}");
}

fn named_in_room(h: &EH, body: &str) {
    let messages = json!([{"seq": 2, "from": "W~W-政策", "from_name": "政策", "trust": "member", "body": body, "mentions": [], "at": "t", "forMe": {"小格": true}}]);
    h.fr.st.lock().unwrap().rooms = vec![json!({"id": "R1", "name": "專案群", "last_seq": 2, "mine": [{"member": "W~小格", "read_seq": 1}], "messages": messages})];
}

fn room_said(h: &EH) -> Vec<String> {
    h.fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].as_str().unwrap().to_string()).collect()
}

fn owner_says(n: u32, body: &str) -> Value {
    mail(n, json!({"from_node": "M", "from_agent": "u:3cda66252c34", "to_agent": "小格", "trust": "owner", "sender_display": "擁有者", "body": body, "expects_reply": true}))
}

fn never_in_room(h: &EH) {
    assert!(!room_said(h).iter().any(|s| s.contains("授權詢問")), "詢問不貼在群組：{:?}", room_said(h));
}

async fn asks_first(h: &mut EH, plan: bool) -> Notice {
    named_in_room(h, if plan { "@@PLAN 一、先寫檔\n@@EDIT ok.txt" } else { "@@EDIT ok.txt" });
    h.core.pull_rooms(now()).await;
    h.wait("詢問", |h| !h.notices.lock().unwrap().is_empty()).await;
    let asked = h.notices.lock().unwrap()[0].clone();
    assert_eq!((asked.to_node.as_str(), asked.to_agent.as_deref()), (OWNER_NODE, None), "問的是主人");
    assert!(asked.body.contains("起因：群組「專案群」裡的訊息"), "{}", asked.body);
    never_in_room(h);
    asked
}

async fn asking(ask_ms: u64) -> EH {
    eh(Some(json!([worker("小格", "acp", json!({"permissions": {"write": "ask"}, "ask": {"timeout_ms": ask_ms}}))])), &[], "acp", &[]).await
}

#[tokio::test]
async fn _8303_群組點名_改問主人_只認主人的回覆() {
    for plan in [false, true] {
        for (word, done) in [("允許", true), ("拒絕", false)] {
            let mut h = if plan { grok(json!(["sender"]), 20_000).await } else { asking(20_000).await };
            let asked = asks_first(&mut h, plan).await;
            let id: String = asked.body.split("［授權詢問 ").nth(1).unwrap().chars().take(4).collect();
            h.put_pull(to_agent(5, "小格", &format!("允許 {id}"))).await;
            h.put_pull(mail(6, json!({"from_node": "M", "from_agent": "u:3cda66252c34", "to_agent": "小格", "trust": "member", "sender_display": "別人", "body": format!("允許 {id}")}))).await;
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            assert!(room_said(&h).is_empty(), "別人回允許不算數：{:?}", room_said(&h));
            h.put_pull(owner_says(7, &format!("{word} {id}"))).await;
            h.wait("群組回覆", |h| !room_said(h).is_empty()).await;
            let said = room_said(&h).join("\n");
            assert_eq!(said.contains("edit:allowed"), done, "{word}：{said}");
            assert!(!said.contains("問不到主人"), "問到了就不說問不到：{said}");
        }
    }
}

#[tokio::test]
async fn _8303_主人沒回_照舊不做() {
    let mut h = asking(300).await;
    asks_first(&mut h, false).await;
    h.wait("群組回覆", |h| !room_said(h).is_empty()).await;
    let said = room_said(&h).join("\n");
    assert!(said.contains("edit:denied") && !said.contains("問不到主人"), "{said}");
    never_in_room(&h);
    assert!(h.notices.lock().unwrap().iter().all(|n| n.to_node == OWNER_NODE), "逾時也只告訴主人");
}

#[tokio::test]
async fn _8303_詢問寄不出去_不等到逾時_群組看得到原因() {
    let mut h = asking(60_000).await;
    asks_first(&mut h, false).await.lost.notify_one();
    h.wait("群組回覆", |h| !room_said(h).is_empty()).await;
    let said = room_said(&h).join("\n");
    assert!(said.contains("edit:denied") && said.contains("小格 想做下面的事，要主人允許，但現在問不到主人，所以先沒做：\n- "), "{said}");
    assert_eq!(said.matches("ok.txt").count(), 1, "同一件事只說一次：{said}");
}

#[tokio::test]
async fn _8303_一對一照舊問寄件人_寄不出去照舊拒絕_不提主人() {
    let mut h = asking(60_000).await;
    h.put_pull(to_agent(1, "小格", "@@EDIT ok.txt")).await;
    h.wait("詢問", |h| !h.notices.lock().unwrap().is_empty()).await;
    let asked = h.notices.lock().unwrap()[0].clone();
    assert_ne!(asked.to_node, OWNER_NODE);
    asked.lost.notify_one();
    h.wait("回信", |h| answer_to(h, 1).is_some()).await;
    let b = answer_to(&h, 1).unwrap();
    assert!(b.contains("edit:denied") && !b.contains("問不到主人"), "{b}");
}

#[tokio::test]
async fn _8303_後台不收這封詢問_才算沒寄出去() {
    let fr = FakeRelay::start();
    let notify = crate::bridge::start_run::engine_notifier(Arc::new(Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into())), Arc::new(BridgeLog::new(None)));
    let send = |body: &str| {
        let lost = Arc::new(tokio::sync::Notify::new());
        notify(Notice { to_node: OWNER_NODE.into(), to_agent: None, body: body.into(), from_agent: "小格".into(), lost: lost.clone() });
        lost
    };
    let sec = std::time::Duration::from_secs;
    let good = send("寄得出去");
    let t0 = std::time::Instant::now();
    while fr.sent().is_empty() && t0.elapsed() < sec(20) {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let got = fr.sent()[0].clone();
    assert_eq!((got["to_node"].as_str(), got.get("to_agent"), got["body"].as_str(), got["from_agent"].as_str()), (Some(OWNER_NODE), None, Some("寄得出去"), Some("小格")));
    assert!(tokio::time::timeout(std::time::Duration::from_millis(300), good.notified()).await.is_err(), "寄成功不能算沒寄出去");
    {
        let mut s = fr.st.lock().unwrap();
        (s.send_fail_n, s.send_fail_code, s.send_fail_err) = (1, 400, "unknown_to_node".into());
    }
    let bad = send("後台不收");
    tokio::time::timeout(sec(20), bad.notified()).await.expect("後台不收要讓等的人知道");
}

#[tokio::test]
async fn _9413_引擎寄給擁有者的詢問_開關開著就寄進和本人的房間() {
    let fr = FakeRelay::start();
    fr.pair(&[("n:T/小格", "小格")]);
    let relay = Arc::new(Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    relay.pairs_on.store(true, std::sync::atomic::Ordering::Relaxed);
    let notify = crate::bridge::start_run::engine_notifier(relay, Arc::new(BridgeLog::new(None)));
    notify(Notice { to_node: OWNER_NODE.into(), to_agent: None, body: "可以改這個檔嗎".into(), from_agent: "小格".into(), lost: Default::default() });
    let t0 = std::time::Instant::now();
    while fr.st.lock().unwrap().dm.posts.is_empty() && t0.elapsed() < std::time::Duration::from_secs(20) {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let s = fr.st.lock().unwrap();
    assert_eq!((s.dm.posts.len(), s.sent.len()), (1, 0));
    assert_eq!((&s.dm.posts[0]["body"], &s.dm.posts[0]["from_agent"]), (&json!("可以改這個檔嗎"), &json!("小格")));
}
