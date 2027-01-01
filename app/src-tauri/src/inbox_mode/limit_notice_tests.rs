use super::tests::cfg_for;
use super::*;
use crate::cli::testsupport::{Fake, Req, Resp};
use serde_json::json;
use std::sync::atomic::{AtomicU16, Ordering};

const MIN: u64 = 60_000;

fn mail(id: &str, from: &str, minutes_ago: u64, asks: Value) -> Value {
    json!({ "id": id, "from_node": "W", "from_agent": from, "to_agent": "皮皮", "body": "x", "expects_reply": asks, "received_at": crate::cli::iso(now_ms() - minutes_ago * MIN) })
}

fn put(dir: &Path, mails: &[Value]) {
    let lines: String = mails.iter().map(|m| format!("{m}\n")).collect();
    std::fs::write(dir.join(INBOX_FILE), lines).unwrap();
}

struct Desk {
    dir: tempfile::TempDir,
    fake: Fake,
    answer: Arc<AtomicU16>,
    memo: std::cell::RefCell<limit_notice::Told>,
    cfg: InboxCfg,
}

fn desk(engine: &str) -> Desk {
    let answer = Arc::new(AtomicU16::new(200));
    let status = answer.clone();
    let fake = Fake::start(move |req: &Req, _| match (req.action().as_str(), status.load(Ordering::SeqCst)) {
        ("bridge_notice", 409) => Resp::json(409, json!({ "error": "cross_account" })),
        ("bridge_notice", 422) => Resp::json(422, json!({ "error": "not_sent" })),
        ("bridge_notice", code) if code != 200 => Resp::json(code, json!({ "error": "no" })),
        ("inbox", _) => Resp::ok(json!({ "messages": [] })),
        _ => Resp::ok(json!({ "ok": true, "id": "x" })),
    });
    let dir = tempfile::tempdir().unwrap();
    let cfg = InboxCfg { engine: engine.into(), roster_ms: 60, ..cfg_for(dir.path(), "皮皮") };
    Desk { dir, fake, answer, cfg, memo: Default::default() }
}

impl Desk {
    fn api(&self) -> Relay {
        Relay::new(self.fake.url(), "k".into(), "T".into(), "T".into())
    }

    async fn told(&self) -> Vec<Value> {
        limit_notice::tell(&self.api(), &self.cfg, &mut self.memo.borrow_mut(), &|_: &str| {}).await;
        self.sent("bridge_notice")
    }

    fn sent(&self, action: &str) -> Vec<Value> {
        self.fake.of(action).iter().map(|r| r.json()).collect()
    }

    fn fine(&self) {
        report::change(self.dir.path(), |r| r.fine(now_ms())).unwrap();
    }

    fn limited(&self, login: bool, until: Option<u64>) {
        report::change(self.dir.path(), |r| r.limited(login, until, now_ms())).unwrap();
    }
}

#[tokio::test]
async fn _9240_額度用完_告訴每個等回信的人一次_不等回信的_做完的_很早的不打擾() {
    let d = desk("muse");
    let mut room = mail("room:g1:3:T~皮皮", "戊", 0, json!(true));
    (room["room"], room["room_name"]) = (json!("g1"), Value::Null);
    let mut first = mail("aaaaaaaa-1", "甲", 1, json!(true));
    (first["room"], first["seq"]) = (json!("dm-0123456789abcdef0123"), json!(4));
    put(d.dir.path(), &[first, mail("aaaaaaaa-2", "甲", 0, json!(true)), mail("aaaaaaaa-3", "乙", 0, json!(false)), mail("aaaaaaaa-4", "丙", 0, Value::Null), mail("aaaaaaaa-5", "丁", 0, json!(true)), mail("aaaaaaaa-6", "己", 7 * 60, json!(true)), room]);
    mark_done(d.dir.path(), "aaaaaaaa-5", "2027-01-01T00:00:00Z").unwrap();
    assert!(d.told().await.is_empty(), "沒有用完不寄");
    d.limited(false, None);
    let sent = d.told().await;
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(sent[0], json!({ "to_node": "W", "to_agent": "甲", "reply_to": "aaaaaaaa-1", "body": "皮皮 額度用完，還不知道什麼時候恢復；信已收到，恢復後會處理。" }));
    assert_eq!(d.told().await.len(), 1, "同一次只說一次");
    put(d.dir.path(), &[mail("aaaaaaaa-1", "甲", 1, json!(true)), mail("bbbbbbbb-1", "庚", 0, json!(true))]);
    assert_eq!(d.told().await.len(), 2, "後來才寄來的也告訴他");
    d.fine();
    tokio::time::sleep(Duration::from_millis(5)).await;
    d.limited(true, None);
    let again = d.told().await;
    assert_eq!(again.len(), 4, "又一次用完要再說");
    assert!(again[3]["body"].as_str().unwrap().contains("登入失效"));
    assert!(d.fake.of("send").is_empty(), "走系統通知，不算回信");
}

