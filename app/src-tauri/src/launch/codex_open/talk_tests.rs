use super::stop::{stop_with, Hands, Stopped, not_reachable_text, not_working_text, still_going_text};
use super::succeed::{answer_of, queue_unless_paused, Answer};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};

const M: &str = "asn-1";

fn turn(text: &str, status: &str, done: Option<u64>, reply: Option<&str>) -> Value {
    let mut items = vec![json!({ "type": "userMessage", "content": [{ "type": "text", "text": text }] })];
    items.extend(reply.map(|r| json!({ "type": "agentMessage", "text": r, "phase": null })));
    json!({ "id": "t", "status": status, "startedAt": 100, "completedAt": done, "items": items })
}

#[test]
fn _1917_交接的回覆_只認自己問的那一輪_還在做_做完_壞掉_被按中斷分得出來() {
    let list = |t: Vec<Value>| json!({ "data": t });
    let ask = |t: Vec<Value>| answer_of(&list(t), M, "小寇", Some(0));
    assert_eq!(ask(vec![turn("別的信", "completed", Some(9), Some("別的回覆"))]), Answer::Waiting, "還沒輪到");
    assert_eq!(ask(vec![turn("寫交接（asn-mail:asn-1）", "inProgress", None, None)]), Answer::Waiting);
    assert_eq!(ask(vec![turn("寫交接（asn-mail:asn-1）", "interrupted", None, None)]), Answer::Waiting, "從外面讀，進行中的一輪會寫 interrupted 但沒有結束時間");
    assert_eq!(ask(vec![turn("後來的", "completed", Some(9), Some("後")), turn("寫交接（asn-mail:asn-1）", "completed", Some(9), Some("交接全文"))]), Answer::Done("交接全文".into()));
    assert_eq!(ask(vec![turn("別的", "interrupted", Some(9), None)]), Answer::Paused, "佇列停住了，等再久也不會輪到");
    let Answer::Broke(why) = ask(vec![turn("寫交接（asn-mail:asn-1）", "interrupted", Some(9), None)]) else { panic!("被停掉的那一輪不算交接") };
    assert!(why.contains("沒有做完"), "{why}");
}

#[derive(Default)]
struct Fake {
    running: RefCell<Vec<Option<&'static str>>>,
    daemon: bool,
    reach: bool,
    empty: bool,
    did: RefCell<Vec<String>>,
    stops_after: Cell<usize>,
}

impl Fake {
    fn new(daemon: bool, stops_after: usize) -> Fake {
        Fake { running: RefCell::new(vec![Some("t1")]), daemon, reach: true, empty: true, did: RefCell::default(), stops_after: Cell::new(stops_after) }
    }
    fn hit(&self, what: &str) {
        self.did.borrow_mut().push(what.to_string());
        let left = self.stops_after.get().saturating_sub(1);
        self.stops_after.set(left);
        if left == 0 {
            self.running.replace(vec![None]);
        }
    }
}

impl Hands for Fake {
    fn running(&self) -> Result<Option<String>, String> { Ok(self.running.borrow()[0].map(String::from)) }
    fn in_daemon(&self) -> bool { self.daemon }
    fn daemon_stop(&self, turn: &str) -> Result<(), String> { self.hit(&format!("interrupt {turn}")); Ok(()) }
    fn daemon_say(&self, text: &str) -> Result<(), String> { assert!(text.contains("不要接著做它")); self.did.borrow_mut().push("say".into()); Ok(()) }
    fn press_esc(&self) -> Result<(), String> {
        if !self.reach { return Err(not_reachable_text().into()); }
        self.hit("esc");
        Ok(())
    }
    fn type_when_empty(&self, _p: &str, text: &str) -> Result<bool, String> { assert!(text.contains("不要接著做它")); self.did.borrow_mut().push("type".into()); Ok(self.empty) }
    fn takes_words(&self) -> Result<(), crate::bridge::engines::codex_state::NoOutsideWords> { Ok(()) }
    fn turns(&self) -> Result<Value, String> { panic!("叫停不列對話輪次") }
    fn daemon_do(&self, method: &'static str, _params: Value) -> Result<(), String> { panic!("叫停不送 {method}") }
    fn sleep(&self, _ms: u64) {}
}

#[test]
fn _1917_叫停_沒在做就不按_在做就按到停_停了才讓排著的信接著做() {
    let idle = Fake::new(false, 1);
    idle.running.replace(vec![None]);
    assert_eq!(stop_with(&idle), Err(not_working_text().into()));
    assert!(idle.did.borrow().is_empty(), "沒在做時一個鍵都不送");

    let own = Fake::new(false, 1);
    assert_eq!(stop_with(&own), Ok(Stopped::MailGoesOn));
    assert_eq!(*own.did.borrow(), ["esc", "type"]);
    let twice = Fake::new(false, 2);
    assert_eq!(stop_with(&twice), Ok(Stopped::MailGoesOn), "第一下只關掉小選單時再按一次");
    assert_eq!(*twice.did.borrow(), ["esc", "esc", "type"]);

    let served = Fake::new(true, 1);
    assert_eq!(stop_with(&served), Ok(Stopped::MailGoesOn));
    assert_eq!(*served.did.borrow(), ["interrupt t1", "say"]);
}

#[test]
fn _1917_叫停_輸入框有字就不碰_停不下來和按不到各講原因() {
    let typing = Fake { empty: false, ..Fake::new(false, 1) };
    assert_eq!(stop_with(&typing), Ok(Stopped::MailWaits));
    let stuck = Fake::new(false, 99);
    assert_eq!(stop_with(&stuck), Err(still_going_text().into()));
    assert_eq!(*stuck.did.borrow(), ["esc", "esc"], "停不下來就不再送別的");
    let far = Fake { reach: false, ..Fake::new(false, 1) };
    assert_eq!(stop_with(&far), Err(not_reachable_text().into()));
}

#[test]
fn _1917_輸入框是不是空的_看畫面最下面那一格() {
    let empty = "› Ask Codex to do anything";
    let screen = |last: &str| format!("› 第三封\n■ Conversation interrupted\n────\n{last}\n────\n  GPT-6 Sol high · ~/w · 小寇\n");
    assert!(crate::launch::term::input_is_empty(&screen(empty), empty));
    assert!(!crate::launch::term::input_is_empty(&screen("› 我正在打的草稿"), empty));
    assert!(!crate::launch::term::input_is_empty(&format!("{empty}\n› 還沒送出的字\n"), empty), "上面捲過去的不算");
    assert!(!crate::launch::term::input_is_empty("什麼都沒有", empty));
}

#[test]
fn _1917_按過中斷的視窗_不把交接的請求排進去_免得之後才跑出來() {
    let turns = |status: &str| Ok(json!({ "data": [{ "status": status, "startedAt": 5, "completedAt": 9, "items": [] }] }));
    assert_eq!(queue_unless_paused(turns("interrupted"), || panic!("不該排進去")), Ok(None));
    assert_eq!(queue_unless_paused(turns("completed"), || Ok("m".into())), Ok(Some("m".into())));
    assert_eq!(queue_unless_paused(Ok(json!({ "data": [] })), || Ok("m".into())), Ok(Some("m".into())));
    assert_eq!(queue_unless_paused(Err("讀不到".into()), || panic!("狀況不明不排")), Err("讀不到".into()));
}
