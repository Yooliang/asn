use super::*;
use crate::bridge::engines::{self, EngineCtx, EngineEvent, EngineSet, PidBook};

const PI: &str = "n:T/pi-demo";
const SID: &str = "019aaaaa-bbbb";
const EXT: u64 = engines::pi_letters::LETTERS_EXT;
const MIN: u64 = 60_000;
const GONE: u32 = 4_000_000;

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
        std::fs::write(self.at(true), json!({ "v": 1, "id": uid(1), "ledger": true, "step": step, "ran": ran, "pid": pid, "at": crate::heartbeat::now_ms() }).to_string()).unwrap();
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
    let mut d = Desk::new(EXT).await;
    d.say(T0 + 2).await;
    assert_eq!((d.spool().unwrap()["ledger"].clone(), d.steps(), d.acked()), (json!(true), vec!["claimed".to_string()], json!(0)));
    d.h.core.tick(T0 + MIN).await;
    d.pull(T0 + MIN).await;
    assert_eq!((d.steps().iter().any(|e| e == "injected"), d.acked()), (false, json!(0)), "還沒拿走");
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
        let mut d = Desk::new(EXT).await;
        d.say(T0 + 2).await;
        if how != "spool" {
            d.pi_says(how, true, if how == "in" { GONE } else { std::process::id() });
        }
        if replied {
            d.h.answered_directly(1);
        }
        if how != "back" {
            d.window(EXT, GONE).await;
            assert_eq!(crate::heartbeat::pid_alive(GONE), false);
        }
        d.h.core.tick(T0 + MIN).await;
        assert!(d.spool().is_none(), "{how}：舊視窗的那一份收回來了");
        assert_eq!(d.steps().last().unwrap(), if again { "failed" } else { "done" }, "{how}");
        d.window(EXT, std::process::id()).await;
        d.pull(T0 + MIN + 1).await;
        assert_eq!(d.spool().is_some(), again, "{how}");
        d.pi_says("over", true, std::process::id());
        d.h.core.tick(T0 + 2 * MIN).await;
        assert_eq!((d.acked(), d.steps().iter().filter(|e| *e == "done").count()), (json!(1), 1), "{how}");
    }
}

#[tokio::test]
async fn _5162_pi_做到一半當掉_重給時才發現它不在_信先留著_回來再給一次() {
    let mut d = Desk::new(EXT).await;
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
    d.window(EXT, std::process::id()).await;
    d.pull(T0 + 5 * MIN).await;
    assert!(d.spool().is_some(), "回來了就再給一次");
}

#[tokio::test]
async fn _5162_pi_做到一半收發室重開_不重給_沒開著時做完的補記() {
    let mut d = Desk::new(EXT).await;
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
async fn _5162_pi_電腦重開後程序編號給了別的程式_算做到一半_重給一次() {
    let mut d = Desk::new(EXT).await;
    d.say(T0 + 2).await;
    d.pi_says("in", true, std::process::id());
    let mut old: Value = serde_json::from_str(&std::fs::read_to_string(d.at(true)).unwrap()).unwrap();
    old["at"] = json!(crate::heartbeat::now_ms() - 86_400_000);
    std::fs::write(d.at(true), old.to_string()).unwrap();
    d.h.core.tick(T0 + MIN).await;
    assert_eq!(d.steps().last().unwrap(), "failed");
    d.pull(T0 + MIN + 1).await;
    assert!(d.spool().is_some());
}

#[tokio::test]
async fn _5162_pi_信進了對話卻一直沒開始跑_等滿五分鐘才結案() {
    let mut d = Desk::new(EXT).await;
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
    let mut d = Desk::new(EXT - 1).await;
    d.say(T0 + 2).await;
    let spool = d.spool().unwrap();
    assert_eq!(spool.as_object().unwrap().keys().collect::<Vec<_>>(), ["v", "id", "to", "text", "at"]);
    assert_eq!((d.steps().last().unwrap().as_str(), d.acked()), ("done", json!(1)));
    d.pull(T0 + MIN).await;
    assert!(!d.h.work.path().join("typed-mails.json").exists());
}

#[tokio::test]
async fn _5162_開關關著_新的_pi_擴充也照舊_收件匣與確認都和以前一樣() {
    let d = Desk::new(EXT).await;
    let mut old = Desk { h: harness(&[]).await, ..d };
    old.h.core.set_engines(old.set.clone());
    old.h.core.refresh_roster(T0).await;
    old.h.fr.put(letter(1, json!({ "to_agent": "pi-demo" })));
    old.pull(T0 + 2).await;
    assert_eq!(old.spool().unwrap().as_object().unwrap().keys().collect::<Vec<_>>(), ["v", "id", "to", "text", "at"]);
    assert_eq!(old.h.fr.acked(), [uid(1)]);
    assert!(!old.h.work.path().join("typed-mails.json").exists() && !old.h.work.path().join("ledger-home").exists());
}

#[tokio::test]
async fn _5162_pi_那一輪出錯_帳本記做完_寄件人只收到一次原因_先看到哪一個都一樣() {
    for over_first in [true, false] {
        let mut d = Desk::new(EXT).await;
        d.say(T0 + 2).await;
        d.pi_says("over", true, std::process::id());
        if over_first {
            d.h.core.tick(T0 + MIN).await;
        }
        let file = engines::pi::windows_dir(d.home.path()).join(format!("{SID}.json"));
        let mut rec: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        rec["failedMails"] = json!([{ "mail": uid(1), "error": "模型不認得這個參數" }]);
        std::fs::write(&file, rec.to_string()).unwrap();
        for i in 1..=3 {
            d.set.refresh_all().await;
            d.pull(T0 + MIN + i).await;
            d.h.core.tick(T0 + MIN + i).await;
        }
        let said: Vec<Value> = d.h.fr.sent().iter().map(|m| m["body"].clone()).collect();
        assert_eq!(said, [json!("[收發室] 轉交給 pi-demo 失敗：pi-demo 這一輪出錯：模型不認得這個參數")], "{over_first}");
        assert_eq!((d.acked(), d.steps().iter().filter(|e| *e == "done").count(), d.spool().is_none()), (json!(1), 1, true), "{over_first}");
    }
}

struct Plain(Arc<std::sync::Mutex<Vec<String>>>);

impl engines::Engine for Plain {
    fn id(&self) -> &'static str {
        "codex"
    }
    fn list(&self) -> engines::BoxFut<'_, Option<Vec<crate::bridge::roster::Window>>> {
        Box::pin(async { None })
    }
    fn deliver(&self, _id: &str, _to: &str, text: &str) -> Result<(), String> {
        self.0.lock().unwrap().push(text.to_string());
        Ok(())
    }
    fn start(&self) {}
    fn stop(&self) {}
}

