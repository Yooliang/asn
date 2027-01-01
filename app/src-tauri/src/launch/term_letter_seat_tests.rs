use super::*;
use crate::launch::typing::letter::{type_letter, Landing, Letter, LETTER_BOOK};
use crate::launch::typing::open_book;
use crate::launch::typing::samples::claude;

fn seat(rig: &Rig, pid: u32) -> Result<String, String> {
    rig.svc.letter_seat(&code_of("小乙"), pid).map(|(_, id)| id)
}

#[test]
fn _9015_夥伴和程序都對得上才給終端() {
    let rig = permission_rig();
    let id = rig.svc.watched_partners()[0].0.clone();
    assert_eq!(seat(&rig, SESSION_PID), Ok(id));
    assert!(seat(&rig, SESSION_PID + 1).is_err(), "不是這扇視窗裡的程序");
    assert!(rig.svc.letter_seat(&code_of("小丙"), SESSION_PID).is_err(), "沒有這位");
    *rig.runner.inner.screen.borrow_mut() = format!("{}[asn-exit {NONCE} 0]\n", claude("idle"));
    assert_eq!(seat(&rig, SESSION_PID), Err(PARTNER_ENDED.to_string()));
}

#[test]
fn _9015_有權限框的終端_一個字都不打() {
    let rig = permission_rig();
    let dir = tempfile::tempdir().unwrap();
    let book = open_book(dir.path(), LETTER_BOOK, 1);
    let letter = Letter { id: "m1", text: "嗨", now: 1 };
    let landing = type_letter(rig.svc.letter_seat(&code_of("小乙"), SESSION_PID), &book, &letter, &|| {});
    assert_eq!(landing, Landing::Elsewhere("畫面上有權限框".into()));
    assert!(sent(&rig).is_empty());
}
