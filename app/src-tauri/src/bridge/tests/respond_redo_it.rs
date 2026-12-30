use super::*;

const ME: &str = "T-linux";

struct Rig {
    fr: FakeRelay,
    work: tempfile::TempDir,
    sessions: tempfile::TempDir,
}

impl Rig {
    fn new() -> Rig {
        Rig { fr: FakeRelay::start(), work: tempfile::tempdir().unwrap(), sessions: tempfile::tempdir().unwrap() }
    }
    async fn boot(&self, now: u64) -> (Core, Arc<FakeSink>) {
        let sink = Arc::new(FakeSink::default());
        let mut core = new_core(&self.fr, self.work.path(), self.sessions.path(), sink.clone(), now);
        core.cfg.respond = Some(ME.into());
        core.cfg.default_agent = String::new();
        core.on_worker_line(WorkerLine::Started(1), now).await;
        core.refresh_roster(now).await;
        (core, sink)
    }
    fn mention(&self, seq: u64) -> String {
        let msg = json!({"seq": seq, "from": "W~W-政策", "from_name": "政策", "trust": "member", "body": "幫我查", "mentions": [], "at": "t", "forMe": {ME: true}});
        self.fr.st.lock().unwrap().rooms = vec![json!({"id": "R1", "name": "專案群", "last_seq": seq, "mine": [{"member": format!("T~{ME}"), "read_seq": 1}], "messages": [msg]})];
        crate::bridge::rooms::room_uuid("R1", seq, &format!("T~{ME}"))
    }
    fn posts(&self) -> Vec<String> {
        self.fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].as_str().unwrap().to_string()).collect()
    }
}

fn said(sink: &FakeSink) -> Vec<String> {
    sink.said.lock().unwrap().clone()
}

fn answer(id: &str, text: &str) -> WorkerLine {
    res(&reply_block(ME, &format!("[回覆 id={id} → 對方]\n{text}")))
}

#[tokio::test]
async fn 重開前沒答完的信和群組點名_重開後再交一次_答了就寄回() {
    let r = Rig::new();
    let (mut a, _) = r.boot(T0).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    let room = r.mention(2);
    a.pull("test", T0).await;
    assert_eq!(r.fr.acked(), [uid(1)]);
    drop(a);

    let (mut b, sink) = r.boot(T0 + 60_000).await;
    let s = said(&sink);
    assert_eq!(s.len(), 2);
    assert!(s[0].contains(&format!("id={}", uid(1))) && s[0].contains("內文-1") && s[0].contains("上一輪可能做到一半"), "{}", s[0]);
    assert!(s[0].contains(&format!("nonce={}", b.parser.nonce)));
    assert!(s[1].contains(&format!("id={room}")) && s[1].contains("幫我查") && s[1].contains("<<<MAIL\n[ASN_HEAD]\n") && s[1].contains("\n群組：專案群\n"), "{}", s[1]);
    b.on_worker_line(answer(&uid(1), "信的答案"), T0 + 61_000).await;
    b.on_worker_line(answer(&room, "群組的答案"), T0 + 62_000).await;
    assert_eq!(r.fr.sent().iter().map(|m| m["body"].as_str().unwrap().to_string()).collect::<Vec<_>>(), ["信的答案"]);
    assert_eq!(r.posts(), ["群組的答案"]);
    drop(b);

    let (_c, sink) = r.boot(T0 + 120_000).await;
    assert!(said(&sink).is_empty());
}

#[tokio::test]
async fn 夥伴程式自己掛掉再起來_也再交一次_第二次還沒答完就告訴寄件人() {
    let r = Rig::new();
    let (mut a, sink) = r.boot(T0).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    a.pull("test", T0).await;
    a.on_worker_line(WorkerLine::Exited(None), T0 + 1_000).await;
    a.on_worker_line(WorkerLine::Started(2), T0 + 2_000).await;
    assert_eq!(said(&sink).len(), 2);
    assert!(r.fr.sent().is_empty());
    a.on_worker_line(WorkerLine::Exited(None), T0 + 3_000).await;
    a.on_worker_line(WorkerLine::Started(3), T0 + 3_000).await;
    assert_eq!(said(&sink).len(), 2);
    let s = r.fr.sent();
    assert_eq!(s.len(), 1);
    assert_eq!(s[0]["reply_to"], uid(1));
    assert_eq!(s[0]["body"], format!("[收發室] {ME} 收到了，但沒有做完：它的程式中途結束了，自動再試一次還是沒有做完。這一輪可能做了一半，再寄一次之前先看一下。"));
    assert!(a.pending.is_empty());
    a.on_worker_line(WorkerLine::Exited(None), T0 + 4_000).await;
    a.on_worker_line(WorkerLine::Started(4), T0 + 4_000).await;
    assert_eq!((said(&sink).len(), r.fr.sent().len()), (2, 1));
}

