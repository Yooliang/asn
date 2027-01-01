use super::quota_it::{quota_line, HOUR, RESETS_S, TQ};
use super::*;

const ME: &str = "T-linux";
const MIN: u64 = 60_000;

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
    fn told(&self) -> Vec<(String, String)> {
        self.fr.sent().iter().map(|m| (m["reply_to"].as_str().unwrap_or("").to_string(), m["body"].as_str().unwrap().to_string())).collect()
    }
}

fn ids(sink: &FakeSink) -> Vec<String> {
    sink.said.lock().unwrap().iter().map(|t| t.lines().next().unwrap().split("id=").nth(1).unwrap().split(' ').next().unwrap().to_string()).collect()
}

fn answer(id: &str, text: &str) -> WorkerLine {
    res(&reply_block(ME, &format!("[回覆 id={id} → 對方]\n{text}")))
}

fn failed(text: &str) -> WorkerLine {
    WorkerLine::Line(json!({"type": "result", "is_error": true, "result": text, "duration_ms": 9, "total_cost_usd": 0}).to_string())
}

#[tokio::test]
async fn 額度用完_說明一次_重置後連同後來的信和群組點名都回答() {
    let r = Rig::new();
    let (mut c, sink) = r.boot(TQ).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    c.pull("test", TQ).await;
    c.on_worker_line(quota_line(RESETS_S), TQ + 1_000).await;
    c.on_worker_line(failed("You've hit your limit"), TQ + 1_001).await;
    r.fr.put(mail(2, json!({"to_agent": ME})));
    r.fr.put(mail(3, json!({"to_agent": ME, "from_agent": "W-會計"})));
    r.fr.put(mail(4, json!({"to_agent": ME, "from_agent": "W-總務", "expects_reply": false})));
    let room = r.mention(2);
    c.pull("test", TQ + 2_000).await;
    c.pull("test", TQ + 3_000).await;
    assert_eq!(ids(&sink), [uid(1)]);
    assert_eq!(r.fr.acked(), [uid(1)]);
    let told = r.told();
    assert_eq!(told.iter().map(|t| t.0.clone()).collect::<Vec<_>>(), [uid(1), uid(3)]);
    assert!(told.iter().all(|t| t.1.contains("額度用完") && t.1.contains("重置後會接著回答")), "{told:?}");

    let back = RESETS_S * 1000 + MIN;
    c.tick(back - 1).await;
    assert_eq!(ids(&sink).len(), 1);
    c.tick(back).await;
    assert_eq!(ids(&sink), [uid(1), uid(1)]);
    assert!(sink.said.lock().unwrap()[1].contains("上一輪可能做到一半"));
    c.pull("test", back + 1).await;
    assert_eq!(ids(&sink)[2..], [uid(2), uid(3), uid(4), room.clone()]);
    for (id, text) in [(uid(1), "一"), (uid(2), "二"), (uid(3), "三"), (room, "群")] {
        c.on_worker_line(answer(&id, text), back + 5_000).await;
    }
    assert_eq!(r.told()[2..], [(uid(1), "一".to_string()), (uid(2), "二".to_string()), (uid(3), "三".to_string())]);
    assert_eq!(r.posts(), ["群"]);
}

#[tokio::test]
async fn 再幾分鐘就重置_到時間就接著回答_不會多等一小時() {
    let r = Rig::new();
    let (mut c, sink) = r.boot(TQ).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    c.pull("test", TQ).await;
    c.on_worker_line(quota_line(TQ / 1000 + 300), TQ).await;
    c.on_worker_line(failed("You've hit your limit"), TQ + 1).await;
    c.tick(TQ + 6 * MIN).await;
    assert_eq!(ids(&sink).len(), 2);
}

