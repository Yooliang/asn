use super::super::tests::entry;
use super::super::*;
use super::*;
use crate::bridge::known::{test_id, Known, KNOWN_FILE};
use std::cell::{Cell, RefCell};

struct Boot {
    now: Cell<u64>,
    began: Option<u64>,
    checked_at: Option<u64>,
    archived_after_check: HashSet<PartnerId>,
    launched: RefCell<Vec<String>>,
    logs: RefCell<Vec<String>>,
}

impl Boot {
    fn new(checked_at: Option<u64>, archived: &[&str]) -> Boot {
        Boot { now: Cell::new(1_000_000), began: Some(1_000_000), checked_at, archived_after_check: archived.iter().map(|n| test_id(n)).collect(), launched: RefCell::new(vec![]), logs: RefCell::new(vec![]) }
    }
    fn checked(&self) -> bool {
        self.checked_at.is_some_and(|t| self.now.get() >= t)
    }
}

impl Deps for Boot {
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
    fn live(&self, _e: &KnownEntry) -> bool {
        false
    }
    fn launch(&self, e: &KnownEntry) -> Result<(), String> {
        self.launched.borrow_mut().push(e.name.clone());
        Ok(())
    }
    fn appeared(&self, _e: &KnownEntry) -> bool {
        true
    }
    fn reveal(&self, _e: &KnownEntry) -> bool {
        false
    }
    fn report(&self, _s: &Status) {}
    fn began_at(&self) -> Option<u64> {
        self.began
    }
    fn archived_now(&self, e: &KnownEntry) -> bool {
        archived_now(self, e, &|| self.checked(), &|| if self.checked() { self.archived_after_check.clone() } else { HashSet::new() }, &|l| self.logs.borrow_mut().push(l.to_string()))
    }
}

#[test]
fn _5983_電腦關著時在手機封存_開機先等收發室查完封存名單_封存的不接回() {
    let b = Boot::new(Some(1_000_000 + 20_000), &["乙"]);
    let st = run(vec![entry("甲"), entry("乙")], &b);
    assert_eq!(st.resumed, ["甲"]);
    assert_eq!(*b.launched.borrow(), ["甲"], "封存的乙沒有開窗，名單就不會回報它，後台那筆封存留著");
    assert_eq!(st.skipped.iter().map(|s| (s.name.as_str(), s.reason.as_str())).collect::<Vec<_>>(), [("乙", SKIP_ARCHIVED)]);
    assert_eq!(st.total, 1, "封存的不算在這次要接回的數字裡");
}

#[test]
fn _5983_收發室沒通知_開機接回最多等到上限就照現在的做法接回_只等一次也記一行() {
    let b = Boot::new(None, &[]);
    let st = run(vec![entry("甲"), entry("乙")], &b);
    assert_eq!(st.resumed, ["甲", "乙"]);
    assert_eq!(b.now.get() - 1_000_000, ARCHIVE_WAIT_MS + GAP_MS, "從這次接回開始算一次上限，第二位不再等");
    assert_eq!(*b.logs.borrow(), [ARCHIVE_TIMED_OUT], "等到上限沒查到，記一行，不靜默");
}

#[test]
fn _5983_終端服務中斷的接回不等封存名單_照存檔() {
    let mut b = Boot::new(None, &["乙"]);
    b.began = None;
    let st = run(vec![entry("甲"), entry("乙")], &b);
    assert_eq!(st.resumed, ["甲", "乙"], "收發室沒查過時，照存檔（這裡存檔沒有封存）");
    assert_eq!(b.now.get() - 1_000_000, GAP_MS, "一位都不等");
    assert!(b.logs.borrow().is_empty());
}

#[test]
fn _5983_已經查過封存名單_不用等() {
    let b = Boot::new(Some(0), &[]);
    let st = run(vec![entry("甲")], &b);
    assert_eq!(st.resumed, ["甲"]);
    assert_eq!(b.now.get(), 1_000_000, "查過了就直接開，不多等");
}

#[test]
fn _5983_沒有夥伴代號的舊紀錄_不等也不擋() {
    let b = Boot::new(None, &["甲"]);
    let mut old = entry("甲");
    old.id = None;
    assert!(!archived_now(&b, &old, &|| false, &|| [test_id("甲")].into_iter().collect(), &|_| ()));
    assert_eq!(b.now.get(), 1_000_000);
}

#[test]
fn _5983_封存名單從存檔讀_收發室寫進去的開機接回讀得到() {
    let d = tempfile::tempdir().unwrap();
    let mut k = Known::default();
    k.touch(&test_id("乙"), "乙", "claude", 1000);
    k.set_archived([test_id("乙")].into_iter().collect());
    k.save_if_dirty(&d.path().join(KNOWN_FILE), 2000).unwrap();
    assert!(archived_in(d.path(), 3000).contains(&test_id("乙")));
    assert!(archived_in(&d.path().join("沒有這個資料夾"), 3000).is_empty(), "讀不到存檔就當沒有封存，照常接回");
}

#[test]
fn _5983_守門_正式接回每一位開窗前都問收發室查過沒有_封存名單讀存檔() {
    let src = crate::settings::src_scan::prod_source_of("launch/auto_resume.rs", crate::settings::src_scan::module_source("launch/auto_resume.rs")).replace("\r\n", "\n");
    let real = src.split("impl Deps for RealDeps").nth(1).unwrap().split("fn archived_now(").nth(1).unwrap().split("\n    fn ").next().unwrap().to_string();
    assert!(real.contains("crate::bridge::known::archive_checked") && real.contains("archived_in(&self.work_dir") && real.contains("b.log"), "{real}");
    let body = src.split("pub fn run(entries").nth(1).unwrap().split("\n}\n").next().unwrap().to_string();
    let ask = body.find("deps.archived_now(e)").expect("run 要問封存");
    assert!(body.find("deps.live(e)").unwrap() < ask, "已經開著的先跳過，不白等封存名單");
    assert!(ask < body.find("deps.launch(e)").unwrap(), "要在開窗之前問");
}
