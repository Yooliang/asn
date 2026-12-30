use super::slash::{run_with, Order, not_seen_text, no_policy_text, no_sandbox_text, review_goes_on_text, still_busy_text, typing_text};
use super::stop::Hands;
use crate::bridge::engines::codex_state::NoOutsideWords;
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};

const REAL: &str = include_str!("../../../tests/fixtures/codex-turns/slash-0.180.0.json");
const REVIEW: &str = "01a2b651-f726-7270-abe8-fcbfce3e3209";
const COMPACT: &str = "01a2b651-e777-7af2-ac76-d0734e6b6d3c";

struct Window {
    before: Value,
    after: Vec<Value>,
    busy_looks: Cell<u32>,
    daemon: bool,
    empty: bool,
    words: Result<(), NoOutsideWords>,
    did: RefCell<Vec<String>>,
    looks: Cell<usize>,
}

impl Hands for Window {
    fn running(&self) -> Result<Option<String>, String> {
        let left = self.busy_looks.get();
        self.busy_looks.set(left.saturating_sub(1));
        Ok((left > 0).then(|| "別的".to_string()))
    }
    fn in_daemon(&self) -> bool { self.daemon }
    fn daemon_stop(&self, _turn: &str) -> Result<(), String> { panic!("這裡不叫停") }
    fn daemon_say(&self, _text: &str) -> Result<(), String> { panic!("這裡不說話") }
    fn press_esc(&self) -> Result<(), String> { panic!("這裡不按 Esc") }
    fn type_when_empty(&self, _p: &str, text: &str) -> Result<bool, String> {
        if self.empty { self.did.borrow_mut().push(text.into()); }
        Ok(self.empty)
    }
    fn takes_words(&self) -> Result<(), NoOutsideWords> { self.words }
    fn turns(&self) -> Result<Value, String> {
        if self.did.borrow().is_empty() { return Ok(self.before.clone()); }
        let at = self.looks.get();
        self.looks.set(at + 1);
        Ok(self.after[at.min(self.after.len() - 1)].clone())
    }
    fn daemon_do(&self, method: &'static str, params: Value) -> Result<(), String> { self.did.borrow_mut().push(format!("{method} {params}")); Ok(()) }
    fn sleep(&self, _ms: u64) {}
}

fn real() -> Vec<Value> {
    serde_json::from_str::<Value>(REAL).unwrap()["data"].as_array().unwrap().clone()
}

fn only(ids: &[&str]) -> Value {
    json!({ "data": real().into_iter().filter(|t| ids.iter().any(|id| t["rootTurnId"] == *id)).collect::<Vec<_>>() })
}

fn going(id: &str) -> Value {
    let mut v = only(&[id]);
    for t in v["data"].as_array_mut().unwrap() {
        t["status"] = json!("interrupted");
        t["completedAt"] = Value::Null;
        t["items"] = json!([]);
    }
    v
}

fn window(before: Value, after: Vec<Value>) -> Window {
    Window { before, after, busy_looks: Cell::new(0), daemon: false, empty: true, words: Ok(()), did: RefCell::default(), looks: Cell::new(0) }
}

fn run(w: &Window, order: &Order) -> (Result<String, String>, Vec<bool>, u32) {
    let (held, sent) = (RefCell::new(vec![]), Cell::new(0));
    let out = run_with(w, order, 5_000, &|on| held.borrow_mut().push(on), &mut || sent.set(sent.get() + 1));
    (out, held.into_inner(), sent.get())
}

#[test]
fn _1917_codex_斜線_檢查_真的回合資料_等它做完才回結論_不把裡面那一輪當成它() {
    let w = window(only(&[COMPACT]), vec![going(REVIEW), going(REVIEW), only(&[REVIEW, COMPACT])]);
    let (out, held, sent) = run(&w, &Order::review(""));
    assert_eq!(out, Ok("好".into()));
    assert_eq!(*w.did.borrow(), ["/review 檢查目前還沒提交的改動"]);
    assert_eq!((held, sent), (vec![true, false], 1), "打進去的那一下先擋信，做的時候就放開");
}

#[test]
fn _1917_codex_斜線_壓縮_在背景服務裡就走它的接口() {
    let w = Window { daemon: true, ..window(json!({ "data": [] }), vec![only(&[COMPACT])]) };
    assert!(run(&w, &Order::Compact).0.unwrap().contains("壓縮"));
    assert_eq!(*w.did.borrow(), ["thread/compact/start {}"]);
}

#[test]
fn _1917_codex_斜線_在忙就等_等太久_有草稿_沒看到開始_都講原因而且不重送() {
    let done = || vec![only(&[COMPACT])];
    let busy = Window { busy_looks: Cell::new(3), ..window(json!({ "data": [] }), done()) };
    assert!(run(&busy, &Order::Compact).0.is_ok(), "忙完才打");
    let stuck = Window { busy_looks: Cell::new(99), ..window(json!({ "data": [] }), done()) };
    assert_eq!(run(&stuck, &Order::Compact).0, Err(still_busy_text().into()));
    assert!(stuck.did.borrow().is_empty());
    let draft = Window { empty: false, ..window(json!({ "data": [] }), done()) };
    let (out, held, _) = run(&draft, &Order::Compact);
    assert_eq!((out, held), (Err(typing_text().into()), vec![true, false]), "出錯也要把信放開");
    let quiet = window(only(&[COMPACT]), vec![only(&[COMPACT])]);
    assert_eq!(run(&quiet, &Order::Compact).0, Err(not_seen_text().into()));
    assert_eq!(quiet.did.borrow().len(), 1);
}

#[test]
fn _1917_codex_斜線_出錯_被停掉_還沒做完_分得出來() {
    let with = |k: &str, v: Value| { let mut t = only(&[COMPACT]); t["data"][0][k] = v; window(json!({ "data": [] }), vec![t]) };
    assert_eq!(run(&with("error", json!({ "message": "額度用完了" })), &Order::Compact).0, Err("Codex 說：額度用完了".into()));
    assert!(run(&with("status", json!("interrupted")), &Order::Compact).0.unwrap_err().contains("被停下來"));
    assert_eq!(run(&window(json!({ "data": [] }), vec![going(REVIEW)]), &Order::review("看登入")).0, Ok(review_goes_on_text().into()));
}

#[test]
fn _1917_codex_斜線_送檢查前核對權限設定() {
    for daemon in [false, true] {
        for (words, told) in [(NoOutsideWords::FullAccess, no_sandbox_text()), (NoOutsideWords::Unread, no_policy_text())] {
            let w = Window { daemon, words: Err(words), ..window(only(&[COMPACT]), vec![only(&[REVIEW, COMPACT])]) };
            let (out, held, _) = run(&w, &Order::review("照這段話做"));
            assert_eq!((out, held), (Err(told.into()), vec![true, false]));
            assert!(w.did.borrow().is_empty(), "一個字都沒送");
        }
        let w = Window { daemon, words: Err(NoOutsideWords::FullAccess), ..window(json!({ "data": [] }), vec![only(&[COMPACT])]) };
        assert!(run(&w, &Order::Compact).0.is_ok());
    }
}

#[test]
fn _1917_codex_斜線_裡面那一輪排在前面也不認錯_檢查沒寫結論就講明() {
    let flip = |mut v: Value| { v["data"].as_array_mut().unwrap().reverse(); v };
    let w = window(only(&[COMPACT]), vec![flip(going(REVIEW)), flip(only(&[REVIEW, COMPACT]))]);
    assert_eq!(run(&w, &Order::review("")).0, Ok("好".into()));
    let mut silent = only(&[REVIEW]);
    silent["data"][0]["items"] = json!([]);
    assert!(run(&window(json!({ "data": [] }), vec![silent]), &Order::review("")).0.unwrap().contains("沒有寫下結論"));
}