#[tokio::test]
async fn 登入過期_說明一次_每小時自己再試_好了就接著回答() {
    let r = Rig::new();
    let (mut c, sink) = r.boot(TQ).await;
    let out = || failed("Failed to authenticate: OAuth session expired and could not be refreshed");
    r.fr.put(mail(1, json!({"to_agent": ME})));
    c.pull("test", TQ).await;
    c.on_worker_line(out(), TQ).await;
    assert_eq!(r.told(), [(uid(1), "Claude 登入失效了，信已收到，重新登入後會接著回答。".to_string())]);
    c.tick(TQ + 5 * MIN).await;
    assert_eq!(ids(&sink).len(), 2);
    c.on_worker_line(out(), TQ + 5 * MIN).await;
    c.tick(TQ + 5 * MIN + HOUR - 1).await;
    assert_eq!(ids(&sink).len(), 2);
    c.tick(TQ + 5 * MIN + HOUR).await;
    assert_eq!(ids(&sink).len(), 3);
    c.on_worker_line(answer(&uid(1), "答案"), TQ + 2 * HOUR).await;
    assert_eq!(r.told()[1..], [(uid(1), "答案".to_string())]);
    c.tick(TQ + 9 * HOUR).await;
    assert_eq!(ids(&sink).len(), 3);
}

#[tokio::test]
async fn 暫時出錯_一分鐘後再試一次_還是不行才告訴寄件人() {
    let r = Rig::new();
    let (mut c, sink) = r.boot(TQ).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    c.pull("test", TQ).await;
    c.on_worker_line(failed("API Error: 529 Overloaded"), TQ).await;
    c.tick(TQ + MIN - 1).await;
    assert_eq!((ids(&sink).len(), r.told().len()), (1, 0));
    c.tick(TQ + MIN).await;
    assert_eq!(ids(&sink).len(), 2);
    c.on_worker_line(failed("API Error: 529 Overloaded"), TQ + MIN).await;
    c.tick(TQ + 2 * MIN).await;
    assert_eq!(ids(&sink).len(), 2);
    let told = r.told();
    assert_eq!(told.len(), 1);
    assert!(told[0].0 == uid(1) && told[0].1.contains("收到了，但沒有做完：它暫時出錯，自動再試一次還是沒有成功。這一輪可能做了一半"), "{told:?}");
    c.tick(TQ + 9 * MIN).await;
    assert_eq!((ids(&sink).len(), r.told().len()), (2, 1));
}

#[tokio::test]
async fn _7978_群組點名_暫時出錯再試還是不行_說收到了沒做完_不說沒轉交() {
    let r = Rig::new();
    let (mut c, sink) = r.boot(TQ).await;
    r.mention(2);
    c.pull("test", TQ).await;
    for n in 0..2 {
        c.on_worker_line(failed("API Error: 529 Overloaded"), TQ + n * MIN).await;
        c.tick(TQ + (n + 1) * MIN).await;
    }
    assert_eq!(ids(&sink).len(), 2);
    let posts = r.posts();
    assert_eq!(posts.len(), 1);
    assert!(posts[0].contains("收到了，但沒有做完：") && posts[0].contains("可能做了一半") && !posts[0].contains("沒有轉交"), "{posts:?}");
}

#[tokio::test]
async fn 還在做別則的時候不重交_做完才交() {
    let r = Rig::new();
    let (mut c, sink) = r.boot(TQ).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    r.fr.put(mail(2, json!({"to_agent": ME})));
    c.pull("test", TQ).await;
    c.on_worker_line(failed("API Error: 500"), TQ).await;
    c.on_worker_line(WorkerLine::Line(json!({"type": "system", "subtype": "init"}).to_string()), TQ + 1).await;
    c.tick(TQ + 5 * MIN).await;
    assert_eq!(ids(&sink).len(), 2);
    c.on_worker_line(answer(&uid(2), "二"), TQ + 6 * MIN).await;
    c.tick(TQ + 6 * MIN).await;
    assert_eq!(ids(&sink), [uid(1), uid(2), uid(1)]);
}

