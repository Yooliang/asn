use super::agy::Agy;
use super::claude::Claude;
use super::grok::Grok;
use super::samples::*;
use super::*;
use crate::launch::term_port::{TermListed, ViewMeta};
use serde_json::Value;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::time::Duration;

const UNREADABLE: &str = "<讀不到>";

#[derive(Default)]
struct Fake {
    screens: RefCell<VecDeque<String>>,
    sent: RefCell<Vec<(String, bool)>>,
    refuse_paste: bool,
    refuse_enter: bool,
    book_file: Option<std::path::PathBuf>,
    book_at_paste: RefCell<String>,
}

impl Fake {
    fn showing(screens: &[String]) -> Fake {
        Fake { screens: RefCell::new(screens.iter().cloned().collect()), ..Default::default() }
    }

    fn sent(&self) -> Vec<(String, bool)> {
        self.sent.borrow().clone()
    }
}

impl TermPort for Fake {
    fn term_id_of(&self, _title: &str) -> Result<String, String> {
        Ok("t1".into())
    }
    fn list(&self) -> Vec<TermListed> {
        Vec::new()
    }
    fn text(&self, _id: &str) -> Result<String, String> {
        let mut g = self.screens.borrow_mut();
        let next = if g.len() > 1 { g.pop_front() } else { g.front().cloned() };
        next.filter(|screen| screen != UNREADABLE).ok_or_else(|| "讀不到畫面".into())
    }
    fn meta(&self, _id: &str, _max_age: Duration) -> Result<ViewMeta, String> {
        Err("用不到".into())
    }
    fn send(&self, _id: &str, data: &str, paste: bool) -> Result<(), String> {
        if (paste && self.refuse_paste) || (!paste && self.refuse_enter) {
            return Err("送不進終端".into());
        }
        if let (true, Some(file)) = (paste, &self.book_file) {
            *self.book_at_paste.borrow_mut() = std::fs::read_to_string(file).unwrap_or_default();
        }
        self.sent.borrow_mut().push((data.to_string(), paste));
        Ok(())
    }
    fn stop(&self, _id: &str) -> Result<(), String> {
        Ok(())
    }
}

struct Desk {
    dir: tempfile::TempDir,
}

impl Desk {
    fn new() -> Desk {
        Desk { dir: tempfile::tempdir().unwrap() }
    }

    fn run_as(&self, agent: &dyn AgentScreen, port: &Fake, id: &str, text: &str) -> Typed {
        let book = open_book(self.dir.path(), QUEUE_BOOK, 1_000);
        let long_dir = self.dir.path().join("long");
        Typist { port, agent, book: &book, long_dir: &long_dir, pause: &|| {}, now: 1_000 }.type_mail("t1", id, text)
    }

    fn run(&self, port: &Fake, id: &str, text: &str) -> Typed {
        self.run_as(&Agy, port, id, text)
    }
}

struct TypesWhileBusy;

impl AgentScreen for TypesWhileBusy {
    fn read(&self, screen: &str) -> Screen {
        Agy.read(screen)
    }
    fn types_while_busy(&self) -> bool {
        true
    }
}

fn holding(text: &str) -> String {
    boxed("", &format!("> {}", text.replace('\n', "\n  ")), MODEL)
}

fn pasted(text: &str) -> (String, bool) {
    (text.to_string(), true)
}

fn enter() -> (String, bool) {
    ("\r".to_string(), false)
}

fn skipped(why: &str) -> Typed {
    Typed::Skipped(why.into())
}

#[test]
fn _8955_閒著_貼上確認後按enter_確認送出_同一封不打第二次() {
    let desk = Desk::new();
    let port = Fake::showing(&[idle(), pasted_three(), generating()]);
    assert_eq!(desk.run(&port, "m1", THREE_LINES), Typed::Sent);
    assert_eq!(port.sent(), [pasted(THREE_LINES), enter()]);
    let again = Fake::showing(&[idle()]);
    assert_eq!(desk.run(&again, "m1", THREE_LINES), Typed::Sent);
    assert!(again.sent().is_empty());
}

