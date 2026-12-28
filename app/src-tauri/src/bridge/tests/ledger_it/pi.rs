use super::*;
use crate::bridge::engines::{self, EngineCtx, EngineEvent, EngineSet, PidBook};

const PI: &str = "n:T/pi-demo";
const SID: &str = "019aaaaa-bbbb";
const MIN: u64 = 60_000;
const GONE: u32 = 4_000_000;
const NEW: u64 = engines::pi_letters::LETTERS_EXT;

struct Desk {
    h: H,
    home: tempfile::TempDir,
    set: Arc<EngineSet>,
    rx: tokio::sync::mpsc::UnboundedReceiver<EngineEvent>,
}

fn engines_at(home: &std::path::Path, work: &std::path::Path) -> (Arc<EngineSet>, tokio::sync::mpsc::UnboundedReceiver<EngineEvent>) {
    let (events, rx) = tokio::sync::mpsc::unbounded_channel::<EngineEvent>();
    let ctx = EngineCtx { log: Arc::new(|_| {}), work_dir: work.to_path_buf(), home: home.to_path_buf(), agents_file: work.join("agents.json"), env: Arc::new(vec![]), events, notify: Arc::new(|_| {}), pids: PidBook::new(work), data_dir: None, handoff_dir: None };
    (engines::build(&ctx, Some("pi")).unwrap(), rx)
}

impl Desk {
    async fn new(ext: u64) -> Desk {
        let mut h = harness(&[]).await;
        h.fr.pair(&[(PI, "pi-demo")]);
        let home = tempfile::tempdir().unwrap();
        let (set, rx) = engines_at(home.path(), h.work.path());
        h.core.set_engines(set.clone());
        let mut d = Desk { h, home, set, rx };
        d.window(ext, std::process::id()).await;
        d.h.core.pull("startup", T0 + 1).await;
        d
    }

    async fn window(&mut self, ext: u64, pid: u32) {
        let dir = engines::pi::windows_dir(self.home.path());
        std::fs::create_dir_all(&dir).unwrap();
        let rec = json!({ "v": 1, "engine": "pi", "ext": ext, "sessionId": SID, "name": "pi-demo", "pid": pid, "cwd": "D:/g/demo", "state": "idle", "at": crate::heartbeat::now_ms() });
        std::fs::write(dir.join(format!("{SID}.json")), rec.to_string()).unwrap();
        self.set.refresh_all().await;
        self.h.core.refresh_roster(T0).await;
    }

    async fn pull(&mut self, now: u64) {
        self.h.core.pull("poll", now).await;
        while let Ok(ev) = self.rx.try_recv() {
            self.h.core.on_engine_event(ev, now).await;
        }
    }

    async fn say(&mut self, now: u64) {
        self.h.fr.say_to(PI, 1, letter(1, json!({ "to_agent": "pi-demo" })));
        self.pull(now).await;
    }

    async fn rebooted(self, now: u64) -> Desk {
        let Desk { h, home, .. } = self;
        let mut h = h.reopened(now).await;
        let (set, rx) = engines_at(home.path(), h.work.path());
        h.core.set_engines(set.clone());
        set.refresh_all().await;
        h.core.refresh_roster(now).await;
        Desk { h, home, set, rx }
    }

    fn at(&self, done: bool) -> std::path::PathBuf {
        let dir = engines::pi::inbox_dir(self.home.path()).join(SID);
        if done { dir.join("done").join(format!("{}.json", uid(1))) } else { dir.join(format!("{}.json", uid(1))) }
    }

    fn spool(&self) -> Option<Value> {
        std::fs::read_to_string(self.at(false)).ok().map(|t| serde_json::from_str(&t).unwrap())
    }

