use super::*;
use crate::launch::codex_open::slash::Order;
use crate::launch::codex_open::stop::Stopped;
use crate::launch::codex_open::succeed::{Answer, Asked, Seat};
use crate::launch::codex_open::desk::{Desk, Look};
use crate::bridge::engines::codex_ops::OpenTalk;
use crate::launch::profiles::Profile;

pub(super) const T: &str = "01a2b5d4-c0c5-7192-893f-f8e5443265ff";
const ME: &str = "p_0000000000000000000a";

#[derive(Default)]
pub(super) struct FakeDesk {
    pub open: Mutex<Vec<String>>,
    pub names: Mutex<Vec<(String, String)>>,
    pub look: Mutex<Option<Result<Option<Look>, String>>>,
    pub renamed: Mutex<Vec<(String, String)>>,
    pub resumed: Mutex<Vec<(String, String, String)>>,
    pub fails: Mutex<Option<String>>,
    pub never_shows: AtomicBool,
    pub asked: Mutex<Vec<String>>,
    pub answers: Arc<Mutex<Vec<Answer>>>,
    pub said: Mutex<Vec<(String, String)>>,
    pub started: Mutex<Vec<Started>>,
    pub held: Mutex<Vec<bool>>,
    pub stops: Mutex<Vec<Option<u32>>>,
    pub stop: Mutex<Option<Result<Stopped, String>>>,
    pub ordered: Mutex<Vec<(Option<u32>, Order)>>,
    pub closes_while_asked: AtomicBool,
    pub talks: Mutex<Vec<OpenTalk>>,
    pub opened_at: std::sync::atomic::AtomicU64,
    pub since: Mutex<Vec<(String, u64)>>,
    pub now: std::sync::atomic::AtomicU64,
    pub released: Mutex<Vec<String>>,
    pub rollout: Mutex<Option<PathBuf>>,
    pub blows_up: AtomicBool,
    pub lets_go: AtomicBool,
    pub busy_later: AtomicBool,
}

pub(super) const NEW: &str = "01a2b5d4-1111-7192-893f-f8e5443265ff";

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Started {
    pub name: String,
    pub cwd: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub words: String,
}

struct Script(Arc<Mutex<Vec<Answer>>>);

impl Asked for Script {
    fn answer(&mut self) -> Answer {
        let mut left = self.0.lock().unwrap();
        if left.is_empty() { Answer::Waiting } else { left.remove(0) }
    }
}