#[test]
fn _8955_控制字元與換行先整理過_結尾換行不貼() {
    let port = Fake::showing(&[idle(), holding("甲\n乙"), idle()]);
    assert_eq!(Desk::new().run(&port, "m1", "甲\u{1b}\r\n乙\r\n"), Typed::Sent);
    assert_eq!(port.sent()[0], pasted("甲\n乙"));
}

#[test]
fn _8955_不可打的畫面_一個字都不送() {
    let cases = [
        (PERMISSION.to_string(), "畫面上有權限框"),
        (generating(), "它正在忙"),
        (holding("別人打到一半"), "輸入框裡已經有字"),
        (ended(), "認不出畫面"),
        ("  ↑/↓ Navigate\n".to_string(), "畫面上有選單"),
    ];
    for (screen, why) in cases {
        let port = Fake::showing(&[screen]);
        assert_eq!(Desk::new().run(&port, "m1", "嗨"), skipped(why));
        assert!(port.sent().is_empty(), "{why}");
    }
    let blind = Fake::default();
    assert_eq!(Desk::new().run(&blind, "m1", "嗨"), skipped("讀不到畫面"));
    assert!(blind.sent().is_empty());
}

#[test]
fn _8955_忙的時候打不打由各家決定() {
    let busy_holding = generating().replace("\n>\n", "\n> 嗨\n");
    let port = Fake::showing(&[generating(), busy_holding, generating()]);
    assert_eq!(Desk::new().run_as(&TypesWhileBusy, &port, "m1", "嗨"), Typed::Sent);
    assert_eq!(port.sent(), [pasted("嗨"), enter()]);
}

#[test]
fn _8955_貼上後變忙_不打忙的那一家不按enter() {
    let port = Fake::showing(&[idle(), generating().replace("\n>\n", "\n> 嗨\n")]);
    assert_eq!(Desk::new().run(&port, "m1", "嗨"), skipped(&not_confirmed()));
    assert_eq!(port.sent(), [pasted("嗨")]);
}

#[test]
fn _8955_貼上後跳出權限框_不按enter_下次還能再打() {
    let desk = Desk::new();
    let port = Fake::showing(&[idle(), PERMISSION.to_string()]);
    assert_eq!(desk.run(&port, "m1", "嗨"), skipped("畫面上有權限框"));
    assert_eq!(port.sent(), [pasted("嗨")]);
    let later = Fake::showing(&[idle(), holding("嗨"), idle()]);
    assert_eq!(desk.run(&later, "m1", "嗨"), Typed::Sent);
}

#[test]
fn _8955_貼的字不見或不是自己的_不按enter() {
    for after in [idle(), holding("別的字"), ended()] {
        let port = Fake::showing(&[idle(), after]);
        assert_eq!(Desk::new().run(&port, "m1", "嗨"), skipped(&not_confirmed()));
        assert_eq!(port.sent(), [pasted("嗨")]);
    }
}

#[test]
fn _8955_按了enter才跳框_回不確定_不重打() {
    let desk = Desk::new();
    let port = Fake::showing(&[idle(), holding("嗨"), PERMISSION.to_string()]);
    assert_eq!(desk.run(&port, "m1", "嗨"), Typed::Unsure("畫面上有權限框".into()));
    assert_eq!(port.sent(), [pasted("嗨"), enter()]);
    let again = Fake::showing(&[idle()]);
    assert_eq!(desk.run(&again, "m1", "嗨"), Typed::Unsure(earlier()));
    assert!(again.sent().is_empty());
}

#[test]
fn _8955_enter後字還在框裡或程序結束_回不確定() {
    for after in [holding("嗨"), ended()] {
        let port = Fake::showing(&[idle(), holding("嗨"), after]);
        assert_eq!(Desk::new().run(&port, "m1", "嗨"), Typed::Unsure(fixed("zh-Hant", "typing.unseen").into()));
        assert_eq!(port.sent(), [pasted("嗨"), enter()]);
    }
}

