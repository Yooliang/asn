use super::*;
use crate::launch::local;
use crate::launch::switch::{Os, Proc};
use crate::launch::term::Typed;

const WRAPPER_PID: u32 = 7000;
const BOX_ROW: i64 = 2;
const RULE: &str = "────────────────────────────────────────";
const MAIL: &str = "[RELAY 來信] trust=owner from=u:000000000000 to=小乙 id=x engine=claude reply=yes\n寄件人：甲（本人，帳號簽章已驗證）\n/clear";

struct Tree {
    wrapped: bool,
}

impl Os for Tree {
    fn cmdline(&self, pid: u32) -> Option<String> {
        let argv = vec!["claude".to_string()];
        (self.wrapped && pid == WRAPPER_PID).then(|| local::win_cmdline(&local::mux_wrapped_argv_env(&argv, NONCE, None, &[])))
    }
    fn processes(&self) -> Vec<Proc> {
        [(MUX_PID, 1, "wezterm"), (WRAPPER_PID, MUX_PID, "wrapper"), (SESSION_PID, WRAPPER_PID, "claude")]
            .into_iter()
            .map(|(pid, ppid, name)| Proc { pid, ppid, name: name.to_string() })
            .collect()
    }
    fn alive(&self, _pid: u32) -> bool {
        true
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        Some(if pid == MUX_PID { 1_000 } else { 10_000 })
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Err("測試不結束程序".into())
    }
}

fn boxed(inside: &str) -> String {
    format!("● 假的回覆\n{RULE}\n❯ {inside}\n{RULE}\n  ⏵⏵ bypass permissions on\n")
}

fn empty() -> String {
    boxed("\u{1b}[0;2m灰色提示\u{1b}[0m")
}

fn pasted(placeholder: &str) -> String {
    boxed(placeholder).replace("⏵⏵ bypass permissions on", "paste again to expand")
}

