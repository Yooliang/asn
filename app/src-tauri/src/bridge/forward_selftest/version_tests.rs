//! #3234：`claude_version` 問 `claude --version`，指令結束後輸出管線被它留下的背景程序握著時，不能無限等（同 #3232）。
//! 舊寫法用 `Command::output()`：等管線到檔尾，連指令自己卡住都沒有時限。假指令是真的 .cmd／sh 腳本。
use super::version::{claude_version, claude_version_within};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

fn write_script(dir: &Path, file_stem: &str, body_win: &str, body_unix: &str) -> PathBuf {
    let p = dir.join(if cfg!(windows) { format!("{file_stem}.cmd") } else { file_stem.to_string() });
    if cfg!(windows) {
        std::fs::write(&p, format!("@echo off\r\n{body_win}\r\n")).unwrap();
    } else {
        std::fs::write(&p, format!("#!/bin/sh\n{body_unix}\n")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
    p
}

#[test]
fn 版本指令結束後管線被背景程序握著_不無限等_輸出沒讀完不信() {
    let d = tempfile::tempdir().unwrap();
    // 背景程序睡 8 秒、握著繼承來的輸出管線；指令自己印版本、結束碼 0
    let exe = write_script(d.path(), "held", "start /b ping -n 9 127.0.0.1\r\necho 2.3.4 (Claude Code)\r\nexit /b 0", "sleep 8 &\necho '2.3.4 (Claude Code)'\nexit 0");
    let t0 = Instant::now();
    let v = claude_version(exe.to_str().unwrap());
    // 舊寫法 output() 要等到背景程序結束（8 秒）才回；現在只多等 1 秒
    assert!(t0.elapsed() < Duration::from_secs(6), "不能等背景程序：{:?}", t0.elapsed());
    assert_eq!(v, None, "管線沒讀完：半截的版本號比讀不到更糟，當作讀不到（自我測試稍後再試）");
}

#[test]
fn 版本指令正常結束_讀到版本() {
    let d = tempfile::tempdir().unwrap();
    let exe = write_script(d.path(), "plain", "echo 2.3.4 (Claude Code)\r\nexit /b 0", "echo '2.3.4 (Claude Code)'\nexit 0");
    assert_eq!(claude_version(exe.to_str().unwrap()).as_deref(), Some("2.3.4"));
}

#[test]
fn 版本指令結束碼不是0_讀不到() {
    let d = tempfile::tempdir().unwrap();
    let exe = write_script(d.path(), "bad", "echo 2.3.4\r\nexit /b 1", "echo 2.3.4\nexit 1");
    assert_eq!(claude_version(exe.to_str().unwrap()), None);
}

#[test]
fn 版本指令自己卡住_到時限就放棄_不無限等() {
    let d = tempfile::tempdir().unwrap();
    let exe = write_script(d.path(), "hang", "ping -n 41 127.0.0.1 >nul", "sleep 40");
    let t0 = Instant::now();
    let v = claude_version_within(exe.to_str().unwrap(), Duration::from_millis(500));
    assert!(t0.elapsed() < Duration::from_secs(5), "到時限就要放手：{:?}", t0.elapsed());
    assert_eq!(v, None);
}
