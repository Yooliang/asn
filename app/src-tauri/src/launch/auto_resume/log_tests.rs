use super::tests::entry;
use super::*;
use std::cell::{Cell, RefCell};

struct Dep {
    now: Cell<u64>,
    broken: PartnerId,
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
    fn live(&self, _e: &KnownEntry) -> bool {
        false
    }
    fn launch(&self, e: &KnownEntry) -> Result<(), String> {
        if e.id.as_ref() == Some(&self.broken) { Err("壞了".into()) } else { Ok(()) }
    }
    fn appeared(&self, _e: &KnownEntry) -> bool {
        true
    }
    fn reveal(&self, _e: &KnownEntry) -> bool {
        false
    }
    fn report(&self, _s: &Status) {}
}

#[cfg(term_host)]
#[test]
fn _3681_接回的記錄寫進呼叫端給的函式_有結果也有沒接回的原因_沒有憑證() {
    let work = tempfile::tempdir().unwrap();
    let (a, b) = (entry("甲"), entry("乙"));
    let deps = Dep { now: Cell::new(1_000), broken: b.id.clone().unwrap() };
    let lines = RefCell::new(Vec::<String>::new());
    let st = resume_entries_why(work.path(), vec![a, b], true, WHY_CRASH, &deps, || (), &|l| lines.borrow_mut().push(l.to_string()));
    assert_eq!((st.resumed.len(), st.failed.len()), (1, 1));
    assert_eq!(*lines.borrow(), ["mux-resume total=2 resumed=1 failed=1", "mux-resume 沒接回：乙（開不起來：壞了）"]);
    assert!(lines.borrow().iter().all(|l| !l.contains("token") && !l.contains("Bearer") && !l.contains("sk-")));
    assert!(crate::launch::mux_round::read_resume_notice(work.path()).is_some());
    let none = RefCell::new(Vec::<String>::new());
    resume_entries_why(work.path(), vec![entry("甲")], false, WHY_CRASH, &deps, || (), &|l| none.borrow_mut().push(l.to_string()));
    assert!(none.borrow().is_empty(), "十分鐘內第二次不接回，沒有接回結果可寫");
}
