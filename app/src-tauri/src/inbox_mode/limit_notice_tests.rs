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
    cfg: InboxCfg,
}

fn desk(engine: &str) -> Desk {
    let answer = Arc::new(AtomicU16::new(200));
    let status = answer.clone();
    let fake = Fake::start(move |req: &Req, _| match (req.action().as_str(), status.load(Ordering::SeqCst)) {
        ("send", code) if code != 200 => Resp::json(code, json!({ "error": "no" })),
        ("inbox", _) => Resp::ok(json!({ "messages": [] })),
        _ => Resp::ok(json!({ "ok": true, "id": "x" })),
    });
    let dir = tempfile::tempdir().unwrap();
    let cfg = InboxCfg { engine: engine.into(), roster_ms: 60, ..cfg_for(dir.path(), "皮皮") };
    Desk { dir, fake, answer, cfg }
}

impl Desk {
    fn api(&self) -> Relay {
        Relay::new(self.fake.url(), "k".into(), "T".into(), "T".into())
    }

    async fn told(&self) -> Vec<Value> {
        limit_notice::tell(&self.api(), &self.cfg, &|_: &str| {}).await;
        self.fake.of("send").iter().map(|r| r.json()).collect()
    }

    fn limited(&self, login: bool, until: Option<u64>) {
        report::change(self.dir.path(), |r| r.limited(login, until, now_ms())).unwrap();
    }
}

#[tokio::test]
async fn _9240_額度用完_告訴每個等回信的人一次_不等回信的_做完的_很早的不打擾() {
    let d = desk("muse");
    let mut room = mail("room:g1:3:T~皮皮", "戊", 0, json!(true));
    room["room"] = json!("g1");
    put(d.dir.path(), &[mail("aaaaaaaa-1", "甲", 1, json!(true)), mail("aaaaaaaa-2", "甲", 0, json!(true)), mail("aaaaaaaa-3", "乙", 0, json!(false)), mail("aaaaaaaa-4", "丙", 0, Value::Null), mail("aaaaaaaa-5", "丁", 0, json!(true)), mail("aaaaaaaa-6", "己", 30, json!(true)), room]);
    mark_done(d.dir.path(), "aaaaaaaa-5", "2027-01-01T00:00:00Z").unwrap();
    assert!(d.told().await.is_empty(), "沒有用完不寄");
    d.limited(false, None);
    let sent = d.told().await;
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!((sent[0]["to_agent"].as_str(), sent[0]["reply_to"].as_str(), sent[0]["expects_reply"].as_bool(), sent[0]["from_agent"].as_str()), (Some("甲"), Some("aaaaaaaa-1"), Some(false), Some("皮皮")));
    assert_eq!(sent[0]["body"], "皮皮 額度用完，還不知道什麼時候恢復；信已收到，恢復後會處理。");
    assert_eq!(d.told().await.len(), 1, "同一次只說一次");
    put(d.dir.path(), &[mail("aaaaaaaa-1", "甲", 1, json!(true)), mail("bbbbbbbb-1", "庚", 0, json!(true))]);
    assert_eq!(d.told().await.len(), 2, "後來才寄來的也告訴他");
    report::change(d.dir.path(), report::Report::fine).unwrap();
    tokio::time::sleep(Duration::from_millis(5)).await;
    d.limited(true, None);
    let again = d.told().await;
    assert_eq!(again.len(), 4, "又一次用完要再說");
    assert!(again[3]["body"].as_str().unwrap().contains("登入失效"));
}

#[tokio::test]
async fn _9240_後台忙不過來就下次再說_說不進去的不一直試() {
    let d = desk("muse");
    put(d.dir.path(), &[mail("aaaaaaaa-1", "甲", 0, json!(true)), mail("aaaaaaaa-2", "乙", 0, json!(true))]);
    d.limited(false, Some(now_ms() + 60 * MIN));
    d.answer.store(429, Ordering::SeqCst);
    assert_eq!(d.told().await.len(), 1, "先停，不接著打");
    d.answer.store(403, Ordering::SeqCst);
    assert_eq!(d.told().await.len(), 3);
    d.answer.store(200, Ordering::SeqCst);
    assert_eq!(d.told().await.len(), 3, "對方收不了的不重試");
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
        tests_wait(|| !d.fake.of("send").is_empty() && rosters().iter().any(|b| b["agents"][0]["status"] == "quota")).await;
        let more = rosters().len() + 2;
        tests_wait(|| rosters().len() >= more).await;
        report::change(d.dir.path(), report::Report::fine).unwrap();
        let more = rosters().len() + 2;
        tests_wait(|| rosters().len() >= more).await;
        stop.notify_one();
        tokio::time::timeout(Duration::from_secs(3), run).await.unwrap().unwrap();
        assert_eq!(d.fake.of("send").len(), 1);
        let got: Vec<(Value, Value)> = holds().iter().map(|b| (b["inbox_hold_until"].clone(), b["inbox_hold_count"].clone())).collect();
        let want = [(json!(until), json!(0)), (Value::Null, Value::Null)];
        assert_eq!(got, if engine == "claude" { want.to_vec() } else { vec![] }, "變了才說一次；後台那句寫的是 Claude，別家不送");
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
    said.fine();
    assert_eq!(hold(&said, 2_000), Some(json!({ "inbox_hold_until": null })));
    said.fine();
    assert!(hold(&said, 2_000).is_some(), "再說一次好了也不會忘記");
    assert_eq!(hold(&said, 1_000 + 60 * MIN), None);
}
