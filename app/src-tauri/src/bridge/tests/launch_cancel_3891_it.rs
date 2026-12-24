use super::*;
use crate::bridge::partner_ops::PartnerOps;
use crate::bridge::{LaunchEnv, Launcher};
use crate::launch::awaiting::{close_unmatched, Unmatched, UnmatchedProbe, REFUSE_HAS_CONVERSATION, REFUSE_PAIRED};
use crate::launch::config::{LaunchConfig, LaunchReq};
use crate::launch::profiles::{LaunchMode, Profile};
use crate::launch::stuck_resume::{read_all_session_files, PartnerRef, StopHost};
use crate::launch::switch::{Os, Proc};
use crate::partner::id::{PartnerId, SessionId};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

const RESERVED: &str = "p_a1b2c3d4e5f60718293a";
const WINDOW: &str = "T-新乙";
const NOW_MS: u64 = 1_800_000_000_000;

struct FakeOs {
    table: Vec<Proc>,
    cmd: HashMap<u32, String>,
    started: HashMap<u32, u64>,
}

impl Os for FakeOs {
    fn cmdline(&self, pid: u32) -> Option<String> {
        self.cmd.get(&pid).cloned()
    }
    fn processes(&self) -> Vec<Proc> {
        self.table.clone()
    }
    fn alive(&self, pid: u32) -> bool {
        self.table.iter().any(|x| x.pid == pid)
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        self.started.get(&pid).copied()
    }
    fn own_wez(&self) -> Vec<(u32, u64)> {
        vec![]
    }
    fn close_window(&self, _pid: u32) -> bool {
        panic!("取消開窗不能直接送關閉訊息")
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        panic!("取消開窗不能直接結束程序")
    }
}

fn waiting_os() -> FakeOs {
    let proc = |pid, ppid, exe: &str| Proc { pid, ppid, name: exe.into() };
    FakeOs {
        table: vec![proc(500, 1, crate::launch::switch::MUX_SERVER), proc(501, 500, "sh"), proc(502, 501, "claude")],
        cmd: HashMap::from([(502, format!("claude --dangerously-skip-permissions -n {WINDOW} --remote-control {WINDOW}"))]),
        started: HashMap::from([(500, 1_000), (501, NOW_MS - 120_000), (502, NOW_MS - 120_000)]),
    }
}

#[derive(Default)]
struct Spy {
    stopped: Mutex<Vec<String>>,
}

impl StopHost for Spy {
    fn stop_partner(&self, id: &str) -> Result<(), String> {
        self.stopped.lock().unwrap().push(id.to_string());
        Ok(())
    }
    fn stop_gui(&self, _gui_pid: u32) -> Result<(), String> {
        panic!("內建終端服務的窗格不該走收視窗")
    }
    fn partner_session(&self, _id: &str) -> Option<String> {
        None
    }
    fn partner_row_name(&self, _id: &str) -> Option<String> {
        Some(WINDOW.to_string())
    }
}

struct Env {
    cwd: PathBuf,
    sessions: PathBuf,
    projects: PathBuf,
    consent: AtomicBool,
    row: AtomicBool,
    spy: Spy,
    starts: Mutex<Vec<String>>,
    asked: Mutex<Vec<String>>,
}

