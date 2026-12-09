//! #3113：暫時列與 codex「僅顯示」列認窗。程序表是假的；終端指令叫不起來，窗格一律當還活著。
use super::*;
use crate::launch::local;
use crate::launch::switch::{Os, Proc};
use crate::launch::wezterm::{RealFs, RealRunner, WezTermDir, Window};
use std::collections::BTreeMap;

type Svc = TermService<RealRunner, RealFs>;

/// 程序編號 →（父程序, 程序名, 命令列）
struct Fake(BTreeMap<u32, (u32, String, String)>);

impl Os for Fake {
    fn cmdline(&self, pid: u32) -> Option<String> {
        self.0.get(&pid).map(|p| p.2.clone())
    }
    fn processes(&self) -> Vec<Proc> {
        self.0.iter().map(|(pid, p)| Proc { pid: *pid, ppid: p.0, name: p.1.clone() }).collect()
    }
    fn alive(&self, pid: u32) -> bool {
        self.0.contains_key(&pid)
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        Some(if pid == 100 { 1000 } else { 10_000 })
    }
    fn close_window(&self, _pid: u32) -> bool {
        panic!("認窗不能送關閉訊息")
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        panic!("認窗不能結束程序")
    }
}

fn service() -> (tempfile::TempDir, Svc) {
    let d = tempfile::tempdir().unwrap();
    let dir = WezTermDir { gui: Some("g".into()), cli: "c".into() };
    let svc = TermService::fixed(dir, d.path().join("cfg.lua"), d.path().join("t.json"), d.path().into(), RealRunner, RealFs);
    (d, svc)
}

fn add_row(svc: &Svc, id: &str, profile: &str, kind: &str, label: &str, nonce: Option<&str>) {
    svc.inner.lock().unwrap().sessions.push(Session {
        id: id.to_string(),
        profile: profile.to_string(),
        window: Window { gui_pid: 100, sock: "s".into(), started_ms: Some(1000), mux: true },
        pane_id: 1,
        workspace: format!("asn-{id}"),
        title: format!("ASN:{id} {label}"),
        cwd: String::new(),
        send_granted: true,
        kind: kind.to_string(),
        session_id: None,
        exit_nonce: nonce.map(String::from),
        partner_id: None,
    });
}

/// 終端服務(100) → 包裝殼(200) → 中間幾層 → 最後一個
fn tree(nonce: &str, inner: &[(&str, &str)]) -> Fake {
    let argv = vec!["codex".to_string()];
    let mut t = BTreeMap::from([
        (100, (1, "wezterm-mux-server.exe".to_string(), "wezterm-mux-server.exe".to_string())),
        (200, (100, "powershell.exe".to_string(), local::win_cmdline(&local::mux_wrapped_argv_env(&argv, nonce, None, &[])))),
    ]);
    for (i, (exe, line)) in inner.iter().enumerate() {
        let pid = 300 + i as u32;
        t.insert(pid, (if i == 0 { 200 } else { pid - 1 }, exe.to_string(), line.to_string()));
    }
    Fake(t)
}

#[test]
fn _3113_暫時列照名字認窗_夥伴列與帶名字的_pi_列_終端面板的不算() {
    let (_d, svc) = service();
    add_row(&svc, "1", "pi", "", "小皮", None);
    add_row(&svc, "2", "claude", "claude", "小乙", Some("aaaa"));
    add_row(&svc, "3", "grok", "", "面板", None);
    assert_eq!(svc.launch_pane("小皮").unwrap().map(|p| p.id), Some("1".into()));
    assert_eq!(svc.launch_pane("小乙").unwrap().map(|p| p.id), Some("2".into()));
    assert_eq!(svc.launch_pane("面板").unwrap(), None);
    assert_eq!(svc.launch_pane("沒開").unwrap(), None);
    add_row(&svc, "4", "claude", "claude", "小乙", Some("bbbb"));
    assert!(svc.launch_pane("小乙").is_err(), "同名兩個不猜");
}

#[test]
fn _3113_開成的時間回給畫面起算() {
    let (_d, svc) = service();
    add_row(&svc, "1", "pi", "", "小皮", None);
    assert_eq!(svc.launch_pane("小皮").unwrap().unwrap().since_ms, None);
    svc.note_opened("1");
    assert!(svc.launch_pane("小皮").unwrap().unwrap().since_ms.is_some_and(|t| t > 0));
}

#[test]
fn _3113_codex_僅顯示列照程序認窗_分層的_codex_也認得() {
    let (_d, svc) = service();
    add_row(&svc, "1", "window", "window", "小扣", Some("aaaa"));
    let os = tree("aaaa", &[("cmd.exe", "cmd.exe /c codex.cmd"), ("codex.exe", "codex.exe"), ("codex.exe", "codex.exe app-server")]);
    for pid in [301, 302] {
        let got = svc.process_pane(&os, pid).unwrap().expect("認得到");
        assert_eq!((got.id.as_str(), got.name.as_str(), got.since_ms), ("1", "小扣", Some(10_000)));
    }
    assert_eq!(svc.process_pane(&tree("zzzz", &[("codex.exe", "codex.exe")]), 300).unwrap(), None, "暗號對不上");
}

#[test]
fn _3113_別的代理叫起的_codex_與非視窗種類的列_不認() {
    let (_d, svc) = service();
    add_row(&svc, "1", "window", "window", "小扣", Some("aaaa"));
    let nested = tree("aaaa", &[("claude.exe", "claude.exe -n x"), ("codex.exe", "codex.exe exec y")]);
    assert_eq!(svc.process_pane(&nested, 301).unwrap(), None);
    assert_eq!(svc.process_pane(&nested, 300).unwrap(), None, "不是 codex 的程序不認");
    let (_d2, other) = service();
    add_row(&other, "1", "claude", "claude", "小乙", Some("aaaa"));
    assert_eq!(other.process_pane(&tree("aaaa", &[("codex.exe", "codex.exe")]), 300).unwrap(), None);
}

#[test]
fn _3113_pi_開窗時把名字記到分頁標題() {
    let env = EnvVars::from_iter([("ASN_PI_NAME".to_string(), "小皮".to_string())]);
    let extra = pi_extra(&env);
    assert_eq!(extra.label.as_deref(), Some("小皮"));
    assert!(extra.kind.is_empty(), "種類不動");
    let open = include_str!("open.rs");
    assert!(open.contains("&super::open_wait::pi_extra(env)).inspect(|(id, _)| self.note_opened(id))"), "經 pi 開窗要記名字與時間");
    assert!(open.contains("&extra).inspect(|(id, _)| self.note_opened(id))"), "夥伴視窗要記時間");
}