#[tokio::test]
async fn _5162_不會逐封回報的引擎_照舊等附件下載好才交_不當成有收據() {
    let (events, _rx) = tokio::sync::mpsc::unbounded_channel::<EngineEvent>();
    let got = Arc::new(std::sync::Mutex::new(vec![]));
    let set = EngineSet::new(vec![Arc::new(Plain(got.clone()))], events);
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    let g = gate.clone();
    set.set_files(crate::bridge::attach_ready::AttachReady {
        cmd: "/x/asn-cli attach".into(),
        fetch: Arc::new(move |_| {
            let g = g.clone();
            Box::pin(async move {
                g.acquire().await.unwrap().forget();
                Ok("/w/貓.webp".into())
            })
        }),
        log: Arc::new(|_| {}),
    });
    let at: crate::partner::id::PartnerId = "p_0123456789abcdef0123".parse().unwrap();
    let text = format!("看一下\n〔照片〕貓.webp（image/webp，2 KB，10×20）下載：/x/asn-cli attach --id {}", uid(9));
    assert_eq!(set.deliver_followed("codex", &at, &uid(1), "視窗甲", &text), Ok(None));
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(got.lock().unwrap().is_empty(), "還在下載");
    gate.add_permits(1);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(*got.lock().unwrap(), ["看一下\n〔照片〕貓.webp（image/webp，2 KB，10×20）已下載到：/w/貓.webp"]);
}

#[tokio::test]
async fn _5162_還不會讀提示欄位的_pi_逐封回報這條路也照舊寫法給_提醒只有一句() {
    let mut d = Desk::new(EXT).await;
    d.h.fr.say_to(PI, 1, letter(1, json!({ "to_agent": "pi-demo", "tips": super::tips::tips(crate::bridge::mail::tips::now_v(), "ok") })));
    d.pull(T0 + 2).await;
    let followed = d.spool().unwrap();
    assert_eq!(followed["ledger"], true);
    let text = followed["text"].as_str().unwrap();
    let note = crate::bridge::mail::responsive_note("pi");
    assert_eq!(text.lines().filter(|l| *l == note).count(), 1, "{text}");
}

#[tokio::test]
async fn _5162_pi_回信寄出後馬上當掉_只有帳本記了回過_不重給() {
    let mut d = Desk::new(EXT).await;
    d.say(T0 + 2).await;
    d.pi_says("in", true, GONE);
    d.h.answered_in_ledger(PI, 1, T0 + 3);
    d.window(EXT, GONE).await;
    d.h.core.tick(T0 + MIN).await;
    assert_eq!(d.steps().last().unwrap(), "done");
    d.window(EXT, std::process::id()).await;
    d.pull(T0 + MIN + 1).await;
    assert!(d.spool().is_none(), "不再給一次");
}