impl LaunchEnv for Env {
    fn config(&self, _fresh: bool) -> Result<LaunchConfig, String> {
        let mut profiles = HashMap::new();
        let args = ["-n", "{name}", "--remote-control", "{name}"].iter().map(|s| s.to_string()).collect();
        profiles.insert("claude".to_string(), Profile { label: "Claude".into(), command: "C:\\fake\\claude.exe".into(), args, engine: "claude".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
        Ok(LaunchConfig { profiles, cwd_allow: vec![crate::launch::config::canonical_launch_cwd(&self.cwd.to_string_lossy()).unwrap()], max_per_hour: 6 })
    }
    fn remote_consent(&self) -> bool {
        self.consent.load(Ordering::SeqCst)
    }
    fn start(&self, _c: &LaunchConfig, _p: &str, title: &str, _cwd: &str, _pi: &[String], _m: Option<&str>) -> Result<u32, String> {
        self.starts.lock().unwrap().push(format!("{title}:plain"));
        Ok(4242)
    }
    fn start_fresh(&self, c: &LaunchConfig, profile: &str, title: &str, cwd: &str, _pi: &[String], _m: Option<&str>, session: &str) -> Result<u32, String> {
        crate::launch::config::build_spawn_spec(c, &LaunchReq { profile, name: title, cwd: cwd.to_string() })?;
        self.starts.lock().unwrap().push(format!("{title}:{session}"));
        Ok(4242)
    }
    fn close_unmatched(&self, session: &str, paired: &dyn Fn(&str) -> bool) -> Unmatched {
        self.asked.lock().unwrap().push(session.to_string());
        let files = read_all_session_files(&self.sessions).unwrap();
        let has = |sid: &str| crate::launch::resume::has_transcript(self.projects.clone(), sid, None);
        let row = self.row.load(Ordering::SeqCst).then(|| PartnerRef { id: "7".into(), name: WINDOW.into(), session_id: session.into(), mux: true, gui_pid: 500, started_ms: Some(1_000), cwd: self.cwd.display().to_string() });
        close_unmatched(&waiting_os(), &self.spy, row, &files, session, &UnmatchedProbe { has_transcript: &has, paired })
    }
}

struct Rig {
    fr: FakeRelay,
    work: tempfile::TempDir,
    sessions: tempfile::TempDir,
    proj: tempfile::TempDir,
    projects: tempfile::TempDir,
    env: Arc<Env>,
    launcher: Mutex<Option<Arc<Launcher>>>,
    log: Arc<BridgeLog>,
    timing: (u64, u64, u64),
}

impl Rig {
    fn new() -> Rig {
        let fr = FakeRelay::start();
        fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
        let (work, sessions, proj, projects) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let env = Arc::new(Env {
            cwd: proj.path().to_path_buf(),
            sessions: sessions.path().to_path_buf(),
            projects: projects.path().to_path_buf(),
            consent: AtomicBool::new(true),
            row: AtomicBool::new(true),
            spy: Spy::default(),
            starts: Mutex::new(vec![]),
            asked: Mutex::new(vec![]),
        });
        Rig { fr, work, sessions, proj, projects, env, launcher: Mutex::new(None), log: Arc::new(BridgeLog::new(None)), timing: (60_000, 90_000, 20) }
    }

    fn core(&self, now: u64, paired: Option<bool>) -> Core {
        let mut c = cfg(self.work.path(), self.sessions.path());
        c.report_asn_window = false;
        let relay = Arc::new(Relay::new(self.fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
        let mut core = Core::new(c, relay.clone(), Arc::new(FakeSink::default()), NONCE, self.log.clone(), Arc::new(|p| p < 90_000), now);
        core.set_created(Arc::new(|p| Some(u64::from(p))));
        core.set_elevated_check(Arc::new(|_| false));
        let dir = self.sessions.path().to_path_buf();
        let names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync> = Arc::new(move || Some(crate::bridge::roster::read_sessions(&dir, |p| p < 90_000, 0, "T-收發室")?.into_iter().map(|w| w.name).collect()));
        let (l, _rx) = Launcher::new_with(relay.clone(), self.log.clone(), self.work.path().to_path_buf(), self.env.clone(), names, self.timing);
        let ops = PartnerOps::system(relay, core.log.clone(), self.work.path().to_path_buf(), self.work.path().join("handoff"), self.sessions.path().to_path_buf(), core.cfg.status_dir.clone(), &core.cfg.home, "T-收發室".into(), Arc::new(|| 0));
        let ops2 = ops.clone();
        l.set_inherit(Arc::new(move |session: SessionId, id: PartnerId| ops2.note_launch_inherit(session, &id)));
        match paired {
            None => {
                let ops3 = ops.clone();
                l.set_paired(Arc::new(move |s| ops3.session_paired(s)));
            }
            Some(p) => l.set_paired(Arc::new(move |_| p)),
        }
        core.set_partner_ops(ops);
        *self.launcher.lock().unwrap() = Some(l.clone());
        core.set_launcher(l);
        core
    }

    fn queue_launch(&self, n: u32) {
        let v = json!({"id": uid(n), "requested_by": "PC1", "profile": "claude", "name": WINDOW, "cwd": self.proj.path().display().to_string(), "first_message": null, "partner_id": RESERVED});
        self.fr.st.lock().unwrap().launches.push(v);
    }
    fn queue_cancel(&self, n: u32, by: &str) {
        self.fr.st.lock().unwrap().launch_cancels.push(json!({"id": uid(n), "requested_by": by}));
    }
    fn results(&self) -> Vec<Value> {
        self.fr.st.lock().unwrap().launch_results.clone()
    }
    fn cancel_results(&self) -> Vec<Value> {
        self.fr.st.lock().unwrap().launch_cancel_results.clone()
    }
    fn last(&self) -> Value {
        self.cancel_results().last().cloned().expect("回報過取消結果")
    }
    fn stopped(&self) -> Vec<String> {
        self.env.spy.stopped.lock().unwrap().clone()
    }
    fn session(&self) -> String {
        self.env.starts.lock().unwrap().first().and_then(|s| s.split_once(':').map(|x| x.1.to_string())).expect("開過窗")
    }
}

async fn opened(rig: &Rig) -> Core {
    let mut core = rig.core(T0, None);
    rig.queue_launch(1);
    core.pull("bell", T0).await;
    assert_eq!(rig.env.starts.lock().unwrap().len(), 1, "前提：開窗了");
    core
}

#[tokio::test]
async fn _3891_沒對上號的那扇關得掉_回報已取消_停止只走終端服務一次() {
    let rig = Rig::new();
    let mut core = opened(&rig).await;
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    assert_eq!(rig.stopped(), vec!["7".to_string()]);
    assert_eq!(*rig.env.asked.lock().unwrap(), vec![rig.session()], "用開窗時預留的對話編號認那一扇");
    let last = rig.last();
    assert_eq!((last["id"].clone(), last["outcome"].clone(), last["detail"].clone()), (json!(uid(1)), json!("closed"), json!(crate::bridge::launcher::cancel::CANCEL_CLOSED)));
    assert!(rig.results().is_empty(), "結果只走取消結果，不動開窗結果：{:?}", rig.results());
}

#[tokio::test]
async fn _3891_關掉以後同名可以重開_不被還在等的舊視窗擋住() {
    let rig = Rig::new();
    let mut core = opened(&rig).await;
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    assert_eq!(rig.stopped().len(), 1);
    rig.queue_launch(2);
    core.pull("bell", T0 + 2).await;
    assert_eq!(rig.env.starts.lock().unwrap().len(), 2, "第二次開窗沒被「已經有叫…的視窗」擋下：{:?}", rig.results());
    assert!(rig.results().iter().all(|r| r["status"] != json!("failed")), "{:?}", rig.results());
}

#[tokio::test]
async fn _3891_取消之後舊的等待不再回報逾時() {
    let mut rig = Rig::new();
    rig.timing = (150, 400, 20);
    let mut core = opened(&rig).await;
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    let before = rig.results();
    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    assert_eq!(rig.results(), before, "舊視窗的等待已經停了，不會再補回報蓋掉取消的結果");
}

#[tokio::test]
async fn _3891_已經有對話紀錄的拒絕_不停() {
    let rig = Rig::new();
    let mut core = opened(&rig).await;
    let sid = rig.session();
    let dir = rig.projects.path().join("-proj");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(format!("{sid}.jsonl")), "{\"type\":\"user\",\"message\":{\"content\":\"hi\"}}\n").unwrap();
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    assert!(rig.stopped().is_empty());
    let last = rig.last();
    assert_eq!((last["outcome"].clone(), last["detail"].clone()), (json!("refused"), json!(REFUSE_HAS_CONVERSATION)));
}

#[tokio::test]
async fn _3891_已經有_sessions_檔的拒絕_不停() {
    let rig = Rig::new();
    let mut core = opened(&rig).await;
    put_session_with_id(rig.sessions.path(), 502, WINDOW, &rig.session());
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    assert!(rig.stopped().is_empty());
    assert_eq!(rig.last()["detail"], json!(REFUSE_HAS_CONVERSATION));
}

#[tokio::test]
async fn _3891_目錄裡已經對上號的拒絕_不停() {
    let rig = Rig::new();
    let mut core = rig.core(T0, Some(true));
    rig.queue_launch(1);
    core.pull("bell", T0).await;
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    assert!(rig.stopped().is_empty());
    assert_eq!(rig.last()["detail"], json!(REFUSE_PAIRED));
}

#[tokio::test]
async fn _3891_沒接上確認夥伴代號的入口_不動手() {
    let rig = Rig::new();
    let mut core = opened(&rig).await;
    *rig.launcher.lock().unwrap().as_ref().unwrap().paired_for_test() = None;
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    assert!(rig.stopped().is_empty() && rig.env.asked.lock().unwrap().is_empty());
    assert_eq!(rig.last()["detail"], json!(crate::bridge::launcher::cancel::CANCEL_NOT_READY));
}

#[tokio::test]
async fn _3891_發起者編號只記進_log_橋端不拿它當檢查() {
    let rig = Rig::new();
    let mut core = opened(&rig).await;
    rig.queue_cancel(1, "PC2");
    core.pull("bell", T0 + 1).await;
    assert_eq!(rig.stopped().len(), 1, "帳號由後台把關，橋端不再比發起設備");
    assert!(rig.log.has(&format!("launch cancel {} by=PC2 -> closed", uid(1))), "{:?}", rig.log.recent());
}

#[tokio::test]
async fn _3891_橋重開過_登記是空的_老實說找不到紀錄_不當成已經不在了() {
    let rig = Rig::new();
    let _first = opened(&rig).await;
    let mut restarted = rig.core(T0 + 5, None);
    rig.queue_cancel(1, "PC1");
    restarted.pull("bell", T0 + 6).await;
    assert!(rig.stopped().is_empty() && rig.env.asked.lock().unwrap().is_empty());
    let last = rig.last();
    assert_eq!((last["outcome"].clone(), last["detail"].clone()), (json!("refused"), json!(crate::bridge::launcher::cancel::CANCEL_NO_RECORD)));
    assert!(rig.log.has(&format!("launch cancel {} by=PC1 -> no_record {}", uid(1), crate::bridge::launcher::cancel::CANCEL_NO_RECORD)), "{:?}", rig.log.recent());
}

#[tokio::test]
async fn _3891_遠端管理關著_拒絕_不停() {
    let rig = Rig::new();
    let mut core = opened(&rig).await;
    rig.env.consent.store(false, Ordering::SeqCst);
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    assert!(rig.stopped().is_empty() && rig.env.asked.lock().unwrap().is_empty());
    assert_eq!((rig.last()["outcome"].clone(), rig.last()["detail"].clone()), (json!("refused"), json!(crate::bridge::launcher::TERM_NO_CONSENT)));
}

#[tokio::test]
async fn _3891_終端對照表已經沒有那一列_回已經不在了_視同成功_不停() {
    let rig = Rig::new();
    let mut core = opened(&rig).await;
    rig.env.row.store(false, Ordering::SeqCst);
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 2).await;
    assert!(rig.stopped().is_empty());
    let last = rig.last();
    assert_eq!((last["id"].clone(), last["outcome"].clone(), last["detail"].clone()), (json!(uid(1)), json!("gone"), json!("已經不在了")));
}

#[tokio::test]
async fn _3891_沒有預留對話編號的視窗_認不出是哪一扇_拒絕() {
    let rig = Rig::new();
    let mut core = rig.core(T0, None);
    let v = json!({"id": uid(1), "requested_by": "PC1", "profile": "claude", "name": WINDOW, "cwd": rig.proj.path().display().to_string(), "first_message": null});
    rig.fr.st.lock().unwrap().launches.push(v);
    core.pull("bell", T0).await;
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    assert!(rig.stopped().is_empty());
    assert_eq!(rig.last()["detail"], json!(crate::bridge::launcher::cancel::CANCEL_NO_SESSION));
}

#[tokio::test]
async fn _3891_同一筆取消重送_只處理一次() {
    let rig = Rig::new();
    let mut core = opened(&rig).await;
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 2).await;
    assert_eq!(rig.stopped().len(), 1);
    assert_eq!(rig.cancel_results().len(), 1, "第二次重送不再回報任何取消結果");
    assert_eq!(rig.cancel_results().iter().filter(|r| r["detail"] == json!(crate::bridge::launcher::cancel::CANCEL_CLOSED)).count(), 1);
}

const HOUR: u64 = 3_600_000;

fn launcher_of(rig: &Rig) -> Arc<Launcher> {
    rig.launcher.lock().unwrap().clone().expect("核心已接上開窗")
}

#[tokio::test]
async fn _3891_開窗後過了一小時再取消_登記還在_走正常取消不說重開過() {
    let rig = Rig::new();
    let mut core = opened(&rig).await;
    launcher_of(&rig).age_opened_for_test(3 * HOUR);
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    assert_eq!(rig.stopped().len(), 1);
    let last = rig.last();
    assert_eq!((last["outcome"].clone(), last["detail"].clone()), (json!("closed"), json!(crate::bridge::launcher::cancel::CANCEL_CLOSED)));
}

#[tokio::test]
async fn _3891_超過一天才回找不到紀錄() {
    let rig = Rig::new();
    let mut core = opened(&rig).await;
    launcher_of(&rig).age_opened_for_test(24 * HOUR + 1);
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    assert!(rig.stopped().is_empty() && rig.env.asked.lock().unwrap().is_empty());
    assert_eq!(rig.last()["detail"], json!(crate::bridge::launcher::cancel::CANCEL_NO_RECORD));
}

#[tokio::test]
async fn _3891_登記滿五十筆_最舊的被擠出才回找不到紀錄() {
    let rig = Rig::new();
    let mut core = rig.core(T0, None);
    let l = launcher_of(&rig);
    for n in 1..=51 {
        l.note_opened_for_test(&json!({"id": uid(n), "name": WINDOW}), Some(RESERVED.to_string()));
    }
    rig.queue_cancel(1, "PC1");
    rig.queue_cancel(2, "PC1");
    core.pull("bell", T0 + 1).await;
    let results = rig.cancel_results();
    assert_eq!(results.len(), 2);
    let by_id = |n: u32| results.iter().find(|r| r["id"] == json!(uid(n))).cloned().expect("有回報");
    assert_eq!(by_id(1)["detail"], json!(crate::bridge::launcher::cancel::CANCEL_NO_RECORD));
    assert_ne!(by_id(2)["detail"], json!(crate::bridge::launcher::cancel::CANCEL_NO_RECORD));
}

#[tokio::test]
async fn _3891_log_只記編號與原因碼() {
    let rig = Rig::new();
    let mut core = opened(&rig).await;
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    let line = rig.log.recent().into_iter().find(|l| l.starts_with("launch cancel")).expect("有這一行");
    assert_eq!(line, format!("launch cancel {} by=PC1 -> closed", uid(1)));
    for l in rig.log.recent().iter().filter(|l| l.contains("cancel")) {
        assert!(!l.contains(WINDOW) && !l.contains(&rig.session()), "{l}");
    }
    let refused = Rig::new();
    let mut core = opened(&refused).await;
    refused.env.consent.store(false, Ordering::SeqCst);
    refused.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    assert!(refused.log.has(&format!("launch cancel {} by=PC1 -> remote_off", uid(1))), "{:?}", refused.log.recent());
}

#[test]
fn _3891_取消不另寫一條直接結束程序或送關閉訊息的路() {
    let src = crate::settings::src_scan::module_source("bridge/launcher/cancel.rs");
    for bad in ["terminate", "close_window", "close_session", "kill", "taskkill", "Command::new"] {
        assert!(!src.contains(bad), "取消只准經終端服務的停止（它先記自己關的）：{bad}");
    }
    let src = crate::settings::src_scan::module_source("launch/awaiting.rs");
    let body = src.split("pub(crate) fn close_unmatched(").nth(1).unwrap().split("#[cfg(all(term_host").next().unwrap();
    assert!(body.contains("stop_found(") && !body.contains("terminate") && !body.contains("close_window"), "{body}");
}

fn late_saved(rig: &Rig) -> bool {
    rig.work.path().join("launch-late.json").exists()
}

async fn until_saved(rig: &Rig) {
    for _ in 0..100 {
        if late_saved(rig) {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("開窗後沒有存下來");
}

#[tokio::test]
async fn _7378_取消的那筆不留著_重開也不再等() {
    let rig = Rig::new();
    let mut core = opened(&rig).await;
    until_saved(&rig).await;
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    assert_eq!(rig.last()["outcome"], json!("closed"));
    assert!(!late_saved(&rig));
}

#[tokio::test]
async fn _7378_重開之後還取消得掉_存的那筆也刪掉() {
    let rig = Rig::new();
    let core = opened(&rig).await;
    until_saved(&rig).await;
    drop(core);
    let mut core = rig.core(T0, None);
    launcher_of(&rig).resume_late();
    rig.queue_cancel(1, "PC1");
    core.pull("bell", T0 + 1).await;
    assert_eq!(rig.last()["outcome"], json!("closed"));
    assert_eq!(rig.stopped(), vec!["7".to_string()]);
    assert!(!late_saved(&rig));
}
