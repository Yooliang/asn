use super::*;

const REAL: &str = "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons";

#[test]
fn _7700_root_才換成只准這幾個工具_有沙箱記號照舊() {
    assert!(refuses_skip(0, None));
    assert!(refuses_skip(0, Some("")));
    assert!(!refuses_skip(0, Some("1")));
    assert!(!refuses_skip(1000, None));
}

#[test]
fn _7700_只准的工具跟開放的工具一樣_其他參數不動() {
    let spec = super::super::WorkerSpec { bin: "claude".into(), pre_args: vec![], mailbox_name: "T-收發室".into(), model: "haiku".into(), work_dir: "w".into(), nonce: "n".into(), extra_env: vec![], respond: None };
    let before = super::super::build_args(&spec, std::path::Path::new("s.json"));
    let after = only_listed_tools(before.clone());
    assert!(!after.iter().any(|a| a == SKIP));
    let at = after.iter().position(|a| a == "--allowedTools").unwrap();
    assert_eq!(after[at + 1], "ListAgents,SendMessage,ToolSearch");
    let rest: Vec<_> = after.iter().enumerate().filter(|(i, _)| *i != at && *i != at + 1).map(|(_, a)| a.clone()).collect();
    assert_eq!(rest, before.into_iter().filter(|a| a != SKIP).collect::<Vec<_>>());
}

#[test]
fn _7700_一開就結束才算起不來_有輸出_活得久_自己叫停都不算() {
    let short = Duration::from_millis(200);
    let r = Refused::default();
    assert_eq!(r.verdict(short, false, false), Some(CannotStart::Other));
    assert_eq!(r.verdict(short, true, false), None);
    assert_eq!(r.verdict(short, false, true), None);
    assert_eq!(r.verdict(QUICK, false, false), None);
    r.note(REAL);
    assert_eq!(r.verdict(short, false, false), Some(CannotStart::Root));
}

#[test]
fn _7700_找不到程式講找不到_其他原因照實() {
    use std::io::{Error, ErrorKind};
    assert_eq!(CannotStart::of_spawn(&Error::from(ErrorKind::NotFound)), CannotStart::Missing);
    assert_eq!(CannotStart::of_spawn(&Error::from(ErrorKind::PermissionDenied)), CannotStart::Other);
}
