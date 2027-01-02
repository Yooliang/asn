use super::tests::{os, p, src};
use super::*;

fn codex(pid: u32, ppid: u32) -> ProcInfo {
    ProcInfo { pid, ppid, exe: "codex".into(), cmdline: vec![], start_secs: None, light: true }
}

fn open(pid: u32, talk: &str) -> OpenWindow {
    OpenWindow { pid, name: format!("小{talk}"), cwd: format!("/work/小{talk}"), session_id: format!("talk-小{talk}") }
}

fn named(got: &(Vec<ProcAgent>, HashMap<u32, OpenWindow>)) -> Vec<(u32, Option<&str>)> {
    got.0.iter().map(|p| (p.pid, got.1.get(&p.pid).map(|w| w.name.as_str()))).collect()
}

#[test]
fn _9216_夥伴的視窗寫得出是哪一位_沒取名的照舊_背景服務不列() {
    let table = [codex(10, 1), codex(11, 10), codex(12, 1), codex(20, 1), codex(30, 1)];
    let got = own_programs(&table, 1_000, &[], &[open(10, "甲"), open(20, "乙")], &[11, 12]);
    assert_eq!(named(&got), [(10, Some("小甲")), (20, Some("小乙")), (30, None)]);
    let skipped = own_programs(&table, 1_000, &[30], &[open(10, "甲")], &[11, 12]);
    assert_eq!(named(&skipped), [(10, Some("小甲")), (20, None)], "已經列成別種視窗的照舊不重複");
}

#[test]
fn _9216_視窗外面包著一層的_名字寫在列出來的那一層_視窗裡另外開的不算() {
    let shell = ProcInfo { exe: "bash".into(), ..codex(50, 11) };
    let table = [codex(10, 1), codex(11, 10), shell, codex(60, 50)];
    let got = own_programs(&table, 1_000, &[], &[open(11, "甲")], &[]);
    assert_eq!(named(&got), [(10, Some("小甲")), (60, None)]);
}

#[test]
fn _9216_一個程序對到兩位就不猜_程序不在了也不會多一列() {
    let got = own_programs(&[codex(10, 1)], 1_000, &[], &[open(10, "甲"), open(10, "乙"), open(99, "丙")], &[]);
    assert_eq!(named(&got), [(10, None)]);
    let same = own_programs(&[codex(10, 1)], 1_000, &[], &[open(10, "甲"), open(10, "甲")], &[]);
    assert_eq!(named(&same), [(10, Some("小甲"))]);
}

#[test]
fn _9216_清單上寫夥伴的名字和資料夾_不寫未接管() {
    let (procs, partner_of) = own_programs(&[codex(10, 1), codex(30, 1)], 1_000, &[], &[open(10, "甲")], &[]);
    let mut s = src(vec![]);
    (s.procs, s.partner_of) = (procs, partner_of);
    let snap = build(&os(vec![p(10, 1, "codex"), p(30, 1, "codex")], &[(10, 7), (30, 9)], &[]), &s);
    let row = |pid: u32| snap.rows.iter().find(|r| r.pid == pid).map(|r| (r.kind, r.name.as_str(), r.engine.as_str(), r.cwd.as_str(), r.session_id.as_deref(), r.detail.is_some(), r.memory_bytes)).unwrap();
    assert_eq!(row(10), ("process", "小甲", "codex", "/work/小甲", Some("talk-小甲"), false, Some(7)));
    assert_eq!(row(30), ("process", "codex #30", "codex", "", None, true, Some(9)));
}

#[cfg(desktop)]
#[test]
fn _9216_清單問的是名單用的同一份判斷() {
    let text = crate::settings::src_scan::prod_source(include_str!("../../launch/taskmgr.rs"));
    let collect = text.split("pub(crate) fn collect(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(collect.contains("engines.map(|e| e.open_windows())") && collect.contains("codex_shared::service_pids(") && collect.contains("own_programs(&table, std::process::id(), &skip, &open, &services)"));
    let lib = crate::settings::src_scan::module_source("lib.rs");
    let cmd = lib.split("async fn task_manager_list").nth(1).unwrap().split("async fn ").next().unwrap();
    assert!(cmd.contains("let engines = m.engines();") && cmd.contains("term_state, engines)"));
}
