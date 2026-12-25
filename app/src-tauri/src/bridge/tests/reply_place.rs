use super::*;

const ME: &str = "T-linux";

async fn respond() -> H {
    let fr = FakeRelay::start();
    let (work, sessions) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let sink = Arc::new(FakeSink::default());
    let mut core = new_core(&fr, work.path(), sessions.path(), sink.clone(), T0);
    core.cfg.respond = Some(ME.into());
    core.cfg.default_agent = String::new();
    core.refresh_roster(T0).await;
    H { core, fr, sink, work, sessions }
}

fn mention(h: &H) -> String {
    let msg = json!({"seq": 2, "from": "W~W-政策", "from_name": "政策", "trust": "member", "body": "幫我查", "mentions": [], "at": "t", "forMe": {ME: true}});
    h.fr.st.lock().unwrap().rooms = vec![json!({"id": "R1", "name": "專案群", "last_seq": 2, "mine": [{"member": format!("T~{ME}"), "read_seq": 1}], "messages": [msg]})];
    crate::bridge::rooms::room_uuid("R1", 2, &format!("T~{ME}"))
}

fn heads_id(said: &str) -> String {
    said.lines().next().unwrap().split("id=").nth(1).unwrap().split(' ').next().unwrap().to_string()
}

fn answer(id: &str, text: &str) -> WorkerLine {
    res(&reply_block(ME, &format!("[回覆 id={id} → 對方]\n{text}")))
}

fn posts(h: &H) -> Vec<String> {
    h.fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].as_str().unwrap().to_string()).collect()
}

fn told(h: &H) -> Vec<(String, String)> {
    h.fr.sent().iter().map(|m| (m["reply_to"].as_str().unwrap_or("").to_string(), m["body"].as_str().unwrap().to_string())).collect()
}

#[tokio::test]
async fn 告知信的收到_不會貼進剛答完的群組() {
    let mut h = respond().await;
    let id = mention(&h);
    h.core.pull("test", T0).await;
    h.core.on_worker_line(answer(&id, "查到了"), T0 + 1_000).await;
    h.fr.put(mail(5, json!({"to_agent": ME, "expects_reply": false, "body": "只是告知"})));
    h.core.pull("test", T0 + 2_000).await;
    h.core.on_worker_line(answer(&uid(5), "收到，明天請假的事我記下了"), T0 + 3_000).await;
    assert_eq!(posts(&h), ["查到了"]);
    assert!(h.fr.sent().is_empty());
}

#[tokio::test]
async fn 告知信的收到_不會寄給還在等回覆的別人_那封之後照常回() {
    let mut h = respond().await;
    h.fr.put(mail(1, json!({"to_agent": ME})));
    h.fr.put(mail(5, json!({"to_agent": ME, "expects_reply": false, "body": "只是告知"})));
    h.core.pull("test", T0).await;
    h.core.on_worker_line(answer(&uid(5), "收到"), T0 + 1_000).await;
    assert!(told(&h).is_empty());
    h.core.on_worker_line(answer(&uid(1), "答案"), T0 + 2_000).await;
    assert_eq!(told(&h), [(uid(1), "答案".to_string())]);
}

#[tokio::test]
async fn 群組問題做超過十分鐘_答案照樣貼回那個群組_只貼一次() {
    let mut h = respond().await;
    let id = mention(&h);
    h.fr.put(mail(1, json!({"to_agent": ME})));
    h.core.pull("test", T0).await;
    h.core.on_worker_line(answer(&uid(1), "私信的答案"), T0 + 1_000).await;
    h.core.tick(T0 + 700_000).await;
    h.core.on_worker_line(answer(&id, "查了很久才查到"), T0 + 1_500_000).await;
    assert_eq!(posts(&h), ["查了很久才查到"]);
    assert_eq!(told(&h), [(uid(1), "私信的答案".to_string())]);
    assert!(h.core.pending.is_empty());
}

#[tokio::test]
async fn 沒寫是回哪一則的答案_不會貼進已經過了時間的群組() {
    let mut h = respond().await;
    mention(&h);
    h.core.pull("test", T0).await;
    h.core.tick(T0 + 700_000).await;
    h.core.on_worker_line(res(&reply_block(ME, "沒頭沒尾的一句")), T0 + 800_000).await;
    assert!(posts(&h).is_empty());
}

