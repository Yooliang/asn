//! #3232：`exec_typed` 改用共用的管線收集（`launch/child_pipes.rs`）之後，行為不能變：
//! 指令已經結束、輸出管線卻被它留下的背景程序握著（例如 cli 自己拉起 mux-server）時，最多多等 `PIPE_DRAIN`，
//! 不能等到背景程序結束。假指令的做法同 `vendors/claude/claude_mod/pipe_tests.rs`：背景程序睡 8 秒、握著繼承來的管線。
use crate::nowin::NoWindow;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[test]
fn 指令結束後管線被背景程序握著_不無限等_拿到已讀的輸出() {
    let dir = tempfile::tempdir().unwrap();
    let exe = if cfg!(windows) {
        let p = dir.path().join("held.cmd");
        std::fs::write(&p, "@echo off\r\nstart /b ping -n 9 127.0.0.1\r\necho HELD-OK\r\nexit /b 0\r\n").unwrap();
        p
    } else {
        let p = dir.path().join("held");
        std::fs::write(&p, "#!/bin/sh\nsleep 8 &\necho HELD-OK\nexit 0\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        p
    };
    let mut cmd = Command::new(&exe);
    cmd.no_window().stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let t0 = Instant::now();
    let r = super::exec_with_timeout(cmd, &exe, Duration::from_secs(30)).unwrap();
    assert!(t0.elapsed() < Duration::from_secs(6), "不能等背景程序結束：{:?}", t0.elapsed());
    assert!(r.success && r.code == Some(0), "指令自己已經結束：{r:?}");
    assert!(r.stdout.contains("HELD-OK"), "已經讀到的輸出要拿到：{:?}", r.stdout);
}