#[tokio::test]
async fn _9240_正在做的那封早一點寄來也告訴他_回過的不說() {
    let home = tempfile::tempdir().unwrap();
    let mut d = desk("muse");
    d.cfg.dir = home.path().join("inbox");
    std::fs::create_dir(&d.cfg.dir).unwrap();
    put(&d.cfg.dir, &[mail("aaaaaaaa-1", "甲", 90, json!(true)), mail("aaaaaaaa-2", "乙", 5, json!(true))]);
    std::fs::create_dir(home.path().join("replied")).unwrap();
    std::fs::write(home.path().join("replied/aaaaaaaa-2"), "1").unwrap();
    report::change(&d.cfg.dir, |r| r.limited(false, None, now_ms())).unwrap();
    let sent = d.told().await;
    assert_eq!(sent.iter().map(|b| b["reply_to"].as_str().unwrap()).collect::<Vec<_>>(), ["aaaaaaaa-1"]);
}

#[tokio::test]
async fn _9240_系統通知送不到別的帳號就照一般的信寄_不掛在原信底下() {
    let d = desk("muse");
    put(d.dir.path(), &[mail("aaaaaaaa-1", "甲", 0, json!(true))]);
    d.answer.store(409, Ordering::SeqCst);
    d.limited(false, None);
    d.told().await;
    d.told().await;
    let sent = d.sent("send");
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!((sent[0]["to_node"].as_str(), sent[0]["to_agent"].as_str(), sent[0]["expects_reply"].as_bool(), sent[0]["from_agent"].as_str()), (Some("W"), Some("甲"), Some(false), Some("皮皮")));
    assert!(sent[0]["reply_to"].is_null() && sent[0]["client_id"].as_str().is_some_and(|id| id.len() == 36), "{}", sent[0]);
}

#[tokio::test]
async fn _9240_對方不能收信時不改用舊寫法再寄() {
    let d = desk("muse");
    put(d.dir.path(), &[mail("aaaaaaaa-1", "甲", 0, json!(true))]);
    d.answer.store(422, Ordering::SeqCst);
    d.limited(false, None);
    for _ in 0..2 {
        assert_eq!(d.told().await.len(), 1);
    }
    assert!(d.sent("send").is_empty());
}

#[tokio::test]
async fn _9240_告訴過誰存不下_橋沒重開就不會一直寄() {
    let d = desk("muse");
    std::fs::create_dir(d.dir.path().join("limit-told.json")).unwrap();
    put(d.dir.path(), &[mail("aaaaaaaa-1", "甲", 0, json!(true))]);
    d.limited(false, None);
    for _ in 0..3 {
        assert_eq!(d.told().await.len(), 1);
    }
}

#[tokio::test]
async fn _9240_登入失效隔很久又回報一次_還是同一次() {
    let d = desk("muse");
    put(d.dir.path(), &[mail("aaaaaaaa-1", "甲", 0, json!(true))]);
    report::change(d.dir.path(), |r| r.limited(true, None, now_ms() - 120 * MIN)).unwrap();
    assert_eq!(d.told().await.len(), 1);
    d.limited(true, None);
    assert_eq!(d.told().await.len(), 1);
}

#[tokio::test]
async fn _9240_後台忙不過來就下次再說_說不進去的不一直試() {
    let d = desk("muse");
    put(d.dir.path(), &[mail("aaaaaaaa-1", "甲", 0, json!(true)), mail("aaaaaaaa-2", "乙", 0, json!(true))]);
    d.limited(false, Some(now_ms() + 60 * MIN));
    for (tries, busy) in [429, 500, 503].into_iter().enumerate() {
        d.answer.store(busy, Ordering::SeqCst);
        assert_eq!(d.told().await.len(), tries + 1, "先停，不接著打");
    }
    d.answer.store(403, Ordering::SeqCst);
    assert_eq!(d.told().await.len(), 5);
    d.answer.store(200, Ordering::SeqCst);
    assert_eq!(d.told().await.len(), 5, "對方收不了的不重試");
}

