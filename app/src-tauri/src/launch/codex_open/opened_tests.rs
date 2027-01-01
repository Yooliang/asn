use super::*;
use crate::launch::codex_open::{append_resume, trust::add_trust};
use crate::launch::profiles::codex_command;

const THREAD: &str = "00000000-0000-7000-8000-00000000000a";

fn argv_of(exe: &str, windows: bool, cwd: &str) -> Vec<String> {
    let (command, args) = codex_command(exe, windows, "C:\\Windows\\System32\\cmd.exe");
    let mut args = append_resume(&args, &command, THREAD);
    let home = tempfile::tempdir().unwrap();
    add_trust(&mut args, &command, cwd, windows, home.path(), &|_| {});
    std::iter::once(command).chain(args).collect()
}

fn sv(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

#[test]
fn _6434_開新夥伴組出來的兩種命令列都認得是_codex_也拿得到對話代號() {
    let want = Some(CodexWindow { thread: Some(THREAD.into()) });
    assert_eq!(codex_window(&argv_of(r"C:\npm\codex.cmd", true, r"C:\work")), want);
    assert_eq!(codex_window(&argv_of("/usr/bin/codex", false, "/work")), want);
    assert_eq!(codex_window(&argv_of("/home/a b/bin/codex", false, "/work")), want, "執行檔路徑有空白");
    assert_eq!(codex_window(&argv_of("/usr/bin/codex", false, "/work/my resume folder")), want, "工作資料夾名字裡有 resume");
}

#[test]
fn _6434_使用者自己寫的啟動方式_是_codex_就認得_接續寫法不同就沒有代號() {
    assert_eq!(codex_window(&sv(&["codex", "resume", THREAD])), Some(CodexWindow { thread: Some(THREAD.into()) }));
    assert_eq!(codex_window(&sv(&["node", "/n/node_modules/@openai/codex/bin/codex.js", "resume", THREAD])), Some(CodexWindow { thread: Some(THREAD.into()) }));
    for args in [&["codex"][..], &["codex", "resume", "--last"][..], &["codex", "resume"][..]] {
        assert_eq!(codex_window(&sv(args)), Some(CodexWindow { thread: None }), "{args:?}");
    }
}

#[test]
fn _6434_不是_codex_的視窗不認() {
    for args in [
        &["claude", "--resume", THREAD][..],
        &["grok", "resume", THREAD][..],
        &["cmd.exe", "/c", r"C:\npm\claude.cmd", "resume", THREAD][..],
        &["/bin/sh", "-lc", "claude --resume codex"][..],
        &["cmd.exe", "/c"][..],
        &["powershell.exe", "-NoExit"][..],
        &[][..],
    ] {
        assert_eq!(codex_window(&sv(args)), None, "{args:?}");
    }
}
