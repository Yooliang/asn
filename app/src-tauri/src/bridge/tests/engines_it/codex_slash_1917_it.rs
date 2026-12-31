use super::*;
use crate::bridge::engines::codex_ops::OpenTalk;
use crate::bridge::partner_ops::{OpsDirs, OpsEnv, PartnerOps};
use crate::bridge::tests::ledger_it::{letter, steps_in};
use crate::launch::codex_open::desk::{Desk, Look};
use crate::launch::codex_open::slash::Order;
use crate::launch::codex_open::stop::Stopped;
use crate::launch::codex_open::succeed::{Asked, Seat};
use crate::launch::config::LaunchConfig;
use crate::launch::switch::{Os, Plan, Timing};
use std::sync::Mutex;

#[derive(Default)]
struct Room(Mutex<Vec<Order>>);

impl Desk for Room {
    fn recorded(&self, _id: &str) -> bool { true }
    fn opened_ms(&self, id: &str) -> Option<u64> { (id == CA).then_some(1) }
    fn open_labels(&self, _except: &str) -> Vec<String> { vec![] }
    fn look(&self, _id: &str) -> Result<Option<Look>, String> { Ok(None) }
    fn rename(&self, _id: &str, _label: &str) -> Result<(), String> { panic!("不改名") }
    fn resume(&self, _c: &LaunchConfig, _label: &str, _cwd: &str, _id: &str) -> Result<u32, String> { panic!("不接回") }
    fn say(&self, _id: &str, _text: &str) -> Result<(), String> { panic!("不送話") }
    fn ask(&self, _id: &str, _who: &str, _text: &str) -> Result<Box<dyn Asked>, String> { panic!("不問話") }
    fn start_new(&self, _c: &LaunchConfig, _seat: &Seat, _words: &str, _made: &mut dyn FnMut(&str)) -> Result<(u32, String), String> { panic!("不開新對話") }
    fn stop_turn(&self, _os: &dyn Os, _pid: Option<u32>, _id: &str) -> Result<Stopped, String> { panic!("不叫停") }
    fn run_slash(&self, _os: &dyn Os, _pid: Option<u32>, id: &str, order: &Order, _idle_ms: u64, sent: &mut dyn FnMut()) -> Result<String, String> {
        assert_eq!(id, CA);
        self.0.lock().unwrap().push(order.clone());
        sent();
        Ok("壓縮好了".into())
    }
    fn hold_mail(&self, _id: &str, _hold: bool) {}
    fn open_talks(&self) -> Vec<OpenTalk> { vec![] }
    fn release(&self, _id: &str) {}
}

struct Env(Arc<Room>, bool);

impl OpsEnv for Env {
    fn os(&self) -> &dyn Os { &crate::launch::switch::RealOs }
    fn allow_remote(&self) -> bool { true }
    fn launch(&self, _plan: &Plan) -> Result<(), String> { Err("不開視窗".into()) }
    fn now_ms(&self) -> u64 { now() }
    fn timing(&self) -> Timing { Timing { close_grace_ms: 0, gone_wait_ms: 0, appear_wait_ms: 0, poll_ms: 1 } }
    fn mod_wait_ms(&self) -> u64 { 1_000 }
    fn mod_probe_ms(&self) -> u64 { 40 }
    fn launch_config(&self) -> Result<LaunchConfig, String> { Err("沒有啟動設定".into()) }
    fn tell(&self, _name: &str, _text: &str) -> Result<(), String> { Ok(()) }
    fn progress(&self, _op_id: &str, _detail: &str) -> Result<(), String> { Ok(()) }
    fn handoff_wait_ms(&self) -> u64 { 0 }
    fn handoff_poll_ms(&self) -> u64 { 1 }
    fn codex_manage(&self) -> bool { self.1 }
    fn codex_desk(&self) -> &dyn Desk { &*self.0 }
}