fn typing_rig(screens: Vec<String>, after: String) -> Rig {
    let rig = permission_rig();
    let id = rig.svc.watched_partners()[0].0.clone();
    let pane = rig.svc.snapshot_p(&id, true).unwrap().pane_id;
    *rig.runner.inner.list_json.borrow_mut() = format!(r#"[{{"pane_id":{pane},"tab_id":1,"title":"✳ 小乙","workspace":"asn-{id}","cursor_x":2,"cursor_y":{BOX_ROW}}}]"#);
    *rig.runner.inner.screens.borrow_mut() = screens;
    *rig.runner.inner.screen.borrow_mut() = after;
    rig
}

fn type_into(rig: &Rig, os: &dyn Os, text: &str, mark: &dyn Fn() -> Result<(), String>) -> Typed {
    rig.svc.type_owner_mail(os, &code_of("小乙"), SESSION_PID, text, mark)
}

fn typed(rig: &Rig, text: &str) -> Typed {
    type_into(rig, &Tree { wrapped: true }, text, &|| Ok(()))
}

#[test]
fn 空框_貼上一次_核對後按_enter_記錄寫在貼上之前() {
    let rig = typing_rig(vec![empty(), empty(), empty(), pasted("[Pasted text #1 +2 lines]")], empty());
    let marked_before_send = std::cell::Cell::new(false);
    let got = type_into(&rig, &Tree { wrapped: true }, &format!("{MAIL}\u{7}\r\n"), &|| {
        marked_before_send.set(sent(&rig).is_empty());
        Ok(())
    });
    assert!(marked_before_send.get());
    assert_eq!(got, Typed::Sent);
    assert_eq!(sent(&rig), vec![MAIL.to_string(), "\r".to_string()]);
    let paste = rig.runner.args().into_iter().find(|a| a.iter().any(|x| x == "send-text")).unwrap();
    assert!(!paste.iter().any(|x| x == "--no-paste"), "要用 bracketed paste：{paste:?}");
}

#[test]
fn 框有字_權限框_讀到別的畫面_都不打也不記() {
    let permission = include_str!("../../tests/fixtures/term-screens/claude-permission-bash.txt").to_string();
    for screen in [boxed("打到一半"), permission.clone(), String::new(), format!("✻ Thinking…\n{permission}")] {
        let rig = typing_rig(vec![], screen.clone());
        let got = type_into(&rig, &Tree { wrapped: true }, MAIL, &|| panic!("不打就不記"));
        assert!(matches!(got, Typed::Skipped(_)), "{screen}：{got:?}");
        assert!(sent(&rig).is_empty(), "{screen}");
    }
}

#[test]
fn 認不出窗格裡是那個_claude_記不下來_信太長_都不打() {
    let rig = typing_rig(vec![], empty());
    assert!(matches!(type_into(&rig, &Tree { wrapped: false }, MAIL, &|| Ok(())), Typed::Skipped(_)));
    assert!(matches!(type_into(&rig, &Tree { wrapped: true }, MAIL, &|| Err("寫不進去".into())), Typed::Skipped(_)));
    assert!(matches!(typed(&rig, &"長".repeat(8 * 1024)), Typed::Skipped(_)));
    assert!(sent(&rig).is_empty());
}

#[test]
fn 貼上後內容對不上_不按_enter() {
    for after in [boxed("使用者剛好打的字"), include_str!("../../tests/fixtures/term-screens/claude-permission-bash.txt").to_string()] {
        let rig = typing_rig(vec![empty(), empty(), empty()], after);
        assert!(matches!(typed(&rig, MAIL), Typed::Unsure(_)));
        assert_eq!(sent(&rig), vec![MAIL.to_string()]);
    }
}

#[test]
fn 按了_enter_字還在框裡_不算送出() {
    let rig = typing_rig(vec![empty(), empty(), empty()], pasted("[Pasted text #1 +2 lines]"));
    assert!(matches!(typed(&rig, MAIL), Typed::Unsure(_)));
    assert_eq!(sent(&rig), vec![MAIL.to_string(), "\r".to_string()]);
}

const SPINNER_ROW: &str = "· Pondering… (12s · thinking)";

fn running(inside: &str) -> String {
    boxed(inside).replace("● 假的回覆", SPINNER_ROW).replace("bypass permissions on", "bypass permissions on (shift+tab to cycle) · esc to interrupt · ← 1 agent")
}

fn running_other(inside: &str) -> String {
    running(inside).replace("bypass permissions on", "auto mode on")
}

fn running_pasted() -> String {
    pasted("[Pasted text #1 +2 lines]").replace("● 假的回覆", SPINNER_ROW)
}

#[test]
fn 執行中框是空的_照打_按_enter_後變成排隊提示字_算送出() {
    let queued = running("\u{1b}[0;2mPress up to edit queued messages\u{1b}[0m");
    let rig = typing_rig(vec![running(""), running(""), running(""), running_pasted()], queued);
    assert_eq!(typed(&rig, MAIL), Typed::Sent);
    assert_eq!(sent(&rig), vec![MAIL.to_string(), "\r".to_string()]);
    let calls = rig.runner.args();
    let enter = calls.iter().rposition(|a| a.iter().any(|x| x == "send-text")).unwrap();
    assert!(calls[enter - 1].iter().any(|x| x == "get-text"), "{:?}", calls[enter - 1]);
}

#[test]
fn 忙碌而且不是略過權限的視窗_不打也不記() {
    let rig = typing_rig(vec![], running_other(""));
    let got = type_into(&rig, &Tree { wrapped: true }, MAIL, &|| panic!("不打就不記"));
    assert!(matches!(got, Typed::Skipped(_)), "{got:?}");
    assert!(sent(&rig).is_empty());
}

#[test]
fn 閒置時打的字_貼上後視窗忙起來而且沒有略過權限_不按_enter() {
    let idle = empty().replace("bypass permissions on", "auto mode on");
    let rig = typing_rig(vec![idle.clone(), idle.clone(), idle], running_pasted());
    assert!(matches!(typed(&rig, MAIL), Typed::Unsure(_)));
    assert_eq!(sent(&rig), vec![MAIL.to_string()]);
}

#[test]
fn 按了_enter_後認不出輸入框_回報不確定() {
    let permission = include_str!("../../tests/fixtures/term-screens/claude-permission-bash.txt").to_string();
    let rig = typing_rig(vec![running(""), running(""), running(""), running_pasted()], permission);
    assert!(matches!(typed(&rig, MAIL), Typed::Unsure(_)));
    assert_eq!(sent(&rig), vec![MAIL.to_string(), "\r".to_string()]);
}

#[test]
fn 記完之後貼上之前畫面變了_不貼() {
    let permission = include_str!("../../tests/fixtures/term-screens/claude-permission-bash.txt").to_string();
    let rig = typing_rig(vec![empty(), empty()], permission);
    let marked = std::cell::Cell::new(false);
    let got = type_into(&rig, &Tree { wrapped: true }, MAIL, &|| {
        marked.set(true);
        Ok(())
    });
    assert!(marked.get());
    assert!(matches!(got, Typed::Skipped(_)), "{got:?}");
    assert!(sent(&rig).is_empty());
}