#[tokio::test]
async fn _7978_群組點名_程式兩次中途結束_說收到了沒做完_不說沒轉交() {
    let r = Rig::new();
    let (mut a, sink) = r.boot(T0).await;
    r.mention(2);
    a.pull("test", T0).await;
    for n in 2..4u64 {
        a.on_worker_line(WorkerLine::Exited(None), T0 + n * 1_000).await;
        a.on_worker_line(WorkerLine::Started(n as u32), T0 + n * 1_000).await;
    }
    assert_eq!(said(&sink).len(), 2);
    assert_eq!(r.posts(), [format!("（收發室）群組訊息 #2 {ME} 收到了，但沒有做完：它的程式中途結束了。這一輪可能做了一半，先看一下再重新點名。")]);
}

#[tokio::test]
async fn 答案還沒寄出去就被關掉_重開後再問一次() {
    let r = Rig::new();
    let (mut a, _) = r.boot(T0).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    a.pull("test", T0).await;
    a.pending[0].replied = true;
    a.flush();
    drop(a);
    let (mut b, sink) = r.boot(T0 + 1_000).await;
    assert_eq!(said(&sink).len(), 1);
    b.on_worker_line(answer(&uid(1), "答案"), T0 + 2_000).await;
    assert_eq!(r.fr.sent().len(), 1);
}

#[tokio::test]
async fn 不用回的信和一般視窗的信_重開不重交() {
    let r = Rig::new();
    let (mut a, _) = r.boot(T0).await;
    r.fr.put(mail(1, json!({"to_agent": ME, "expects_reply": false})));
    a.pull("test", T0).await;
    drop(a);
    let (_b, sink) = r.boot(T0 + 1_000).await;
    assert!(said(&sink).is_empty());
    let mut h = harness(&[("T-甲", "idle")]).await;
    h.forward(mail(2, json!({"to_agent": "T-甲"})), T0).await;
    let n = h.said().len();
    h.core.on_worker_line(WorkerLine::Started(9), T0 + 1_000).await;
    assert_eq!(h.said().len(), n);
}

#[tokio::test]
async fn 剛交給新的夥伴程式_開好的消息才到_不會再交一次() {
    let r = Rig::new();
    let (mut a, sink) = r.boot(T0).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    a.pull("test", T0).await;
    a.on_worker_line(WorkerLine::Started(2), T0 + 100).await;
    assert_eq!(said(&sink).len(), 1);
}

#[tokio::test]
async fn 答案寄到了才被關掉_重答的那封帶同一個編號_後台只收一份() {
    let r = Rig::new();
    let (mut a, _) = r.boot(T0).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    a.pull("test", T0).await;
    let f = r.work.path().join("pending.json");
    let before = std::fs::read(&f).unwrap();
    a.on_worker_line(answer(&uid(1), "答案"), T0 + 1_000).await;
    a.on_worker_line(answer(&uid(1), "補充"), T0 + 1_001).await;
    drop(a);
    std::fs::write(&f, before).unwrap();
    let (mut b, _) = r.boot(T0 + 2_000).await;
    b.on_worker_line(answer(&uid(1), "再答一次"), T0 + 3_000).await;
    let ids: Vec<String> = r.fr.sent().iter().map(|m| m["client_id"].as_str().unwrap().to_string()).collect();
    assert_eq!(ids.len(), 3);
    assert_eq!(ids[0], ids[2]);
    assert_ne!(ids[0], ids[1]);
}

#[tokio::test]
async fn 一個回答分好幾則寄_每則編號不同_重答時照樣對得上() {
    let r = Rig::new();
    let (mut a, _) = r.boot(T0).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    a.pull("test", T0).await;
    let f = r.work.path().join("pending.json");
    let before = std::fs::read(&f).unwrap();
    a.respond_parts_for_test(&uid(1), &["第一則", "第二則", "第三則"]).await;
    drop(a);
    std::fs::write(&f, before).unwrap();
    let (mut b, _) = r.boot(T0 + 2_000).await;
    b.respond_parts_for_test(&uid(1), &["第一則", "第二則"]).await;
    let ids: Vec<String> = r.fr.sent().iter().map(|m| m["client_id"].as_str().unwrap().to_string()).collect();
    assert_eq!(ids[..3].iter().collect::<std::collections::HashSet<_>>().len(), 3);
    assert_eq!(ids[..2], ids[3..]);
}
