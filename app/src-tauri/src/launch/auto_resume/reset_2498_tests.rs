use super::reset_note::ResetSet;
use super::tests::{entry, sid};
use super::*;
use std::cell::Cell;

const SESSION: &str = "cccccccc-2498-4498-8498-cccccccccccc";
const OTHER: &str = "dddddddd-2498-4498-8498-dddddddddddd";

struct Quiet {
    now: Cell<u64>,
    reset: Vec<String>,
    gone: Vec<String>,
}

impl Quiet {
    fn new(reset: &[&str], gone: &[&str]) -> Quiet {
        Quiet { now: Cell::new(1_000_000), reset: reset.iter().map(|n| sid(n)).collect(), gone: gone.iter().map(|n| sid(n)).collect() }
    }
}

impl Deps for Quiet {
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
    fn live(&self, _: &KnownEntry) -> bool {
        false
    }
    fn launch(&self, _: &KnownEntry) -> Result<(), String> {
        Ok(())
    }
    fn appeared(&self, e: &KnownEntry) -> bool {
        !self.gone.contains(&e.facts.session)
    }
    fn reveal(&self, _: &KnownEntry) -> bool {
        false
    }
    fn report(&self, _: &Status) {}
    fn opened_reset(&self, e: &KnownEntry) -> bool {
        self.reset.contains(&e.facts.session)
    }
}

#[test]
fn _2498_接回時名字被改回存檔名_結果裡列出名字_沒有時不多一個欄位() {
    let st = run(vec![entry("甲"), entry("乙")], &Quiet::new(&["乙"], &[]));
    assert_eq!(st.resumed, ["甲", "乙"]);
    assert_eq!(st.reset, ["乙"], "只有名字被改回存檔名的那位；名字本來就合規的不列");
    let json = serde_json::to_string(&st).unwrap();
    assert!(json.contains("\"reset\":[\"乙\"]"), "{json}");
    let none = run(vec![entry("甲")], &Quiet::new(&[], &[]));
    assert!(none.reset.is_empty() && !serde_json::to_string(&none).unwrap().contains("reset"), "沒有被改回就不多一個欄位");
}

#[test]
fn _2498_沒接回來的不算被改回() {
    let st = run(vec![entry("乙")], &Quiet::new(&["乙"], &["乙"]));
    assert!(st.resumed.is_empty() && st.reset.is_empty(), "{st:?}");
}

#[test]
fn _2498_舊結果檔沒有這個欄位也讀得回來() {
    let old = r#"{"state":"done","total":1,"resumed":["甲"],"failed":[],"at":1}"#;
    let v: serde_json::Value = serde_json::from_str(old).unwrap();
    assert!(v.get("reset").is_none());
    let st = run(vec![entry("甲")], &Quiet::new(&[], &[]));
    let back: serde_json::Value = serde_json::to_value(&st).unwrap();
    assert!(back.get("reset").is_none());
}

#[test]
fn _2498_旗標只認這一輪開窗的那位_讀了就清() {
    let set = ResetSet::default();
    set.begin();
    set.note(SESSION);
    assert!(!set.take(SESSION), "這一輪沒立旗標，不算被改回");
    super::super::resume_name::mark_reset();
    set.note(SESSION);
    assert!(!set.take(OTHER), "別的對話不受影響");
    assert!(set.take(SESSION));
    assert!(!set.take(SESSION), "讀一次就清掉");
    super::super::resume_name::mark_reset();
    set.begin();
    set.note(SESSION);
    assert!(!set.take(SESSION), "開窗前先清掉上一位留下的旗標，不串到下一位");
    assert!(!set.take("不是對話編號"));
}

#[test]
fn _2498_守門_名字被改回存檔名時開窗函式立旗標_接回先清再開再讀() {
    let local = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/local.rs")).replace("\r\n", "\n");
    let start = local.split("pub fn start_resumed_window(").nth(1).expect("找得到 start_resumed_window").split("\n}\n").next().unwrap().to_string();
    let (m, e) = (start.find("Source::Rejected"), start.find("ensure_name_free("));
    assert!(start.contains("mark_reset()") && matches!((m, e), (Some(m), Some(e)) if m < e), "名字被改回存檔名要在開窗前立旗標：{start}");
    let auto = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/auto_resume.rs")).replace("\r\n", "\n");
    let (b, s, n) = (auto.find("self.reset.begin()"), auto.find("start_resumed_window("), auto.find("self.reset.note("));
    assert!(matches!((b, s, n), (Some(b), Some(s), Some(n)) if b < s && s < n), "接回要先清旗標、開窗、再讀旗標");
    assert!(auto.contains("fn opened_reset(&self, e: &KnownEntry) -> bool { self.reset.take(&e.facts.session) }"));
}

#[test]
fn _2498_接回通知檔帶被改回存檔名的名字_終端服務中斷與重開機都有_沒有時不多欄位() {
    for why in [WHY_CRASH, WHY_BOOT] {
        let d = tempfile::tempdir().unwrap();
        resume_entries_why(d.path(), vec![entry("甲"), entry("乙")], true, why, &Quiet::new(&["乙"], &[]), || (), &|_| ());
        let n = crate::launch::mux_round::read_resume_notice_full(d.path()).unwrap();
        assert_eq!(n.renamed, ["乙"], "只有被改回的那位");
        let none = tempfile::tempdir().unwrap();
        resume_entries_why(none.path(), vec![entry("甲")], true, why, &Quiet::new(&[], &[]), || (), &|_| ());
        let text = std::fs::read_to_string(none.path().join(crate::launch::mux_round::RESUME_NOTICE_FILE)).unwrap();
        assert!(!text.contains("renamed"), "沒有被改回就不多欄位：{text}");
    }
}
