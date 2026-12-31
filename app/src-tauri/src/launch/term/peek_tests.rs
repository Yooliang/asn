use super::*;
use crate::launch::wezterm::{RunOutput, WezTermDir};
use std::cell::RefCell;
use std::collections::VecDeque;
use std::rc::Rc;

#[derive(Default)]
struct State {
    screens: RefCell<VecDeque<Result<String, String>>>,
    last: RefCell<String>,
    calls: RefCell<Vec<Vec<String>>>,
    panes: RefCell<String>,
}

#[derive(Clone, Default)]
struct Fake(Rc<State>);

impl Runner for Fake {
    fn run(&self, _p: &Path, args: &[String], _env: &EnvVars, _t: Duration) -> Result<RunOutput, String> {
        self.0.calls.borrow_mut().push(args.to_vec());
        let mut stdout = String::new();
        if args.iter().any(|a| a == "get-text") {
            match self.0.screens.borrow_mut().pop_front() {
                Some(Err(e)) => return Err(e),
                Some(Ok(text)) => *self.0.last.borrow_mut() = text,
                None => {}
            }
            stdout = self.0.last.borrow().clone();
        } else if args.iter().any(|a| a == "list") {
            stdout = self.0.panes.borrow().clone();
        }
        Ok(RunOutput { success: true, stdout, stderr: String::new(), code: None })
    }
    fn spawn(&self, _p: &Path, _a: &[String], _e: &EnvVars) -> Result<u32, String> {
        Err("測試不開程式".into())
    }
    fn kill_tree(&self, _pid: u32) {}
    fn started_ms(&self, _pid: u32) -> Option<u64> {
        Some(1000)
    }
    fn sleep(&self, _d: Duration) {}
}

struct AllFiles;
impl Fs for AllFiles {
    fn exists(&self, _p: &Path) -> bool {
        true
    }
}

type Svc = TermService<Fake, AllFiles>;

fn rig(screens: Vec<Result<String, String>>) -> (tempfile::TempDir, Svc, Fake) {
    let d = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    *fake.0.screens.borrow_mut() = screens.into();
    let dir = WezTermDir { gui: Some("g".into()), cli: "c".into() };
    let svc = TermService::fixed(dir, d.path().join("cfg.lua"), d.path().join("t.json"), d.path().into(), fake.clone(), AllFiles);
    (d, svc, fake)
}

fn put_row(svc: &Svc, id: &str, kind: &str, label: &str) {
    svc.inner.lock().unwrap().sessions.push(Session {
        id: id.to_string(),
        profile: "claude".into(),
        window: Window { gui_pid: 100, sock: "s".into(), started_ms: Some(1000), mux: false },
        pane_id: 1,
        workspace: format!("asn-{id}"),
        title: format!("ASN:{id} {label}"),
        cwd: String::new(),
        send_granted: true,
        kind: kind.to_string(),
        engine: String::new(),
        session_id: None,
        exit_nonce: Some("n0nce".into()),
        partner_id: None, opened_by: None,
    });
}

fn fixture(file: &str) -> Result<String, String> {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/term-screens/");
    Ok(std::fs::read_to_string(format!("{dir}{file}")).unwrap().replace("\r\n", "\n"))
}

fn subcommands(f: &Fake) -> Vec<String> {
    f.0.calls.borrow().iter().filter_map(|a| a.iter().position(|x| x == "cli").and_then(|i| a.get(i + 2)).cloned()).collect()
}

#[test]
fn _3786_沒有夥伴代號_用視窗名就找得到窗格並判斷畫面() {
    let (_d, svc, _f) = rig(vec![fixture("claude-trust-folder.txt"), fixture("claude-trust-folder.txt")]);
    put_row(&svc, "5", "claude", "小乙");
    assert!(svc.row_partners().is_empty(), "這一列沒有夥伴代號");
    let got = svc.peek_launch_screen("小乙");
    assert_eq!(got.code, "trust", "{got:?}");
    assert!(got.why.is_empty() && got.excerpt.is_empty(), "{got:?}");
}

#[test]
fn _3786_找不到視窗_回_no_window_並寫明原因() {
    let (_d, svc, f) = rig(vec![]);
    put_row(&svc, "5", "claude", "小乙");
    let got = svc.peek_launch_screen("小丙");
    assert_eq!(got.code, "no_window");
    assert!(got.why.contains("不是 ASN 開的視窗"), "{got:?}");
    assert!(f.0.calls.borrow().is_empty(), "沒找到就不讀任何畫面");
}

#[test]
fn _3786_視窗已經結束_回_no_window() {
    let (_d, svc, _f) = rig(vec![Ok("輸出\n[asn-exit n0nce 1]\n".into())]);
    put_row(&svc, "5", "claude", "小乙");
    let got = svc.peek_launch_screen("小乙");
    assert_eq!(got.code, "no_window", "{got:?}");
}

