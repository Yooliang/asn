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
    r.note("另一行不相干的警告");
    assert_eq!(r.verdict(short, false, false), Some(CannotStart::Other));
    r.note(REAL);
    assert_eq!(r.verdict(short, false, false), Some(CannotStart::Root));
}

#[test]
fn _7700_找不到程式講找不到_其他原因照實() {
    use std::io::{Error, ErrorKind};
    assert_eq!(CannotStart::of_spawn(&Error::from(ErrorKind::NotFound)), CannotStart::Missing);
    assert_eq!(CannotStart::of_spawn(&Error::from(ErrorKind::PermissionDenied)), CannotStart::Other);
}

#[cfg(unix)]
async fn first_run(script: &str) -> (Vec<super::super::WorkerLine>, tempfile::TempDir) {
    use super::super::{ProcWorker, WorkerLine, WorkerSpec};
    let d = tempfile::tempdir().unwrap();
    let sh = d.path().join("claude.sh");
    std::fs::write(&sh, script.replace("OUT", &d.path().join("args").display().to_string())).unwrap();
    let spec = WorkerSpec { bin: "sh".into(), pre_args: vec![sh.display().to_string()], mailbox_name: "T-收發室".into(), model: "haiku".into(), work_dir: d.path().join("work"), nonce: "abcdef0123456789".into(), extra_env: vec![], respond: None };
    let (w, mut rx) = ProcWorker::spawn(spec, |_| {});
    let mut seen = vec![];
    while !matches!(seen.last(), Some(WorkerLine::CannotStart(_))) {
        seen.push(tokio::time::timeout(Duration::from_secs(20), rx.recv()).await.expect("沒有等到起不來的說明").unwrap());
    }
    w.stop();
    (seen, d)
}

#[cfg(unix)]
#[tokio::test]
async fn _7700_真的開一次_root_被擋的那句認得出來() {
    let (seen, _d) = first_run(&format!("echo '{REAL}' >&2\nexit 1\n")).await;
    assert!(matches!(seen.last(), Some(super::super::WorkerLine::CannotStart(CannotStart::Root))), "{seen:?}");
}

#[cfg(unix)]
#[tokio::test]
async fn _7700_真的開一次_只有會被擋的帳號才拿掉略過權限() {
    let (seen, d) = first_run("printf '%s\\n' \"$@\" > 'OUT'\nexit 1\n").await;
    assert!(matches!(seen.last(), Some(super::super::WorkerLine::CannotStart(CannotStart::Other))), "{seen:?}");
    let args = std::fs::read_to_string(d.path().join("args")).unwrap();
    let has = |x: &str| args.lines().any(|a| a == x);
    assert_eq!((has(SKIP), has("--allowedTools")), (!here_refuses_skip(), here_refuses_skip()), "{args}");
}

#[cfg(unix)]
#[tokio::test]
async fn _7700_起動以後才裝好的_claude_下一次就找得到_指定過路徑的不換() {
    use super::super::{supervise, Shared, WorkerLine, WorkerSpec};
    use std::os::unix::fs::PermissionsExt;
    let d = tempfile::tempdir().unwrap();
    let bin = d.path().join("claude-later");
    let spec = WorkerSpec { bin: NOT_FOUND_YET.into(), pre_args: vec![], mailbox_name: "T-收發室".into(), model: "haiku".into(), work_dir: d.path().join("work"), nonce: "abcdef0123456789".into(), extra_env: vec![], respond: None };
    let (sh, looked) = (Arc::new(Shared::default()), bin.clone());
    let find: Find = Arc::new(move |_| Some(looked.clone()));
    let kept = bin_now("/opt/claude", &find);
    assert_eq!(kept, PathBuf::from("/opt/claude"));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let run = tokio::spawn(supervise(spec, sh.clone(), tx, Arc::new(|_| {}), find));
    let mut next = async || tokio::time::timeout(Duration::from_secs(20), rx.recv()).await.unwrap().unwrap();
    assert!(matches!(next().await, WorkerLine::CannotStart(CannotStart::Missing)));
    std::fs::write(&bin, "#!/bin/sh\nexec cat\n").unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(matches!(next().await, WorkerLine::Started(_)));
    sh.stop.store(true, std::sync::atomic::Ordering::SeqCst);
    sh.kill_now.notify_one();
    run.await.unwrap();
}