    fn pi_says(&self, step: &str, ran: bool, pid: u32) {
        if self.at(false).exists() {
            std::fs::remove_file(self.at(false)).unwrap();
        }
        std::fs::create_dir_all(self.at(true).parent().unwrap()).unwrap();
        std::fs::write(self.at(true), json!({ "v": 1, "id": uid(1), "ledger": true, "step": step, "ran": ran, "pid": pid, "at": 1 }).to_string()).unwrap();
    }

    fn steps(&self) -> Vec<String> {
        self.h.events().into_iter().map(|(e, _)| e).collect()
    }

    fn acked(&self) -> Value {
        self.h.state()["seats"][PI]["cursor"]["acked_seq"].clone()
    }
}

#[tokio::test]
async fn _5162_pi_放進收件匣只算領走_進了對話才已送進_那一輪做完才算做完() {
    let me = std::process::id();
    let mut d = Desk::new(NEW).await;
    d.say(T0 + 2).await;
    assert_eq!((d.spool().unwrap()["ledger"].clone(), d.steps(), d.acked()), (json!(true), vec!["claimed".to_string()], json!(0)));
    d.h.core.tick(T0 + MIN).await;
    d.pull(T0 + MIN).await;
    assert_eq!(d.acked(), json!(0), "還沒拿走");
    d.pi_says("in", true, me);
    d.h.core.tick(T0 + 40 * MIN).await;
    d.pull(T0 + 40 * MIN).await;
    assert_eq!(d.steps().iter().filter(|e| *e != "claimed").collect::<Vec<_>>(), ["injected"], "做很久不會被當成逾時");
    d.pi_says("over", true, me);
    d.h.core.tick(T0 + 41 * MIN).await;
    assert_eq!((d.steps().last().unwrap().as_str(), d.acked(), d.h.fr.seat(PI).done), ("done", json!(1), vec![1]));
    d.pull(T0 + 42 * MIN).await;
    assert!(d.spool().is_none() && d.h.fr.st.lock().unwrap().ack_calls == 0, "不再給一次，也不走舊的確認");
}

#[tokio::test]
async fn _5162_pi_做到一半當掉_接回來重給一次_沒拿走的先收回_回過的不重給() {
    for (how, replied, again) in [("in", false, true), ("in", true, false), ("spool", false, true), ("back", false, true)] {
        let mut d = Desk::new(NEW).await;
        d.say(T0 + 2).await;
        if how != "spool" {
            d.pi_says(how, true, if how == "in" { GONE } else { std::process::id() });
        }
        if replied {
            d.h.answered_directly(1);
        }
        if how != "back" {
            d.window(NEW, GONE).await;
            assert_eq!(crate::heartbeat::pid_alive(GONE), false);
        }
        d.h.core.tick(T0 + MIN).await;
        assert!(d.spool().is_none(), "{how}：舊視窗的那一份收回來了");
        assert_eq!(d.steps().last().unwrap(), if again { "failed" } else { "done" }, "{how}");
        d.window(NEW, std::process::id()).await;
        d.pull(T0 + MIN + 1).await;
        assert_eq!(d.spool().is_some(), again, "{how}");
        d.pi_says("over", true, std::process::id());
        d.h.core.tick(T0 + 2 * MIN).await;
        assert_eq!((d.acked(), d.steps().iter().filter(|e| *e == "done").count()), (json!(1), 1), "{how}");
    }
}

#[tokio::test]
async fn _5162_pi_做到一半當掉_重給時才發現它不在_信先留著_回來再給一次() {
    let mut d = Desk::new(NEW).await;
    d.say(T0 + 2).await;
    d.pi_says("in", true, GONE);
    let dir = engines::pi::windows_dir(d.home.path()).join(format!("{SID}.json"));
    std::fs::remove_file(dir).unwrap();
    d.set.refresh_all().await;
    d.h.core.tick(T0 + MIN).await;
    d.pull(T0 + MIN + 1).await;
    assert!(d.spool().is_none(), "名單還有它，視窗其實已經不在");
    d.h.core.refresh_roster(T0 + MIN + 15_000).await;
    for i in 1..=4 {
        d.pull(T0 + MIN + i * 15_000).await;
    }
    let said: Vec<String> = d.h.fr.calls("bridge_notice").iter().map(|b| b["body"].as_str().unwrap_or_default().to_string()).collect();
    assert!(said.len() == 1 && said[0].contains("處理到一半視窗關了；這封先留著"), "{said:?}");
    assert_eq!(d.acked(), json!(0));
    d.window(NEW, std::process::id()).await;
    d.pull(T0 + 5 * MIN).await;
    assert!(d.spool().is_some(), "回來了就再給一次");
}

