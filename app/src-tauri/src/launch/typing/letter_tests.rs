use super::letter::{type_letter, Landing, Letter, LETTER_BOOK};
use super::samples::claude;
use super::*;
use crate::launch::term_port::{TermListed, ViewMeta};
use std::cell::{Cell, RefCell};
use std::time::Duration;

const MAIL: &str = "[ASN_HEAD]\n寄件人：擁有者\n[ASN_HEAD_END]\n[ASN_BODY]\n嗨\n[ASN_BODY_END]";
const GONE: &str = "找不到這個夥伴視窗";

#[derive(Default)]
struct Pane {
    boxed: RefCell<String>,
    sent: RefCell<Vec<String>>,
    asks_after_paste: Cell<bool>,
    asking: Cell<bool>,
}

impl TermPort for Pane {
    fn term_id_of(&self, _: &str) -> Result<String, String> {
        unreachable!()
    }
    fn list(&self) -> Vec<TermListed> {
        unreachable!()
    }
    fn text(&self, id: &str) -> Result<String, String> {
        assert_eq!(id, "t1");
        if self.asking.get() {
            return Ok(claude("permission"));
        }
        let text = self.boxed.borrow();
        let shown = if text.contains('\n') { format!("[Pasted text #1 +{} lines]", text.matches('\n').count()) } else { text.clone() };
        Ok(claude("idle").replace("❯\u{a0}", &format!("❯\u{a0}{shown}")))
    }
    fn meta(&self, _: &str, _: Duration) -> Result<ViewMeta, String> {
        unreachable!()
    }
    fn send(&self, _: &str, data: &str, paste: bool) -> Result<(), String> {
        if paste {
            self.boxed.borrow_mut().push_str(data);
            self.asking.set(self.asks_after_paste.get());
        } else {
            self.sent.borrow_mut().push(self.boxed.take());
        }
        Ok(())
    }
    fn stop(&self, _: &str) -> Result<(), String> {
        unreachable!()
    }
}

struct Desk(tempfile::TempDir);

impl Desk {
    fn new() -> Desk {
        Desk(tempfile::tempdir().unwrap())
    }

    fn give(&self, pane: Option<&Pane>, text: &str) -> Landing {
        let book = open_book(self.0.path(), LETTER_BOOK, 1);
        let seat = pane.map(|p| (p as &dyn TermPort, "t1".to_string())).ok_or_else(|| GONE.to_string());
        type_letter(seat, &book, &Letter { id: "m1", text, now: 1 }, &|| {})
    }
}

#[test]
fn _9015_打進去按_enter_同一封再來不再打() {
    let (desk, pane) = (Desk::new(), Pane::default());
    assert_eq!(desk.give(Some(&pane), MAIL), Landing::Sent);
    assert_eq!(desk.give(Some(&pane), MAIL), Landing::Sent);
    assert_eq!(desk.give(None, MAIL), Landing::Sent, "視窗已經不在了也記得打過");
    assert_eq!(*pane.sent.borrow(), [MAIL]);
}

#[test]
fn _9015_還沒打就找不到終端_換別條送() {
    assert_eq!(Desk::new().give(None, MAIL), Landing::Elsewhere(GONE.into()));
}

#[test]
fn _9015_太長的信不存成檔案_換別條送() {
    let (desk, pane) = (Desk::new(), Pane::default());
    let long = format!("{MAIL}\n{}", "字".repeat(10_001));
    assert!(matches!(desk.give(Some(&pane), &long), Landing::Elsewhere(_)));
    assert_eq!((pane.boxed.take(), pane.sent.take()), (String::new(), vec![]));
}

#[test]
fn _9015_本人在框裡打了字_不動它_換別條送() {
    let (desk, pane) = (Desk::new(), Pane { boxed: RefCell::new("我打到一半".into()), ..Default::default() });
    assert_eq!(desk.give(Some(&pane), MAIL), Landing::Elsewhere("輸入框裡已經有字".into()));
    assert_eq!((pane.boxed.take().as_str(), pane.sent.take()), ("我打到一半", vec![]));
}

#[test]
fn _9015_貼上後跳出權限框_字留著不改走別條_框關了只補按_enter() {
    let (desk, pane) = (Desk::new(), Pane::default());
    pane.asks_after_paste.set(true);
    assert!(matches!(desk.give(Some(&pane), MAIL), Landing::Left(_)));
    assert!(matches!(desk.give(Some(&pane), MAIL), Landing::Left(_)), "框還開著");
    assert!(matches!(desk.give(None, MAIL), Landing::Left(_)), "終端一時找不到，字可能還在");
    assert!(pane.sent.borrow().is_empty());
    pane.asking.set(false);
    assert_eq!(desk.give(Some(&pane), MAIL), Landing::Sent);
    assert_eq!(*pane.sent.borrow(), [MAIL]);
}

#[test]
fn _9015_打到一半程式結束_不管終端還在不在都說不確定() {
    let (desk, pane) = (Desk::new(), Pane::default());
    std::fs::write(desk.0.path().join(LETTER_BOOK), r#"{"m1":{"state":"typing","at":1}}"#).unwrap();
    for seat in [Some(&pane), None] {
        assert_eq!(desk.give(seat, MAIL), Landing::Unsure(EARLIER.into()));
    }
    assert!(pane.boxed.borrow().is_empty());
}
