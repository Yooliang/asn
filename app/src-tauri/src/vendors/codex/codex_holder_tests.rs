use super::*;
use crate::launch::switch::{Os, Proc};

const TALK: &str = "01a2b5d4-c0c5-7192-893f-f8e5443265ff";

#[cfg(target_os = "linux")]
#[test]
fn _7814_正在用這段對話的程序才算() {
    let home = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(home.path().join("thread-writer-locks")).unwrap();
    let file = std::fs::File::create(home.path().join("thread-writer-locks").join(format!("{TALK}.lock"))).unwrap();
    let me = std::process::id();
    assert!(!runs_talk(home.path(), TALK, me), "沒有人開著");
    file.lock().unwrap();
    assert!(runs_talk(home.path(), TALK, me));
    assert!(!runs_talk(home.path(), TALK, me + 1));
    assert!(!runs_talk(home.path(), "01a2b5d4-0000-7192-893f-f8e5443265ff", me));
}

struct Line(&'static str);

impl Os for Line {
    fn cmdline(&self, pid: u32) -> Option<String> {
        (pid == 7).then(|| self.0.to_string())
    }
    fn processes(&self) -> Vec<Proc> {
        vec![]
    }
    fn alive(&self, _pid: u32) -> bool {
        true
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Ok(())
    }
    fn own_pid(&self) -> u32 {
        1
    }
    fn sleep(&self, _ms: u64) {}
}

#[test]
fn _7814_看不到誰握著的系統_照開窗時接的那段() {
    let os = Line(r#""C:\Users\u\codex.exe" -a on-request resume 01a2b5d4-c0c5-7192-893f-f8e5443265ff"#);
    assert!(opened_with(&os, TALK, 7));
    assert!(!opened_with(&os, "01a2b5d4-0000-7192-893f-f8e5443265ff", 7));
    assert!(!opened_with(&os, TALK, 8));
    assert!(!opened_with(&Line("codex app-server"), TALK, 7));
}