#[tokio::test]
async fn _9240_橋收信時就會說_claude_的額度用完也跟後台說_好讓本人收到通知() {
    for engine in ["claude", "muse"] {
        let d = desk(engine);
        put(d.dir.path(), &[mail("aaaaaaaa-1", "甲", 0, json!(true))]);
        let stop = Arc::new(Notify::new());
        let cfg = InboxCfg { roster_ms: 60, engine: engine.into(), ..cfg_for(d.dir.path(), "皮皮") };
        let run = tokio::spawn(run_loop(Arc::new(d.api()), InboxStore::open(d.dir.path()).unwrap(), cfg, Arc::new(BridgeLog::new(None)), Arc::new(Notify::new()), stop.clone()));
        let rosters = || d.fake.of("roster").iter().map(|r| r.json()).collect::<Vec<_>>();
        let holds = || rosters().iter().filter(|b| b.get("inbox_hold_until").is_some()).cloned().collect::<Vec<_>>();
        let until = now_ms() + 60 * MIN;
        tests_wait(|| rosters().len() >= 2).await;
        d.limited(false, Some(until));
        tests_wait(|| !d.fake.of("bridge_notice").is_empty() && rosters().iter().any(|b| b["agents"][0]["status"] == "quota")).await;
        let more = rosters().len() + 2;
        tests_wait(|| rosters().len() >= more).await;
        d.fine();
        let more = rosters().len() + 2;
        tests_wait(|| rosters().len() >= more).await;
        stop.notify_one();
        tokio::time::timeout(Duration::from_secs(3), run).await.unwrap().unwrap();
        assert_eq!(d.fake.of("bridge_notice").len(), 1);
        let got: Vec<(Value, Value)> = holds().iter().map(|b| (b["inbox_hold_until"].clone(), b["inbox_hold_count"].clone())).collect();
        let want = [(json!(until), json!(1)), (Value::Null, Value::Null)];
        assert_eq!(got, if engine == "claude" { want.to_vec() } else { vec![] }, "變了才說一次；後台那句寫的是 Claude，別家不送");
    }
}

#[tokio::test]
async fn _9240_收信那一拍和名單那一拍_各自都會說() {
    for (poll_ms, roster_ms) in [(60, 3_600_000), (3_600_000, 60)] {
        let d = desk("muse");
        put(d.dir.path(), &[mail("aaaaaaaa-1", "甲", 0, json!(true))]);
        let stop = Arc::new(Notify::new());
        let cfg = InboxCfg { poll_ms, roster_ms, engine: "muse".into(), ..cfg_for(d.dir.path(), "皮皮") };
        let run = tokio::spawn(run_loop(Arc::new(d.api()), InboxStore::open(d.dir.path()).unwrap(), cfg, Arc::new(BridgeLog::new(None)), Arc::new(Notify::new()), stop.clone()));
        tests_wait(|| !d.fake.of("inbox").is_empty() && !d.fake.of("roster").is_empty()).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        d.limited(false, None);
        tests_wait(|| !d.fake.of("bridge_notice").is_empty()).await;
        stop.notify_one();
        tokio::time::timeout(Duration::from_secs(3), run).await.unwrap().unwrap();
    }
}

async fn tests_wait(ok: impl Fn() -> bool) {
    for _ in 0..200 {
        if ok() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("等不到");
}

#[test]
fn _9240_登入失效一直沒處理_跟後台說的時間不會先到期() {
    let d = tempfile::tempdir().unwrap();
    let hour = 60 * MIN;
    let said = report::Report { limit: Some(report::Limit { login: true, at: 1_000, until: 1_000 + hour, known: false }), ..Default::default() };
    let at = |now: u64| limit_notice::hold("claude", &said, d.path(), d.path(), now).unwrap();
    let first = at(1_000);
    assert_eq!(first["inbox_hold_kind"], "auth");
    assert_eq!(at(1_000 + 5 * hour), first, "沒變就不用再送");
    let next = 1_000 + 6 * hour + MIN;
    assert!(first["inbox_hold_until"].as_u64().unwrap() > next && at(next)["inbox_hold_until"].as_u64().unwrap() > next + 5 * hour);
}

#[test]
fn _9240_重開以後才說好了_後台先前記的時間也清掉_過了就不用說() {
    let d = tempfile::tempdir().unwrap();
    let mut said = report::Report::default();
    let hold = |said: &report::Report, now: u64| limit_notice::hold("claude", said, d.path(), d.path(), now);
    assert_eq!(hold(&said, 1_000), None, "沒用完過的名單跟以前一樣");
    said.limited(false, Some(1_000 + 60 * MIN), 1_000);
    said.fine(1_500);
    assert_eq!(hold(&said, 2_000), Some(json!({ "inbox_hold_until": null })));
    said.fine(1_600);
    assert!(hold(&said, 2_000).is_some(), "再說一次好了也不會忘記");
    assert_eq!(hold(&said, 1_000 + 60 * MIN), None);
    said.limited(true, None, 1_000);
    said.fine(1_000 + 120 * MIN);
    assert!(hold(&said, 1_000 + 121 * MIN).is_some(), "登入失效兩小時後才好，後台還記著六小時");
}