async fn with_room(cx: &Cx, on: bool) -> (EH, Arc<Room>) {
    let mut h = codex_eh(cx, &[]).await;
    let room = Arc::new(Room::default());
    let dirs = OpsDirs { sessions: h.sessions.path().into(), status: h.core.cfg.status_dir.clone(), control: h.work.path().join("control"), projects: h.work.path().join("projects").into() };
    let ops = PartnerOps::new(h.core.relay.clone(), h.core.log.clone(), h.work.path().join("handoff"), Arc::new(Env(room.clone(), on)), dirs, Arc::new(|_, _| false));
    h.core.set_partner_ops(ops);
    (h, room)
}

fn owner(n: u32, body: &str) -> Value {
    let mut m = to_agent(n, "視窗甲", body);
    for (k, v) in [("trust", "owner"), ("from_agent", "u:3cda66252c34"), ("sender_display", "擁有者")] {
        m[k] = json!(v);
    }
    m
}

#[tokio::test]
async fn _1917_codex_本人打斜線指令_真的執行_結果寄回來_不當文字送進去() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), vec![json!({"id": CA, "name": "視窗甲", "cwdName": "proj-a", "updatedAt": 3000})], &[CA], true, false, &[]);
    let (mut h, room) = with_room(&cx, true).await;
    h.put_pull(owner(1, "/compact")).await;
    h.wait("壓縮的結果", |h| h.fr.acked().contains(&uid(1))).await;
    assert_eq!(*room.0.lock().unwrap(), [Order::Compact]);
    h.put_pull(owner(2, "/model gpt")).await;
    h.wait("擋下的說明", |h| h.fr.acked().contains(&uid(2))).await;
    let bodies: Vec<String> = h.fr.sent().iter().map(|m| m["body"].as_str().unwrap().to_string()).collect();
    assert!(bodies.len() == 2 && bodies[0] == "壓縮好了" && bodies[1].contains("「/model」在這裡不能用"), "{bodies:?}");
    assert!(cx.queues().is_empty() && room.0.lock().unwrap().len() == 1);
}

#[tokio::test]
async fn _1917_codex_信走帳本時_執行前先領走_做完才記做完() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), vec![json!({"id": CA, "name": "視窗甲", "cwdName": "proj-a", "updatedAt": 3000})], &[CA], true, false, &[]);
    let (mut h, room) = with_room(&cx, true).await;
    h.fr.pair(&[("n:T/視窗甲", "視窗甲")]);
    h.core.pull("startup", now()).await;
    let mut mail = owner(1, "/compact");
    mail["expects_reply"] = json!(false);
    h.fr.say_to("n:T/視窗甲", 1, letter(1, mail));
    h.core.pull_mail("bell-mail", now()).await;
    assert_eq!(steps_in(h.work.path()).first(), Some(&("claimed".to_string(), 1)), "先領走，別處才不會再催或再做一次");
    h.wait("壓縮的結果", |h| !h.fr.sent().is_empty()).await;
    let mut steps = steps_in(h.work.path());
    for _ in 0..80 {
        if steps.iter().any(|s| s.0 == "done") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        h.core.pull("poll", now()).await;
        steps = steps_in(h.work.path());
    }
    assert_eq!(steps, [("claimed".to_string(), 1), ("done".to_string(), 1)]);
    assert_eq!(*room.0.lock().unwrap(), [Order::Compact]);
}

#[tokio::test]
async fn _1917_codex_入口沒開_或不是本人打的_照舊當文字送() {
    for (on, mail) in [(false, owner(1, "/compact")), (true, to_agent(1, "視窗甲", "/compact"))] {
        let d = tempfile::tempdir().unwrap();
        let cx = codex_fx(d.path(), vec![json!({"id": CA, "name": "視窗甲", "cwdName": "proj-a", "updatedAt": 3000})], &[CA], true, false, &[("FAKE_CODEX_REPLY", "好")]);
        let (mut h, room) = with_room(&cx, on).await;
        h.put_pull(mail).await;
        h.wait("排進佇列", |_| !cx.queues().is_empty()).await;
        assert!(room.0.lock().unwrap().is_empty());
    }
}