impl Desk for FakeDesk {
    fn recorded(&self, id: &str) -> bool {
        self.names.lock().unwrap().iter().any(|(i, _)| i == id)
    }
    fn opened_ms(&self, id: &str) -> Option<u64> {
        self.open.lock().unwrap().iter().any(|o| o == id).then(|| self.since.lock().unwrap().iter().find(|(t, _)| t == id).map(|(_, at)| *at).unwrap_or_else(|| self.opened_at.load(Ordering::SeqCst)))
    }
    fn open_labels(&self, except: &str) -> Vec<String> {
        self.names.lock().unwrap().iter().filter(|(id, _)| id != except && self.is_open(id)).map(|(_, shown)| shown.clone()).collect()
    }
    fn look(&self, _id: &str) -> Result<Option<Look>, String> {
        let mut held = self.look.lock().unwrap();
        let now = held.clone().expect("這一步不該讀對話");
        if let (true, Some(Ok(Some(next)))) = (self.busy_later.load(Ordering::SeqCst), held.as_mut()) {
            next.status = "busy";
        }
        now
    }
    fn rollout(&self, _id: &str) -> Option<PathBuf> {
        self.rollout.lock().unwrap().clone()
    }
    fn rename(&self, id: &str, label: &str) -> Result<(), String> {
        self.renamed.lock().unwrap().push((id.into(), label.into()));
        self.fails.lock().unwrap().clone().map_or(Ok(()), Err)
    }
    fn resume(&self, _config: &LaunchConfig, label: &str, cwd: &str, id: &str) -> Result<u32, String> {
        self.resumed.lock().unwrap().push((label.into(), cwd.into(), id.into()));
        if let Some(e) = self.fails.lock().unwrap().clone() {
            return Err(e);
        }
        if !self.never_shows.load(Ordering::SeqCst) {
            self.open.lock().unwrap().push(id.into());
        }
        Ok(4321)
    }
    fn say(&self, id: &str, text: &str) -> Result<(), String> {
        self.said.lock().unwrap().push((id.into(), text.into()));
        Ok(())
    }
    fn ask(&self, id: &str, _who: &str, text: &str) -> Result<Box<dyn Asked>, String> {
        assert_eq!(id, T);
        self.asked.lock().unwrap().push(text.into());
        if self.closes_while_asked.load(Ordering::SeqCst) {
            self.open.lock().unwrap().retain(|o| o != T);
        }
        Ok(Box::new(Script(self.answers.clone())))
    }
    fn start_new(&self, _config: &LaunchConfig, seat: &Seat, words: &str, made: &mut dyn FnMut(&str)) -> Result<(u32, String), String> {
        assert!(!self.blows_up.load(Ordering::SeqCst), "開新對話做到一半壞掉");
        if let Some(e) = self.fails.lock().unwrap().clone() {
            return Err(e);
        }
        made(NEW);
        self.started.lock().unwrap().push(Started { name: seat.name.into(), cwd: seat.cwd.into(), model: seat.model.map(String::from), effort: seat.effort.map(String::from), words: words.into() });
        if !self.never_shows.load(Ordering::SeqCst) {
            self.open.lock().unwrap().push(NEW.into());
        }
        Ok((4322, NEW.into()))
    }
    fn stop_turn(&self, _os: &dyn Os, pid: Option<u32>, id: &str) -> Result<Stopped, String> {
        assert_eq!(id, T);
        self.stops.lock().unwrap().push(pid);
        self.stop.lock().unwrap().clone().expect("這一步不該叫停")
    }
    fn run_slash(&self, _os: &dyn Os, pid: Option<u32>, id: &str, order: &Order, _idle_ms: u64, sent: &mut dyn FnMut()) -> Result<String, String> {
        assert_eq!(id, T);
        self.ordered.lock().unwrap().push((pid, order.clone()));
        sent();
        self.fails.lock().unwrap().clone().map_or(Ok("做完了".into()), Err)
    }
    fn hold_mail(&self, id: &str, hold: bool) {
        assert_eq!(id, T);
        self.held.lock().unwrap().push(hold);
    }
    fn open_talks(&self) -> Vec<OpenTalk> {
        self.talks.lock().unwrap().clone()
    }
    fn release(&self, id: &str) {
        self.released.lock().unwrap().push(id.into());
        if self.lets_go.load(Ordering::SeqCst) {
            self.open.lock().unwrap().retain(|o| o != id);
        }
    }
}

struct CodexEnv {
    base: Arc<FakeEnv>,
    desk: Arc<FakeDesk>,
    on: bool,
}

impl OpsEnv for CodexEnv {
    fn os(&self) -> &dyn Os { self.base.os() }
    fn allow_remote(&self) -> bool { self.base.allow_remote() }
    fn launch(&self, plan: &Plan) -> Result<(), String> { self.base.launch(plan) }
    fn now_ms(&self) -> u64 { Some(self.desk.now.load(Ordering::SeqCst)).filter(|t| *t > 0).unwrap_or_else(|| self.base.now_ms()) }
    fn timing(&self) -> Timing { self.base.timing() }
    fn mod_wait_ms(&self) -> u64 { self.base.mod_wait_ms() }
    fn mod_probe_ms(&self) -> u64 { self.base.mod_probe_ms() }
    fn launch_config(&self) -> Result<LaunchConfig, String> { self.base.launch_config() }
    fn tell(&self, to: &str, text: &str) -> Result<(), String> { self.base.tell(to, text) }
    fn progress(&self, id: &str, detail: &str) -> Result<(), String> { self.base.progress(id, detail) }
    fn handoff_wait_ms(&self) -> u64 { self.base.handoff_wait_ms() }
    fn handoff_poll_ms(&self) -> u64 { self.base.handoff_poll_ms() }
    fn claim_opening(&self, session: &str, who: &PartnerId) -> bool { self.base.claim_opening(session, who) }
    fn release_opening(&self, session: &str, who: &PartnerId) { self.base.release_opening(session, who) }
    fn pi_home(&self) -> PathBuf { self.base.pi_home() }
    fn mono_ms(&self) -> u64 { self.base.mono_ms() }
    fn handoff_wait_notice(&self, shown: &DisplayName, agents: Option<usize>, minutes: u64) -> Result<String, String> { self.base.handoff_wait_notice(shown, agents, minutes) }
    fn relabel_terminal(&self, old: &str, new: &str) { self.base.relabel_terminal(old, new) }
    fn other_panes(&self) -> Vec<crate::launch::stuck_resume::PartnerRef> { self.base.other_panes() }
    fn stop_other_pane(&self, id: &str) -> Result<(), String> { self.base.stop_other_pane(id) }
    fn relaunch_blocked(&self) -> Option<String> { self.base.relaunch_blocked() }
    fn codex_manage(&self) -> bool { self.on }
    fn codex_desk(&self) -> &dyn Desk { &*self.desk }
}

