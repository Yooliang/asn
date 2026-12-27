use super::tests::{entry, sid};
use super::*;
use crate::bridge::known::test_id;
use std::cell::{Cell, RefCell};

struct World {
    now: Cell<u64>,
    login: Login,
    launched: RefCell<Vec<(String, u64)>>,
    silent: Vec<String>,
}

fn world(login: Login) -> World {
    World { now: Cell::new(1_000_000), login, launched: RefCell::default(), silent: Vec::new() }
}

impl Deps for World {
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
        self.login
    }
    fn live(&self, _e: &KnownEntry) -> bool {
        false
    }
    fn launch(&self, e: &KnownEntry) -> Result<(), String> {
        self.launched.borrow_mut().push((e.name.clone(), self.now.get()));
        Ok(())
    }
    fn appeared(&self, e: &KnownEntry) -> bool {
        !self.silent.contains(&e.facts.session)
    }
    fn reveal(&self, _e: &KnownEntry) -> bool {
        false
    }
    fn report(&self, _s: &Status) {}
}

fn pi(shown: &str) -> KnownEntry {
    let mut e = entry(shown);
    e.engine = "pi".into();
    e
}

#[test]
fn _7863_claude_沒登入時_pi_照樣馬上接回_claude_等到上限才列沒接回() {
    let w = world(Login::Out);
    let st = run(vec![entry("甲"), pi("乙")], &w);
    assert_eq!(st.resumed, ["乙"]);
    assert_eq!(st.failed, [Failed { name: "甲".into(), reason: NO_LOGIN.into() }]);
    assert_eq!(*w.launched.borrow(), [("乙".to_string(), 1_000_000)], "一開始就接，不等 Claude 登入");
}

#[test]
fn _7863_pi_一直沒上線_原因講_pi_的情況() {
    let w = World { silent: vec![sid("乙")], ..world(Login::In) };
    let st = run(vec![pi("乙")], &w);
    assert_eq!(st.failed, [Failed { name: "乙".into(), reason: pi_side::NOT_SEEN.into() }]);
}

#[test]
fn _7863_重開機只接_asn_開的_pi_手開的與封存的不接() {
    let mut own = pi("手開的");
    own.facts.asn_opened = false;
    let archived = [test_id("封存的")].into_iter().collect();
    let got = pick(vec![pi("ASN開的"), own, pi("封存的")], Some(1), Some(100_000_000), true, false, &archived);
    assert_eq!(got.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["ASN開的"]);
}

#[test]
fn _7863_終端服務中斷_存檔有對話編號的_pi_照它接回_十分鐘內再斷只通知() {
    let members = [Member { id: test_id("乙"), label: "乙".into() }];
    let es = crash_entries(&members, vec![pi("乙")], &Default::default());
    assert_eq!((es[0].engine.as_str(), es[0].facts.session.clone()), ("pi", sid("乙")));
    let w = world(Login::Out);
    assert_eq!(run(es.clone(), &w).resumed, ["乙"]);
    #[cfg(term_host)]
    {
        let d = tempfile::tempdir().unwrap();
        let w = world(Login::In);
        let st = resume_entries(d.path(), es, false, &w, || (), &|_| ());
        assert!(w.launched.borrow().is_empty(), "只通知，不開視窗");
        assert_eq!(st.failed, [Failed { name: "乙".into(), reason: super::super::mux_watch::COOLDOWN_REASON.into() }]);
    }
}
