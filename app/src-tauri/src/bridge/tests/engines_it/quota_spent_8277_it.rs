use super::*;

const QUOTA: &str = "@@ERR 429 Too Many Requests: quota exceeded for this account";
const UNPAID: &str = "@@ERR API Error: 402 Payment Required";

fn said(who: &str) -> String {
    format!("[收發室] {who} 的額度用完了（或被限流），這封可能沒做完，再寄一次之前先看一下。")
}

fn said_room(who: &str) -> String {
    format!("（收發室）群組訊息 #2 {who} 的額度用完了（或被限流），這則可能沒做完，先看一下再重新點名。")
}

async fn told(h: &mut EH, n: u32, to: &str, body: &str) -> String {
    let had = h.bodies().len();
    h.put_pull(to_agent(n, to, body)).await;
    h.wait("說明", |h| h.bodies().len() > had).await;
    h.bodies().pop().unwrap()
}

async fn told_room(h: &mut EH, to: &str, body: &str) -> String {
    let msg = json!({"seq": 2, "from": "W~W-政策", "from_name": "政策", "trust": "member", "body": body, "mentions": [], "at": "t", "forMe": {to: true}});
    h.fr.st.lock().unwrap().rooms = vec![json!({"id": "R1", "name": "專案群", "last_seq": 2, "mine": [{"member": format!("W~{to}"), "read_seq": 1}], "messages": [msg]})];
    h.core.pull_rooms(now()).await;
    h.wait("貼群組", |h| !h.fr.st.lock().unwrap().room_posts.is_empty()).await;
    let t = h.fr.st.lock().unwrap().room_posts[0]["body"].as_str().unwrap().to_string();
    t
}

async fn status(h: &mut EH) -> String {
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    h.last_roster()["agents"][0]["status"].as_str().unwrap().to_string()
}

async fn acp(who: &str, protocol: &str) -> EH {
    eh(Some(json!([worker(who, protocol, json!({"roster_engine": who.to_lowercase(), "ask": {"notify": [{"node": "PC1"}]}}))])), &[], "acp", &[]).await
}

async fn codex(turn: &str) -> (EH, Cx, tempfile::TempDir) {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_TURN", turn)]);
    (codex_eh(&cx, &[]).await, cx, d)
}

#[tokio::test]
async fn gemini_grok_額度用完和_402_寄件人都是同一句_名單和通知主人照舊() {
    for (name, protocol) in [("Gemini", "agy-stream"), ("Grok", "acp")] {
        let mut h = acp(name, protocol).await;
        assert_eq!(told(&mut h, 1, name, QUOTA).await, said(name));
        assert_eq!(status(&mut h).await, "quota");
        let owner = h.notices.lock().unwrap()[0].body.clone();
        assert!(owner.starts_with(&format!("［背景夥伴狀態］{name} 的額度用完了（或被限流），請稍後再試。")), "{owner}");
        assert_eq!(told(&mut h, 2, name, UNPAID).await, said(name));
        let next = told(&mut h, 3, name, "恢復了嗎").await;
        assert!(next.contains("收到：恢復了嗎"), "{next}");
        assert_eq!(status(&mut h).await, "idle");
        let other = told(&mut h, 4, name, "@@ERR boom").await;
        assert!(other.starts_with(&format!("[收發室] {name} 收到了，但")) && other.contains("這一輪出錯") && !other.contains("boom"), "{other}");
    }
}

#[tokio::test]
async fn _9225_背景夥伴餘額用完_寄件人和主人都看到要加值_不叫人稍後再試() {
    for (name, protocol) in [("Gemini", "agy-stream"), ("Grok", "acp")] {
        let mut h = acp(name, protocol).await;
        let says = told(&mut h, 1, name, "@@ERR 402 Insufficient Balance").await;
        assert_eq!(says, format!("[收發室] {name} 的餘額用完了（要到它那一家的網站加值才能繼續），這封可能沒做完，再寄一次之前先看一下。"));
        assert_eq!(status(&mut h).await, "quota");
        let owner = h.notices.lock().unwrap()[0].body.clone();
        assert!(owner.starts_with(&format!("［背景夥伴狀態］{name} 的餘額用完了，要先加值才能繼續。")) && !owner.contains("稍後再試"), "{owner}");
    }
}

#[tokio::test]
async fn gemini_grok_額度用完和_402_群組都是同一句() {
    for (name, protocol) in [("Gemini", "agy-stream"), ("Grok", "acp")] {
        for body in [QUOTA, UNPAID] {
            let mut h = acp(name, protocol).await;
            assert_eq!(told_room(&mut h, name, body).await, said_room(name), "{body}");
        }
    }
}

#[tokio::test]
async fn codex_額度用完和_402_寄件人和群組都是同一句() {
    let (mut h, _cx, _d) = codex("fail").await;
    assert_eq!(told(&mut h, 1, "視窗甲", "x").await, said("視窗甲"));
    let (mut h, _cx, _d) = codex("fail").await;
    assert_eq!(told_room(&mut h, "視窗甲", "x").await, said_room("視窗甲"));

    let (mut h, cx, _d) = codex("never").await;
    h.put_pull(to_agent(1, "視窗甲", "x")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    cx.set_state(|s| {
        let t = s["threads"][0]["turns"].as_array_mut().unwrap().last_mut().unwrap();
        (t["status"], t["completedAt"]) = (json!("failed"), json!(9));
        t["error"] = json!({"message": "unexpected status 402 Payment Required", "codexErrorInfo": "other"});
    });
    h.wait("說明", |h| !h.bodies().is_empty()).await;
    assert_eq!(h.bodies(), [said("視窗甲")]);
}