pub(super) struct Case {
    pub r: Rig,
    pub desk: Arc<FakeDesk>,
    pub ops: Arc<PartnerOps>,
    pub who: PartnerId,
}

impl Case {
    pub fn run(&self, op: &str, extra: Value) -> OpResult {
        let mut v = json!({ "name": "手機記得的舊名", "partner_id": self.who.to_string() });
        for (k, x) in extra.as_object().cloned().unwrap_or_default() {
            v[k] = x;
        }
        self.ops.execute(&mk_op(op, v))
    }
    pub fn set_look(&self, status: &'static str) {
        *self.desk.look.lock().unwrap() = Some(Ok(Some(Look { cwd: self.r.work.to_string_lossy().into(), model: Some("gpt-6-sol".into()), effort: Some("high".into()), started_ms: Some(1_798_346_948_000), status, rollout: None })));
    }
    fn free_to_open(&self) -> bool {
        let ok = self.r.env.claim_opening(T, &self.who);
        self.r.env.release_opening(T, &self.who);
        ok
    }
}

fn ops_with(r: &Rig, desk: &Arc<FakeDesk>, on: bool) -> Arc<PartnerOps> {
    let relay = Arc::new(Relay::new("http://127.0.0.1:1/".into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let dirs = OpsDirs { sessions: (&r.sessions).into(), status: r.status.clone(), control: r.control.clone(), projects: (&r.projects).into() };
    let env = Arc::new(CodexEnv { base: r.env.clone(), desk: desk.clone(), on });
    let ops = PartnerOps::new(relay, r.log.clone(), r.handoff.clone(), env, dirs, Arc::new(|typed, _| typed == "T-收發室"));
    ops.set_directory(r.ops.directory.lock().unwrap().clone().unwrap());
    ops
}

pub(super) fn case_on(open: bool, on: bool) -> Case {
    let r = rig(Opt::default());
    let who = if open { rig_engine(&r, "codex", "小寇", Some(T), None) } else { rig_closed(&r, "codex", "小寇", T) };
    let desk = Arc::new(FakeDesk::default());
    desk.names.lock().unwrap().push((T.into(), "小寇".into()));
    if open {
        desk.open.lock().unwrap().push(T.into());
        r.os().table.lock().unwrap().extend([p(600, 100, "bash"), p(610, 600, "node.exe"), p(611, 610, "codex.exe"), p(620, 600, "codex.exe")]);
        r.os().alive.lock().unwrap().extend([600, 610, 611, 620]);
        r.os().cmd.lock().unwrap().extend([
            (610, format!(r#"node "C:\npm\codex.js" -c check_for_update_on_startup=false -s workspace-write resume {T}"#)),
            (611, format!(r"C:\npm\codex.exe -c check_for_update_on_startup=false -s workspace-write resume {T}")),
            (620, r"C:\npm\codex.exe resume 01a2b5d4-0000-7192-893f-000000000000".to_string()),
        ]);
    }
    {
        let mut cfg = r.env.cfg.lock().unwrap();
        cfg.as_mut().unwrap().profiles.insert("codex".into(), Profile { label: "Codex".into(), command: "codex.exe".into(), args: vec!["-s".into(), "workspace-write".into()], engine: "codex".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
    }
    let ops = ops_with(&r, &desk, on);
    Case { r, desk, ops, who }
}

pub(super) fn opened() -> Case {
    case_on(true, true)
}

fn closed() -> Case {
    let c = case_on(false, true);
    c.set_look("idle");
    c
}

#[test]
fn _1917_codex_開關沒開_每個動作都照舊說不支援_什麼都不動() {
    for (open, op) in [(true, "info"), (true, "rename"), (true, "close"), (true, "model"), (true, "handover"), (false, "resume")] {
        let c = case_on(open, false);
        let r = c.run(op, json!({ "new_name": "新寇", "model": "x" }));
        assert_eq!((r.status, r.detail.as_str()), ("failed", UNSUPPORTED), "{op}");
        assert!(c.desk.renamed.lock().unwrap().is_empty() && c.desk.resumed.lock().unwrap().is_empty() && c.r.terminated().is_empty(), "{op}");
    }
}

#[test]
fn _1917_codex_改名_照對話編號改_終端分頁跟著改_對話留著() {
    let c = opened();
    let r = c.run("rename", json!({ "new_name": " 新寇 " }));
    assert_eq!(r.status, "ok", "{}", r.detail);
    assert_eq!(*c.desk.renamed.lock().unwrap(), vec![(T.to_string(), "新寇".to_string())]);
    assert_eq!(*c.r.env.relabeled.lock().unwrap(), vec![("小寇".to_string(), "新寇".to_string())], "舊名用目錄記的現名，不用手機送來的");
    assert_eq!(r.result.unwrap()["new_name"], "新寇");
    assert!(c.r.terminated().is_empty() && c.r.launched().is_empty(), "不用關掉重開");
}

#[test]
fn _1917_codex_改名_各種擋下都講原因_而且沒有真的去改() {
    let refused = |c: &Case, new: &str, want: &str| {
        let r = c.run("rename", json!({ "new_name": new }));
        assert!(r.status == "failed" && r.detail.contains(want), "{new}：{}", r.detail);
        assert!(c.desk.renamed.lock().unwrap().is_empty() && c.r.env.relabeled.lock().unwrap().is_empty(), "{new}");
    };
    let c = opened();
    refused(&c, "有 空格/斜線", "新名字只能用");
    refused(&c, "小寇", "和現在的一樣");
    refused(&c, "別人", "已經有同名的視窗");
    refused(&c, "T-收發室", "已經有同名的視窗");
    c.desk.names.lock().unwrap().push(("other".into(), "另一位".into()));
    c.desk.open.lock().unwrap().push("other".into());
    refused(&c, "另一位", "已經有同名的視窗");
    c.desk.open.lock().unwrap().retain(|o| o != T);
    refused(&c, "新寇", "可能已經關了");
    let off = opened();
    off.r.env.allow_first.store(1, Ordering::SeqCst);
    refused(&off, "新寇", CONSENT_OFF);
}

#[test]
fn _1917_codex_改名沒成功_把原因交回去_終端分頁不改() {
    let c = opened();
    *c.desk.fails.lock().unwrap() = Some("Codex 沒有把名字改過去".into());
    let r = c.run("rename", json!({ "new_name": "新寇" }));
    assert_eq!((r.status, r.detail.as_str()), ("failed", "Codex 沒有把名字改過去"));
    assert!(c.r.env.relabeled.lock().unwrap().is_empty());
}

#[test]
fn _1917_codex_關閉_只結束這一位_終端機和別人的都留著() {
    let c = opened();
    c.set_look("idle");
    let desk = c.desk.clone();
    *c.r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        desk.open.lock().unwrap().retain(|o| o != T);
    }));
    let r = c.run("close", json!({}));
    assert_eq!(r.status, "ok", "{}", r.detail);
    let mut dead = c.r.terminated();
    dead.sort_unstable();
    assert_eq!(dead, [610, 611]);
    assert_eq!(r.result.unwrap()["kept_terminal"], true);
}

#[test]
fn _1917_codex_忙碌或看不出忙不忙_不關_關掉後對話還被佔著要講明() {
    for busy in ["busy", "unknown"] {
        let c = opened();
        c.set_look(busy);
        let r = c.run("close", json!({}));
        assert!(r.status == "failed" && r.detail.contains("等它閒置"), "{busy}：{}", r.detail);
        assert!(c.r.terminated().is_empty(), "{busy}");
    }
    let c = opened();
    c.set_look("idle");
    let r = c.run("close", json!({}));
    assert!(r.status == "ok" && r.detail.contains("背景服務還留著"), "{}", r.detail);
}

#[test]
fn _1917_codex_詳情_交出型號_思考強度_資料夾_時間_對話編號_讀不到的不送() {
    let c = opened();
    c.set_look("busy");
    let v = c.run("info", json!({})).result.unwrap();
    assert_eq!((&v["engine"], &v["model"], &v["effort"], &v["status"]), (&json!("codex"), &json!("gpt-6-sol"), &json!("high"), &json!("busy")));
    assert_eq!((&v["started_at"], &v["pid"], &v["opened_by"]), (&json!(1_798_346_948_000u64), &json!(610), &json!("user")));
    assert_eq!(v.get("session_id"), None, "共用接口：對話編號不送");
    assert_eq!(v["cwd"], json!(c.r.work.to_string_lossy()));
    assert!(v.get("context").is_none());

    *c.desk.look.lock().unwrap() = Some(Ok(Some(Look { cwd: String::new(), model: None, effort: None, started_ms: None, status: "unknown", rollout: None })));
    c.r.os().cmd.lock().unwrap().remove(&610);
    c.r.os().cmd.lock().unwrap().remove(&611);
    let v = c.run("info", json!({})).result.unwrap();
    for k in ["model", "effort", "cwd", "started_at", "pid", "opened_by"] {
        assert!(v.get(k).is_none(), "{k} 讀不到就不送，不編一個");
    }
    *c.desk.look.lock().unwrap() = Some(Err("讀不到這位 Codex 夥伴的對話".into()));
    assert_eq!(c.run("info", json!({})).detail, "讀不到這位 Codex 夥伴的對話");
}

#[test]
fn _1917_codex_喚醒_用原本的名字和資料夾接同一段對話() {
    let c = closed();
    let r = c.run("resume", json!({}));
    assert_eq!(r.status, "ok", "{}", r.detail);
    let got = c.desk.resumed.lock().unwrap().clone();
    assert_eq!(got.len(), 1);
    assert_eq!((got[0].0.as_str(), got[0].2.as_str()), ("小寇", T));
    assert_eq!(canonical_launch_cwd(&got[0].1).unwrap(), canonical_launch_cwd(&c.r.work.to_string_lossy()).unwrap());
    assert_eq!(r.result.unwrap()["session_id"], T);
    assert!(c.r.launched().is_empty(), "不走 Claude 那條");
}

#[test]
fn _1917_codex_喚醒_接不回就明講_不開空的頂替() {
    let refused = |c: &Case, want: &str| {
        let r = c.run("resume", json!({}));
        assert!(r.status == "failed" && r.detail.contains(want), "要有「{want}」：{}", r.detail);
        assert!(c.desk.resumed.lock().unwrap().is_empty() && c.free_to_open(), "{want}");
    };
    let c = closed();
    *c.desk.look.lock().unwrap() = Some(Ok(None));
    refused(&c, NO_RECORD);
    *c.desk.look.lock().unwrap() = Some(Err("讀不到這位 Codex 夥伴的對話".into()));
    refused(&c, "讀不到");
    c.set_look("idle");
    if let Some(Ok(Some(l))) = c.desk.look.lock().unwrap().as_mut() {
        l.cwd = c.r.tmp.path().join("不見了").to_string_lossy().into();
    }
    refused(&c, "已經不存在");
    if let Some(Ok(Some(l))) = c.desk.look.lock().unwrap().as_mut() {
        l.cwd = c.r.tmp.path().to_string_lossy().into();
    }
    refused(&c, "不能從遠端喚醒");
    let c = closed();
    c.r.env.cfg.lock().unwrap().as_mut().unwrap().profiles.remove("codex");
    refused(&c, "沒有可用的 Codex");
    let c = closed();
    c.desk.names.lock().unwrap().push(("other".into(), "小寇".into()));
    c.desk.open.lock().unwrap().push("other".into());
    refused(&c, "已經有同名的視窗開著");
    let c = closed();
    c.desk.open.lock().unwrap().push(T.into());
    refused(&c, "已經在線上");
}

#[test]
fn _1917_codex_喚醒_別條路正在開就不開第二個_開失敗或沒上線都放掉登記() {
    let c = closed();
    assert!(c.r.env.claim_opening(T, &c.who));
    let r = c.run("resume", json!({}));
    assert!(r.status == "failed" && r.detail.contains(crate::launch::opening::BUSY), "{}", r.detail);
    assert!(c.desk.resumed.lock().unwrap().is_empty());

    let c = closed();
    *c.desk.fails.lock().unwrap() = Some("終端開不起來".into());
    let r = c.run("resume", json!({}));
    assert!(r.status == "failed" && r.detail.contains("終端開不起來"), "{}", r.detail);
    assert!(c.free_to_open());

    let c = closed();
    c.desk.never_shows.store(true, Ordering::SeqCst);
    let r = c.run("resume", json!({}));
    assert!(r.status == "unconfirmed" && r.detail.contains("到電腦前看一下"), "{}", r.detail);
    assert!(c.free_to_open());
}

#[test]
fn _1917_codex_目錄沒有列的離線夥伴也叫得回來_代號沿用() {
    let r = rig(Opt::default());
    rig_directory(&r, vec![]);
    let c = closed();
    c.ops.set_directory(r.ops.directory.lock().unwrap().clone().unwrap());
    let got = c.ops.execute(&mk_op("resume", json!({ "name": "小寇", "partner_id": ME, "session_id": T })));
    assert_eq!(got.status, "ok", "{}", got.detail);
    assert_eq!(c.desk.resumed.lock().unwrap().len(), 1);
    assert_eq!(c.ops.take_inherits().len(), 1, "開窗前交代這段對話是這一位");
}

#[test]
fn _1917_codex_切換模型還沒開放_講得清楚() {
    let r = opened().run("model", json!({ "model": "gpt-6-sol" }));
    assert!(r.status == "failed" && r.detail.contains("還不能從這裡切換模型"), "{}", r.detail);
    assert_eq!(opened().run("restart", json!({})).detail, UNSUPPORTED);
}