#[tokio::test]
async fn 額度用完期間超過一天又重開_留著的信照樣回答() {
    let r = Rig::new();
    let (mut c, _) = r.boot(TQ).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    c.pull("test", TQ).await;
    c.on_worker_line(quota_line(TQ / 1000 + 3 * 86_400), TQ + 1_000).await;
    for h in 1..30 {
        c.tick(TQ + h * HOUR).await;
    }
    assert_eq!(c.pending.len(), 1);
    drop(c);
    let (mut c, sink) = r.boot(TQ + 30 * HOUR).await;
    c.tick(TQ + 71 * HOUR).await;
    assert_eq!((ids(&sink).len(), c.pending.len()), (0, 1));
    c.tick(TQ + 73 * HOUR).await;
    assert_eq!(ids(&sink), [uid(1)]);
    c.on_worker_line(answer(&uid(1), "答案"), TQ + 74 * HOUR).await;
    assert_eq!(r.told().last().unwrap(), &(uid(1), "答案".to_string()));
}

#[tokio::test]
async fn 重開後重交時才碰到額度用完_又重開一次_不算放棄() {
    let r = Rig::new();
    let (mut c, _) = r.boot(TQ).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    c.pull("test", TQ).await;
    drop(c);
    let (mut c, sink) = r.boot(TQ + MIN).await;
    assert_eq!(ids(&sink), [uid(1)]);
    c.on_worker_line(quota_line(RESETS_S), TQ + MIN + 1).await;
    drop(c);
    let (mut c, sink) = r.boot(TQ + 2 * MIN).await;
    assert!(ids(&sink).is_empty());
    c.tick(RESETS_S * 1000 + MIN).await;
    assert_eq!(ids(&sink), [uid(1)]);
    assert_eq!(r.told().len(), 1);
}

#[tokio::test]
async fn 正在答群組時額度用完_不寄私信給問的人_重置後答案貼回群組() {
    let r = Rig::new();
    let (mut c, sink) = r.boot(TQ).await;
    let room = r.mention(2);
    c.pull("test", TQ).await;
    assert_eq!(ids(&sink), [room.clone()]);
    c.on_worker_line(quota_line(RESETS_S), TQ + 1_000).await;
    c.on_worker_line(failed("You've hit your limit"), TQ + 1_001).await;
    assert!(r.told().is_empty() && r.posts().is_empty(), "{:?}", r.told());
    let back = RESETS_S * 1000 + MIN;
    c.tick(back).await;
    c.on_worker_line(answer(&room, "群"), back + 1).await;
    assert_eq!(r.posts(), ["群"]);
    assert!(r.told().is_empty());
}

#[tokio::test]
async fn 額度用完期間重開三次_同一個人只收到一則_沒到時間不再試_到了就接著回答() {
    let r = Rig::new();
    let (mut c, _) = r.boot(TQ).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    c.pull("test", TQ).await;
    c.on_worker_line(quota_line(RESETS_S), TQ + 1_000).await;
    c.on_worker_line(failed("You've hit your limit"), TQ + 1_001).await;
    for n in 1..4u64 {
        drop(c);
        let at = TQ + n * MIN;
        let (d, sink) = r.boot(at).await;
        c = d;
        c.tick(at + 1_000).await;
        c.pull("test", at + 2_000).await;
        assert_eq!((ids(&sink).len(), r.told().len()), (0, 1), "第 {n} 次");
    }
    r.fr.put(mail(2, json!({"to_agent": ME})));
    c.pull("test", TQ + 5 * MIN).await;
    assert_eq!(r.told().len(), 1);
    drop(c);

    let back = RESETS_S * 1000 + HOUR;
    let (mut c, sink) = r.boot(back).await;
    c.tick(back + 1).await;
    c.pull("test", back + 2).await;
    assert_eq!(ids(&sink), [uid(1), uid(2)]);
    c.on_worker_line(answer(&uid(1), "一"), back + 5_000).await;
    c.on_worker_line(answer(&uid(2), "二"), back + 6_000).await;
    assert_eq!(r.told()[1..], [(uid(1), "一".to_string()), (uid(2), "二".to_string())]);
}

