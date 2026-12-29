use super::*;

const LATER: u64 = T0 + 700_000;

fn quote(n: u32, text: &str) -> WorkerLine {
    res(&reply_block("T-乙", &format!("[回覆 id={} → 對方]\n{text}", uid(n))))
}

fn named(to: &str, n: u32, text: &str) -> WorkerLine {
    res(&reply_block("T-乙", &format!("[RELAY 寄信] to={to} re={} reply=no\n{text}", uid(n))))
}

fn sent(h: &H) -> Vec<(String, String, String)> {
    let s = |m: &Value, k: &str| m[k].as_str().unwrap_or("").to_string();
    h.fr.sent().iter().map(|m| (s(m, "reply_to"), s(m, "to_agent"), s(m, "body"))).collect()
}

fn one(n: u32, to: &str, text: &str) -> (String, String, String) {
    (uid(n), to.to_string(), text.to_string())
}

fn waiting(h: &H) -> Vec<(String, bool)> {
    h.core.pending.iter().map(|p| (p.id.clone(), p.replied)).collect()
}

fn not_sent_notice(said: &[String], n: u32) -> bool {
    said.iter().any(|t| t.contains("你剛才的回信沒有寄出去") && t.contains(&uid(n)) && t.contains("不在等你回覆的信裡"))
}

async fn first_closed_second_waits() -> H {
    let mut h = harness(&[("T-乙", "idle"), ("T-甲", "idle")]).await;
    h.forward(mail(1, json!({"from_agent": "W-會計"})), T0).await;
    h.core.on_worker_line(quote(1, "第一版"), T0 + 1).await;
    h.core.tick(LATER).await;
    h.forward(mail(2, json!({"from_agent": "W-業務"})), LATER + 1).await;
    assert_eq!(sent(&h), [one(1, "W-會計", "第一版")]);
    assert_eq!(waiting(&h), [(uid(2), false)]);
    h
}

#[tokio::test]
async fn 引用已結案的信再補一句_寄回那封信的寄件人_不寄給正在等的那位() {
    for line in [quote(1, "金額要改"), named("W/W-會計", 1, "金額要改")] {
        let mut h = first_closed_second_waits().await;
        h.core.on_worker_line(line, LATER + 2).await;
        assert_eq!(sent(&h)[1..], [one(1, "W-會計", "金額要改")]);
        assert_eq!(waiting(&h), [(uid(2), false)]);
        h.core.on_worker_line(quote(2, "這才是給業務的"), LATER + 3).await;
        assert_eq!(sent(&h)[2..], [one(2, "W-業務", "這才是給業務的")]);
    }
}

#[tokio::test]
async fn 引用已結案的信但寫明別的收件人_照寫的收件人寄() {
    let mut h = first_closed_second_waits().await;
    h.core.on_worker_line(named("W/W-老闆", 1, "轉給你看"), LATER + 2).await;
    assert_eq!(sent(&h)[1..], [one(1, "W-老闆", "轉給你看")]);
    assert_eq!(waiting(&h), [(uid(2), false)]);
}

#[tokio::test]
async fn 編號認不得_沒寫收件人就不寄_告訴那個視窗_寫了就照寄() {
    let mut h = first_closed_second_waits().await;
    let before = h.said().len();
    h.core.on_worker_line(quote(77, "編號打錯的內容"), LATER + 2).await;
    assert_eq!(sent(&h).len(), 1);
    let said = h.said()[before..].to_vec();
    assert!(not_sent_notice(&said, 77) && said.iter().any(|t| t.contains("內文開頭：編號打錯的內容")), "{said:?}");
    assert_eq!(waiting(&h), [(uid(2), false)]);
    h.core.on_worker_line(named("W/W-會計", 77, "補寄"), LATER + 3).await;
    assert_eq!(sent(&h)[1..], [one(77, "W-會計", "補寄")]);
}

#[tokio::test]
async fn 引用別的視窗已結案的信_不替它寄() {
    let mut h = harness(&[("T-乙", "idle"), ("T-甲", "idle")]).await;
    h.forward(mail(1, json!({"from_agent": "W-會計", "to_agent": "T-甲"})), T0).await;
    h.core.on_worker_line(res(&reply_block("T-甲", "好")), T0 + 1).await;
    h.core.tick(LATER).await;
    h.forward(mail(2, json!({"from_agent": "W-業務"})), LATER + 1).await;
    let before = h.said().len();
    h.core.on_worker_line(quote(1, "不是我的信"), LATER + 2).await;
    assert_eq!(sent(&h), [one(1, "W-會計", "好")]);
    assert!(not_sent_notice(&h.said()[before..], 1));
}