#[test]
fn _8955_送不進終端_貼上失敗算沒打_enter失敗算不確定() {
    let no_paste = Fake { refuse_paste: true, ..Fake::showing(&[idle()]) };
    assert_eq!(Desk::new().run(&no_paste, "m1", "嗨"), skipped("送不進終端"));
    assert!(no_paste.sent().is_empty());
    let no_enter = Fake { refuse_enter: true, ..Fake::showing(&[idle(), holding("嗨")]) };
    assert_eq!(Desk::new().run(&no_enter, "m1", "嗨"), Typed::Unsure("送不進終端".into()));
}

#[test]
fn _8955_打到一半就中斷留下的記號_不重打() {
    let desk = Desk::new();
    std::fs::write(desk.dir.path().join(QUEUE_BOOK), r#"{"m1":{"state":"typing","at":1000}}"#).unwrap();
    let port = Fake::showing(&[idle()]);
    assert_eq!(desk.run(&port, "m1", "嗨"), Typed::Unsure(earlier()));
    assert!(port.sent().is_empty());
}

#[test]
fn _8955_記號簿讀不懂_不打() {
    let desk = Desk::new();
    std::fs::write(desk.dir.path().join(QUEUE_BOOK), "壞掉").unwrap();
    let port = Fake::showing(&[idle()]);
    assert!(matches!(desk.run(&port, "m1", "嗨"), Typed::Skipped(why) if why.contains("打字紀錄讀不了")));
    assert!(port.sent().is_empty());
}

#[test]
fn _8955_貼上的當下記號檔已經是打到一半() {
    let desk = Desk::new();
    let port = Fake { book_file: Some(desk.dir.path().join(QUEUE_BOOK)), ..Fake::showing(&[idle(), holding("嗨"), idle()]) };
    assert_eq!(desk.run(&port, "m1", "嗨"), Typed::Sent);
    let at_paste: Value = serde_json::from_str(&port.book_at_paste.borrow()).unwrap();
    assert_eq!(at_paste["m1"]["state"], "typing");
}

fn leave_in_box(desk: &Desk, text: &str) {
    let busy_holding = generating().replace("\n>\n", &format!("\n> {text}\n"));
    let port = Fake::showing(&[idle(), busy_holding]);
    assert_eq!(desk.run(&port, "m1", text), skipped(&not_confirmed()));
    assert_eq!(port.sent(), [pasted(text)]);
}

#[test]
fn _8955_字留在輸入框_之後只按enter_不再貼一次() {
    let desk = Desk::new();
    leave_in_box(&desk, "嗨");
    let port = Fake::showing(&[holding("嗨"), generating()]);
    assert_eq!(desk.run(&port, "m1", "嗨"), Typed::Sent);
    assert_eq!(port.sent(), [enter()]);
}

#[test]
fn _8955_留在框裡的字被人送出或清掉_回不確定_不再貼() {
    for empty in [idle(), generating()] {
        let desk = Desk::new();
        leave_in_box(&desk, "嗨");
        for _ in 0..2 {
            let port = Fake::showing(std::slice::from_ref(&empty));
            assert!(matches!(desk.run(&port, "m1", "嗨"), Typed::Unsure(_)));
            assert!(port.sent().is_empty());
        }
    }
}

fn kept_as_maybe_in_box(after_paste: &[String], why: &str) {
    let desk = Desk::new();
    let port = Fake::showing(&[&[idle()], after_paste].concat());
    assert_eq!(desk.run(&port, "m1", "半截的字"), skipped(why));
    assert_eq!(port.sent(), [pasted("半截的字")]);
    let next = Fake::showing(&[idle()]);
    assert!(matches!(desk.run(&next, "m1", "半截的字"), Typed::Unsure(_)));
    assert!(next.sent().is_empty());
}

#[test]
fn _8955_貼上後讀不到畫面_保留記號_不再貼() {
    kept_as_maybe_in_box(&[UNREADABLE.to_string()], "讀不到畫面");
}

#[test]
fn _8955_看到半截的字接著跳出權限框_保留記號_不再貼() {
    kept_as_maybe_in_box(&[holding("半截"), PERMISSION.to_string()], "畫面上有權限框");
}

#[test]
fn _8955_貼上後變忙一直沒看到字_保留記號_不再貼() {
    kept_as_maybe_in_box(&[generating()], &not_confirmed());
}

#[test]
fn _8955_忙的時候框裡剛好是這封_不打忙的那一家不按enter() {
    let desk = Desk::new();
    leave_in_box(&desk, "嗨");
    let port = Fake::showing(&[generating().replace("\n>\n", "\n> 嗨\n")]);
    assert_eq!(desk.run(&port, "m1", "嗨"), skipped("輸入框裡已經有字"));
    assert!(port.sent().is_empty());
}

#[test]
fn _8955_留在框裡的字被改過_等著_不按enter() {
    let desk = Desk::new();
    leave_in_box(&desk, "嗨");
    let port = Fake::showing(&[holding("嗨 我再補一句")]);
    assert_eq!(desk.run(&port, "m1", "嗨"), skipped("輸入框裡已經有字"));
    assert!(port.sent().is_empty());
    assert!(open_book(desk.dir.path(), QUEUE_BOOK, 1_000).get("m1").is_some_and(|m| m.held));
}

#[test]
fn _8955_字比確認晚出現在框裡_下次直接按enter() {
    let desk = Desk::new();
    assert_eq!(desk.run(&Fake::showing(&[idle()]), "m1", "嗨"), skipped(&not_confirmed()));
    let port = Fake::showing(&[holding("嗨"), idle()]);
    assert_eq!(desk.run(&port, "m1", "嗨"), Typed::Sent);
    assert_eq!(port.sent(), [enter()]);
}

#[test]
fn _8955_框裡只是別人貼的一大段_沒打過的信不按enter() {
    let port = Fake::showing(&[boxed("", "> [Pasted text #1 +2 lines]", MODEL)]);
    assert_eq!(Desk::new().run(&port, "m1", THREE_LINES), skipped("輸入框裡已經有字"));
    assert!(port.sent().is_empty());
}

fn check_saved_to_file(text: &str) {
    let desk = Desk::new();
    let path = desk.dir.path().join("long").join("m_1.txt");
    let line = format!("請讀這個檔案，照裡面的內容處理：{}", path.display());
    let port = Fake::showing(&[idle(), holding(&line), idle()]);
    assert_eq!(desk.run(&port, "m/1", text), Typed::Sent);
    assert_eq!(port.sent(), [pasted(&line), enter()]);
    assert_eq!(std::fs::read_to_string(path).unwrap(), text);
}

#[test]
fn _8955_超過二十行或太長的信_存檔後只打一句() {
    check_saved_to_file(&["行"; MAX_LINES + 1].join("\n"));
    check_saved_to_file(&"字".repeat(MAX_CHARS + 1));
    let twenty = ["行"; MAX_LINES].join("\n");
    let port = Fake::showing(&[idle(), holding(&twenty), idle()]);
    assert_eq!(Desk::new().run(&port, "m1", &twenty), Typed::Sent);
    assert_eq!(port.sent()[0], pasted(&twenty));
}

#[test]
fn _8955_斜線或驚嘆號開頭的信_不直接貼() {
    check_saved_to_file("/exit");
    check_saved_to_file("  !del");
}

#[test]
fn _8956_grok_收成一句的信照送() {
    let four = "甲\n乙\n丙\n丁";
    let port = Fake::showing(&[grok("idle-suggestion"), grok("pasted-folded"), grok("busy")]);
    assert_eq!(Desk::new().run_as(&Grok, &port, "m1", four), Typed::Sent);
    assert_eq!(port.sent(), [pasted(four), enter()]);
}

#[test]
fn _8956_grok_貼上後跳出清單_不按enter() {
    let three = "甲\n乙\n丙";
    let listed = grok("pasted").replacen("  ╭", &format!("  {RULE}\n    ❯ a.txt\n  {RULE}\n  ╭"), 1);
    let port = Fake::showing(&[grok("idle"), listed]);
    assert_eq!(Desk::new().run_as(&Grok, &port, "m1", three), skipped("畫面上有選單"));
    assert_eq!(port.sent(), [pasted(three)]);
}

#[test]
fn _8956_grok_結尾會跳清單的信_存檔後只打一句() {
    let desk = Desk::new();
    let path = desk.dir.path().join("long").join("m1.txt");
    let line = format!("請讀這個檔案，照裡面的內容處理：{}", path.display());
    let port = Fake::showing(&[grok("idle"), grok("typed").replace("❯ x", &format!("❯ {line}")), grok("busy")]);
    assert_eq!(desk.run_as(&Grok, &port, "m1", "第一行\n最後看 @a"), Typed::Sent);
    assert_eq!(port.sent(), [pasted(&line), enter()]);
    assert_eq!(std::fs::read_to_string(path).unwrap(), "第一行\n最後看 @a");
}

const CLAUDE_MAIL: &str = "[ASN_HEAD]\n寄件人：小美（家用機）\n編號：m1\n[ASN_HEAD_END]\n[ASN_BODY]\n甲\n乙\n[ASN_BODY_END]";

#[test]
fn _9015_打進_claude_貼上_看到收成一句才按_enter_開始忙就算送出() {
    for before in [claude("idle"), claude("idle-manual")] {
        let port = Fake::showing(&[before, claude("pasted-folded"), claude("busy")]);
        assert_eq!(Desk::new().run_as(&Claude, &port, "m1", CLAUDE_MAIL), Typed::Sent);
        assert_eq!(port.sent(), [(CLAUDE_MAIL.to_string(), true), ("\r".to_string(), false)]);
    }
}

#[test]
fn _9015_claude_忙的時候_略過權限的視窗照打_其他的先等() {
    let busy = claude("busy");
    let port = Fake::showing(&[busy.replace("auto mode on", "bypass permissions on"), claude("busy-folded"), claude("queued")]);
    assert_eq!(Desk::new().run_as(&Claude, &port, "m1", CLAUDE_MAIL), Typed::Sent);
    let port = Fake::showing(&[busy]);
    assert_eq!(Desk::new().run_as(&Claude, &port, "m1", CLAUDE_MAIL), Typed::Skipped("它正在忙，中途可能跳出權限框".into()));
    assert!(port.sent().is_empty());
}

#[test]
fn _9015_claude_貼上後沒收成預期的樣子_或跳出權限框_不按_enter() {
    for after in ["pasted", "permission", "shell"] {
        let port = Fake::showing(&[claude("idle"), claude(after)]);
        assert!(matches!(Desk::new().run_as(&Claude, &port, "m1", CLAUDE_MAIL), Typed::Skipped(_)), "{after}");
        assert_eq!(port.sent(), [(CLAUDE_MAIL.to_string(), true)], "{after}");
    }
}

#[test]
fn _9015_claude_上次貼了沒送的字還在_壓住權限框也接著按_enter_字不見了就不重打() {
    let desk = Desk::new();
    let port = Fake::showing(&[claude("idle"), claude("pasted-one-line")]);
    assert!(matches!(desk.run_as(&Claude, &port, "m1", CLAUDE_MAIL), Typed::Skipped(_)));
    let port = Fake::showing(&[claude("permission-draft"), claude("queued")]);
    assert_eq!(desk.run_as(&Claude, &port, "m1", CLAUDE_MAIL), Typed::Sent);
    assert_eq!(port.sent(), [("\r".to_string(), false)]);
    let desk = Desk::new();
    let port = Fake::showing(&[claude("idle"), claude("pasted-one-line")]);
    assert!(matches!(desk.run_as(&Claude, &port, "m2", CLAUDE_MAIL), Typed::Skipped(_)));
    let port = Fake::showing(&[claude("busy")]);
    assert!(matches!(desk.run_as(&Claude, &port, "m2", CLAUDE_MAIL), Typed::Unsure(_)));
    assert!(port.sent().is_empty());
}