#[test]
fn _3786_讀的當下才發現結束標記_回_no_window_不當成畫面() {
    let (_d, svc, _f) = rig(vec![fixture("claude-trust-folder.txt"), Ok("claude-trust-folder 已經結束\n[asn-exit n0nce 1]\n".into())]);
    put_row(&svc, "5", "claude", "小乙");
    assert_eq!(svc.peek_launch_screen("小乙").code, "no_window");
}

#[test]
fn _3786_同名兩個活窗格不猜_回_unknown_不讀畫面() {
    let (_d, svc, f) = rig(vec![]);
    put_row(&svc, "5", "claude", "小乙");
    put_row(&svc, "6", "claude", "小乙");
    let got = svc.peek_launch_screen("小乙");
    assert_eq!(got.code, "unknown");
    assert!(got.why.contains("兩個同名"), "{got:?}");
    assert_eq!(subcommands(&f).iter().filter(|s| *s == "get-text").count(), 2, "只有核對兩扇窗還活著的讀取，沒有第三次");
}

#[test]
fn _3786_讀畫面失敗_回_read_failed_原文帶在原因裡() {
    let (_d, svc, _f) = rig(vec![fixture("claude-trust-folder.txt"), Err("WezTerm 逾時：三十秒沒有回應".into())]);
    put_row(&svc, "5", "claude", "小乙");
    let got = svc.peek_launch_screen("小乙");
    assert_eq!(got.code, "read_failed");
    assert!(got.why.contains("逾時") && got.excerpt.is_empty(), "{got:?}");
}

#[test]
fn _3786_不是_claude_的視窗_不判斷也不讀畫面() {
    let (_d, svc, f) = rig(vec![]);
    put_row(&svc, "5", "window", "小扣");
    let got = svc.peek_launch_screen("小扣");
    assert_eq!(got.code, "unknown");
    assert!(got.why.contains("不是 Claude"), "{got:?}");
    assert_eq!(subcommands(&f).iter().filter(|s| *s == "get-text").count(), 1, "只有核對還活著的那一次");
}

#[test]
fn _3786_空畫面回_blank() {
    let (_d, svc, _f) = rig(vec![Ok(String::new()), Ok("\n\n\n".into())]);
    put_row(&svc, "5", "claude", "小乙");
    assert_eq!(svc.peek_launch_screen("小乙").code, "blank");
}

#[test]
fn _3786_全程唯讀_終端指令只有讀畫面與查清單_一次送字都沒有() {
    for name in ["claude-trust-folder.txt", "claude-bypass-warning.synthetic.txt", "claude-login-method.txt", "claude-firstrun-theme.txt", "claude-lookalike-model-text.txt"] {
        let (_d, svc, f) = rig(vec![fixture(name), fixture(name)]);
        put_row(&svc, "5", "claude", "小乙");
        let _ = svc.peek_launch_screen("小乙");
        let subs = subcommands(&f);
        assert!(!subs.is_empty(), "{name}");
        let sent = subs.iter().filter(|s| s.starts_with("send") || s.contains("key") || s.contains("kill") || s.contains("spawn")).count();
        assert_eq!(sent, 0, "{name}：{subs:?}");
        assert!(subs.iter().all(|s| s == "get-text" || s == "list"), "{name}：{subs:?}");
    }
}

#[test]
fn _3786_原始碼守門_peek_沒有任何送字或按鍵的呼叫() {
    let src = include_str!("peek.rs").split("#[cfg(test)]").next().unwrap();
    for bad in ["send_", "send-text", "type_text", "send_keys", "confirm_send", "view_input", "answer(", "kill_pane"] {
        assert!(!src.contains(bad), "{bad}");
    }
    assert!(src.contains("partner_screen_view") && src.contains("cli_gate::routine"), "只走既有的唯讀讀畫面，並標例行");
}

#[test]
fn _7740_看著的那個視窗還在不在_讀不到清單不當成視窗沒了() {
    let alive = || rig(vec![fixture("claude-trust-folder.txt")]);
    let (_d, svc, f) = alive();
    put_row(&svc, "5", "claude", "小乙");
    assert!(svc.partner_window_gone("小丙"), "改名後舊名字找不到");
    *f.0.panes.borrow_mut() = "[]".into();
    assert!(svc.partner_window_gone("小乙"), "窗格已經不在清單上");
    let (_d, svc, _f) = rig(vec![Ok("輸出\n[asn-exit n0nce 1]\n".into())]);
    put_row(&svc, "5", "claude", "小乙");
    assert!(svc.partner_window_gone("小乙"), "裡面的程式已經結束");
    let (_d, svc, _f) = alive();
    put_row(&svc, "5", "claude", "小乙");
    assert!(!svc.partner_window_gone("小乙"), "終端服務沒回清單");
}