#[tokio::test]
async fn _5162_pi_做到一半收發室重開_不重給_沒開著時做完的補記() {
    let mut d = Desk::new(NEW).await;
    d.say(T0 + 2).await;
    d.pi_says("in", true, std::process::id());
    let mut d = d.rebooted(T0 + MIN).await;
    d.pull(T0 + MIN).await;
    d.h.core.tick(T0 + MIN + 1).await;
    assert_eq!((d.spool().is_none(), d.acked()), (true, json!(0)));
    for file in ["typed-mails.json", "pending.json"] {
        std::fs::remove_file(d.h.work.path().join(file)).unwrap();
    }
    let mut d = d.rebooted(T0 + 2 * MIN).await;
    d.pull(T0 + 2 * MIN).await;
    assert!(d.spool().is_none(), "本機的紀錄沒了，看收據也知道已經交過");
    d.pi_says("over", true, std::process::id());
    let mut d = d.rebooted(T0 + 3 * MIN).await;
    d.pull(T0 + 3 * MIN).await;
    d.h.core.tick(T0 + 3 * MIN + 1).await;
    assert_eq!((d.spool().is_none(), d.acked()), (true, json!(1)));
}

#[tokio::test]
async fn _5162_pi_信進了對話卻一直沒開始跑_等滿五分鐘才結案() {
    let mut d = Desk::new(NEW).await;
    d.say(T0 + 2).await;
    d.pi_says("in", false, std::process::id());
    d.h.core.tick(T0 + MIN).await;
    d.h.core.tick(T0 + 5 * MIN).await;
    assert_eq!(d.acked(), json!(0));
    d.h.core.tick(T0 + 6 * MIN).await;
    assert_eq!(d.acked(), json!(1));
}

#[tokio::test]
async fn _5162_舊的_pi_擴充配新的收發室_照舊放進收件匣就算做完_檔案沒有多欄位() {
    for ext in [3, 5] {
        let mut d = Desk::new(ext).await;
        d.say(T0 + 2).await;
        let spool = d.spool().unwrap();
        assert_eq!(spool.as_object().unwrap().keys().collect::<Vec<_>>(), ["v", "id", "to", "text", "at"]);
        assert_eq!((d.steps().last().unwrap().as_str(), d.acked()), ("done", json!(1)));
        d.pull(T0 + MIN).await;
        assert!(!d.h.work.path().join("typed-mails.json").exists());
    }
}

#[tokio::test]
async fn _5162_開關關著_新的_pi_擴充也照舊_收件匣與確認都和以前一樣() {
    let d = Desk::new(NEW).await;
    let mut old = Desk { h: harness(&[]).await, ..d };
    old.h.core.set_engines(old.set.clone());
    old.h.core.refresh_roster(T0).await;
    old.h.fr.put(letter(1, json!({ "to_agent": "pi-demo" })));
    old.pull(T0 + 2).await;
    assert_eq!(old.spool().unwrap().as_object().unwrap().keys().collect::<Vec<_>>(), ["v", "id", "to", "text", "at"]);
    assert_eq!(old.h.fr.acked(), [uid(1)]);
    assert!(!old.h.work.path().join("typed-mails.json").exists() && !old.h.work.path().join("ledger-home").exists());
}