#[tokio::test]
async fn 重開後只記得最近一位_引用他那封照樣寄給他_更早的不亂寄() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({"from_agent": "W-會計"})), T0).await;
    h.core.on_worker_line(quote(1, "一"), T0 + 1).await;
    h.forward(mail(2, json!({"from_agent": "W-業務"})), T0 + 2).await;
    h.core.on_worker_line(quote(2, "二"), T0 + 3).await;
    h.core.tick(LATER).await;
    assert_eq!(waiting(&h), []);
    let mut b = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), LATER + 1);
    b.refresh_roster(LATER + 1).await;
    b.on_worker_line(quote(2, "二之二"), LATER + 2).await;
    assert_eq!(sent(&h)[2..], [one(2, "W-業務", "二之二")]);
    let before = h.said().len();
    b.on_worker_line(quote(1, "一之二"), LATER + 3).await;
    assert_eq!(sent(&h).len(), 3);
    assert!(not_sent_notice(&h.said()[before..], 1));
}

#[tokio::test]
async fn 告知信超過兩百封_只忘掉最舊的_其他照樣寄回自己的寄件人_重開也一樣() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(900, json!({"from_agent": "W-業務"})), T0).await;
    for n in 1..=201 {
        h.forward(mail(n, json!({"from_agent": format!("W-{n}"), "expects_reply": false})), T0 + u64::from(n)).await;
    }
    h.core.on_worker_line(quote(2, "第二封有問題"), T0 + 300).await;
    h.core.on_worker_line(quote(201, "最後一封也有"), T0 + 301).await;
    assert_eq!(sent(&h), [one(2, "W-2", "第二封有問題"), one(201, "W-201", "最後一封也有")]);
    let before = h.said().len();
    h.core.on_worker_line(quote(1, "忘掉的那封"), T0 + 302).await;
    assert!(not_sent_notice(&h.said()[before..], 1));
    let mut b = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 303);
    b.refresh_roster(T0 + 303).await;
    h.fr.put(mail(202, json!({"from_agent": "W-202", "expects_reply": false})));
    b.pull("test", T0 + 304).await;
    worker_ok(&mut b, &uid(202), T0 + 304).await;
    b.on_worker_line(quote(3, "第三封"), T0 + 305).await;
    let before = h.said().len();
    b.on_worker_line(quote(2, "重開後輪到它最舊"), T0 + 306).await;
    assert_eq!(sent(&h)[2..], [one(3, "W-3", "第三封")]);
    assert!(not_sent_notice(&h.said()[before..], 2));
    assert_eq!(b.pending.iter().map(|p| (p.id.clone(), p.replied)).collect::<Vec<_>>(), [(uid(900), false)]);
}

#[tokio::test]
async fn 引用已結案的群組點名_貼回那個群組_不寄給正在等的那位() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let msg = json!({"seq": 2, "from": "W~W-政策", "from_name": "政策", "trust": "member", "body": "幫我查", "mentions": [], "at": "t", "forMe": {"T-乙": true}});
    h.fr.st.lock().unwrap().rooms = vec![json!({"id": "R1", "name": "專案群", "last_seq": 2, "mine": [{"member": "T~T-乙", "read_seq": 1}], "messages": [msg]})];
    let id = crate::bridge::rooms::room_uuid("R1", 2, "T~T-乙");
    h.core.pull("test", T0).await;
    worker_ok(&mut h.core, &id, T0).await;
    let line = |text: &str| res(&reply_block("T-乙", &format!("[回覆 id={id} → 對方]\n{text}")));
    h.core.on_worker_line(line("查到了"), T0 + 1).await;
    h.core.tick(LATER).await;
    h.forward(mail(2, json!({"from_agent": "W-業務"})), LATER + 1).await;
    h.core.on_worker_line(line("補充一點"), LATER + 2).await;
    let posts: Vec<String> = h.fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].as_str().unwrap().to_string()).collect();
    assert_eq!(posts, ["查到了", "補充一點"]);
    assert!(sent(&h).is_empty());
    assert_eq!(waiting(&h), [(uid(2), false)]);
}