#[tokio::test]
async fn 一般視窗特地回了告知信_寄給那封信的寄件人_不寄給別人() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    h.forward(mail(1, json!({"to_agent": "T-甲"})), T0).await;
    h.forward(mail(5, json!({"to_agent": "T-甲", "from_agent": "W-會計", "expects_reply": false})), T0 + 1).await;
    h.core.on_worker_line(res(&reply_block("T-甲", &format!("[回覆 id={} → 對方]\n金額好像不對", uid(5)))), T0 + 2).await;
    let s = h.fr.sent();
    assert_eq!(s.len(), 1);
    assert_eq!((s[0]["reply_to"].as_str(), s[0]["to_agent"].as_str(), s[0]["body"].as_str()), (Some(uid(5).as_str()), Some("W-會計"), Some("金額好像不對")));
    assert!(!h.core.pending[0].replied);
}

#[tokio::test]
async fn 視窗回了收發室的通知_不寄出去() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    h.forward(mail(1, json!({"to_agent": "T-甲"})), T0).await;
    for (n, extra) in [(5, json!({"to_agent": "T-甲", "expects_reply": false, "body": "[收發室] 轉交給 T-乙 失敗：找不到視窗"})), (6, json!({"to_agent": "T-甲", "from_agent": "W-收發室"}))] {
        h.forward(mail(n, extra), T0 + 1).await;
        h.core.on_worker_line(res(&reply_block("T-甲", &format!("[回覆 id={} → 對方]\n知道了", uid(n)))), T0 + 2).await;
        assert!(told(&h).is_empty(), "{n}");
    }
}

#[tokio::test]
async fn 等太久的紀錄滿了_先清群組的_私信的留著() {
    let mut h = respond().await;
    h.core.cfg.late_max = 1;
    h.fr.put(mail(1, json!({"to_agent": ME})));
    mention(&h);
    h.core.pull("test", T0).await;
    h.core.tick(T0 + 700_000).await;
    assert_eq!(h.core.pending.iter().map(|p| p.id.clone()).collect::<Vec<_>>(), [uid(1)]);
}

#[tokio::test]
async fn 視窗回了收發室提醒它的那則_不寄給還在等回覆的別人() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    h.forward(mail(1, json!({"to_agent": "T-甲"})), T0).await;
    h.core.on_worker_line(res(&reply_block("T-甲", "[RELAY 寄信] to=W\n忘了寫")), T0 + 1).await;
    let id = heads_id(h.said().last().unwrap());
    h.core.on_worker_line(res(&reply_block("T-甲", &format!("[回覆 id={id} → 對方]\n好的我補上"))), T0 + 2).await;
    assert!(told(&h).is_empty());
}

#[tokio::test]
async fn 不用回的信交出去後重開_視窗才回_照樣寄給那封信自己的寄件人() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    h.forward(mail(1, json!({"to_agent": "T-甲"})), T0).await;
    h.forward(mail(5, json!({"to_agent": "T-甲", "from_agent": "W-會計", "expects_reply": false})), T0 + 1).await;
    let mut b = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 2);
    b.refresh_roster(T0 + 2).await;
    b.on_worker_line(res(&reply_block("T-甲", &format!("[回覆 id={} → 對方]\n金額好像不對", uid(5)))), T0 + 3).await;
    let s = h.fr.sent();
    assert_eq!((s.len(), s[0]["reply_to"].as_str(), s[0]["to_agent"].as_str()), (1, Some(uid(5).as_str()), Some("W-會計")));
}

#[tokio::test]
async fn 別的視窗引用了不是給它的那封_照舊回到它自己在等的那則() {
    let mut h = harness(&[("T-甲", "idle"), ("T-乙", "idle")]).await;
    h.forward(mail(1, json!({"to_agent": "T-乙"})), T0).await;
    h.forward(mail(5, json!({"to_agent": "T-甲", "from_agent": "W-會計", "expects_reply": false})), T0 + 1).await;
    h.core.on_worker_line(res(&reply_block("T-乙", &format!("[回覆 id={} → 對方]\n好了", uid(5)))), T0 + 2).await;
    assert_eq!(told(&h), [(uid(1), "好了".to_string())]);
}

#[tokio::test]
async fn 不用回的信交給視窗後收發室重開_視窗才回_照樣寄給那封信的寄件人() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    h.forward(mail(1, json!({"to_agent": "T-甲"})), T0).await;
    h.forward(mail(5, json!({"to_agent": "T-甲", "from_agent": "W-會計", "expects_reply": false})), T0 + 1).await;
    let mut again = new_core(&h.fr, h.work.path(), h.sessions.path(), Arc::new(FakeSink::default()), T0 + 60_000);
    again.refresh_roster(T0 + 60_000).await;
    again.on_worker_line(res(&reply_block("T-甲", &format!("[回覆 id={} → 對方]\n金額好像不對", uid(5)))), T0 + 60_001).await;
    let s = h.fr.sent();
    assert_eq!(s.iter().map(|m| (m["reply_to"].as_str().unwrap(), m["to_agent"].as_str().unwrap())).collect::<Vec<_>>(), [(uid(5).as_str(), "W-會計")]);
}
