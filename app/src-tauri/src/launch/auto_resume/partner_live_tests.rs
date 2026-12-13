use super::tests::entry;
use super::*;
use crate::launch::switch::{Os, Proc};
use serde_json::json;
use std::cell::{Cell, RefCell};

const NEW_SESSION: &str = "5e55a3b1-3681-4a2b-8c3d-0000000000aa";

struct Table(Vec<u32>);

impl Os for Table {
    fn cmdline(&self, pid: u32) -> Option<String> {
        self.0.contains(&pid).then(|| format!("claude --resume {NEW_SESSION}"))
    }
    fn processes(&self) -> Vec<Proc> {
        self.0.iter().map(|p| Proc { pid: *p, ppid: 1, name: "claude".into() }).collect()
    }
    fn alive(&self, pid: u32) -> bool {
        self.0.contains(&pid)
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Ok(())
    }
}

fn lagging_world() -> (Table, Vec<Value>) {
    (Table(vec![700]), vec![json!({ "pid": 700, "sessionId": NEW_SESSION, "name": "改過的新名字", "kind": "interactive" })])
}

#[test]
fn _3681_存檔對話編號落後又改過名_用夥伴代號查到活視窗_不開第二個() {
    let (os, sessions) = lagging_world();
    let stored = entry("甲");
    assert_ne!(stored.facts.session, NEW_SESSION, "前提：存檔記的是舊對話");
    let id = stored.id.clone().unwrap();
    assert!(!already_live(&os, &sessions, &stored.facts.session), "只靠對話編號看不出來");
    let by_id = |p: &PartnerId| *p == id;
    assert!(already_live_for(&os, &sessions, &stored.facts.session, stored.id.as_ref(), &by_id));
    let nobody = |_: &PartnerId| false;
    assert!(!already_live_for(&os, &sessions, &stored.facts.session, stored.id.as_ref(), &nobody), "這位沒有活窗格就照舊要開");
    assert!(already_live_for(&os, &sessions, NEW_SESSION, stored.id.as_ref(), &nobody), "對話編號那一道照舊在");
}

struct Dep {
    alive: Vec<PartnerId>,
    os: Table,
    sessions: Vec<Value>,
    opened: RefCell<Vec<String>>,
    now: Cell<u64>,
}

impl Deps for Dep {
    fn now(&self) -> u64 {
        self.now.get()
    }
    fn sleep(&self, ms: u64) {
        self.now.set(self.now.get() + ms);
    }
    fn free_bytes(&self) -> Option<u64> {
        None
    }
    fn login(&self) -> Login {
        Login::In
    }
    fn live(&self, e: &KnownEntry) -> bool {
        already_live_for(&self.os, &self.sessions, &e.facts.session, e.id.as_ref(), &|id| self.alive.contains(id))
    }
    fn launch(&self, e: &KnownEntry) -> Result<(), String> {
        self.opened.borrow_mut().push(e.name.clone());
        Ok(())
    }
    fn appeared(&self, _e: &KnownEntry) -> bool {
        true
    }
    fn reveal(&self, _e: &KnownEntry) -> bool {
        false
    }
    fn report(&self, _s: &Status) {}
}

fn dep(alive: Vec<PartnerId>) -> Dep {
    let (os, sessions) = lagging_world();
    Dep { alive, os, sessions, opened: RefCell::new(vec![]), now: Cell::new(1_000) }
}

#[test]
fn _3681_接回名單走完整流程_代號已有活視窗就不開_沒有才開() {
    let me = entry("甲");
    let st = run(vec![me.clone()], &dep(vec![me.id.clone().unwrap()]));
    assert_eq!((st.total, st.resumed.len(), st.skipped.len()), (0, 0, 1));
    let d = dep(vec![]);
    let st = run(vec![me.clone()], &d);
    assert_eq!(st.resumed, ["甲"]);
    assert_eq!(*d.opened.borrow(), ["甲"]);
}

#[test]
fn _3681_真實開窗那一道要用代號查_接線守門() {
    let src = crate::settings::src_scan::prod_source(include_str!("../auto_resume.rs")).replace("\r\n", "\n");
    let f = src.split("pub(crate) fn already_live_for(").nth(1).unwrap().split("\n}\n").next().unwrap().to_string();
    assert!(f.contains("id.is_some_and(partner_alive)") && f.contains("already_live(os, sessions, session)"), "{f}");
    let real = src.split("impl Deps for RealDeps").nth(1).unwrap().split("fn unclaim").next().unwrap().to_string();
    assert!(real.contains("e.id.as_ref()") && real.contains("partner_alive(id)"), "{real}");
}