#[tokio::test]
async fn 登入過期期間重開_馬上再試一次_還沒好也不再說一次() {
    let r = Rig::new();
    let (mut c, _) = r.boot(TQ).await;
    let out = || failed("Failed to authenticate: OAuth session expired and could not be refreshed");
    r.fr.put(mail(1, json!({"to_agent": ME})));
    c.pull("test", TQ).await;
    c.on_worker_line(out(), TQ).await;
    drop(c);
    let (mut c, sink) = r.boot(TQ + MIN).await;
    c.tick(TQ + MIN + 1).await;
    assert_eq!(ids(&sink), [uid(1)]);
    c.on_worker_line(out(), TQ + 2 * MIN).await;
    assert_eq!(r.told().len(), 1);
}

#[tokio::test]
async fn 重置後第一次碰到暫時出錯或程式掛掉_都還會再試一次() {
    for crash in [false, true] {
        let r = Rig::new();
        let (mut c, sink) = r.boot(TQ).await;
        r.fr.put(mail(1, json!({"to_agent": ME})));
        c.pull("test", TQ).await;
        c.on_worker_line(quota_line(RESETS_S), TQ).await;
        c.on_worker_line(failed("You've hit your limit"), TQ + 1).await;
        let mut t = RESETS_S * 1000 + MIN;
        c.tick(t).await;
        assert_eq!(ids(&sink).len(), 2);
        for (handed, told) in [(3, 1), (3, 2)] {
            if crash {
                c.on_worker_line(WorkerLine::Exited(None), t + 1).await;
                c.on_worker_line(WorkerLine::Started(2), t + 2).await;
            } else {
                c.on_worker_line(failed("API Error: 529 Overloaded"), t + 1).await;
            }
            t += MIN + 1;
            c.tick(t).await;
            assert_eq!((ids(&sink).len(), r.told().len()), (handed, told), "掛掉={crash}");
        }
    }
}

#[tokio::test]
async fn 停超過一天_重開後夥伴還沒起來_不會先被清掉() {
    let r = Rig::new();
    let (mut c, _) = r.boot(TQ).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    c.pull("test", TQ).await;
    c.pending[0].state = State::Notified;
    c.pending[0].notified_at = Some(TQ);
    c.flush();
    drop(c);
    let at = TQ + 30 * HOUR;
    let sink = Arc::new(FakeSink::default());
    let mut c = new_core(&r.fr, r.work.path(), r.sessions.path(), sink.clone(), at);
    c.cfg.respond = Some(ME.into());
    c.cfg.default_agent = String::new();
    c.refresh_roster(at).await;
    c.tick(at + 1_000).await;
    c.on_worker_line(WorkerLine::Started(1), at + 6_000).await;
    assert_eq!(ids(&sink), [uid(1)]);
}

#[tokio::test]
async fn _8734_時間往回調_暫時出錯的下一輪就再試_不等時鐘追上() {
    let r = Rig::new();
    let (mut c, sink) = r.boot(TQ).await;
    r.fr.put(mail(1, json!({"to_agent": ME})));
    c.pull("test", TQ + 8 * HOUR).await;
    c.on_worker_line(failed("API Error: 529 Overloaded"), TQ + 8 * HOUR).await;
    c.clock_back(8 * HOUR, TQ);
    c.tick(TQ + 1_000).await;
    assert_eq!(ids(&sink).len(), 2);
}

#[tokio::test]
async fn _8734_時間往回調_額度重置時間照後台給的_沒給時間的一小時後就再試() {
    let unknown = || WorkerLine::Line(json!({"type": "rate_limit_event", "rate_limit_info": {"status": "rejected", "rateLimitType": "five_hour"}}).to_string());
    for (line, after, tries) in [(quota_line(RESETS_S), HOUR + 1_000, 1), (unknown(), HOUR + 1_000, 2)] {
        let r = Rig::new();
        let (mut c, sink) = r.boot(TQ).await;
        r.fr.put(mail(1, json!({"to_agent": ME})));
        c.pull("test", TQ).await;
        c.on_worker_line(line, TQ + 1_000).await;
        c.on_worker_line(failed("You've hit your limit"), TQ + 1_001).await;
        let back = TQ + 2_000 - 8 * HOUR;
        c.clock_back(8 * HOUR, back);
        c.tick(back + after).await;
        assert_eq!(ids(&sink).len(), tries);
    }
}
