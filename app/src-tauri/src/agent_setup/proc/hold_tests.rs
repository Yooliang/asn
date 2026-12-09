//! #3234：`run_capture` 問的指令已經結束，輸出管線卻被它留下的背景程序握著時，不能無限等（同 #3232）。
//! 偵測各家版本（`detect_snapshot`）、`claude auth status`、`codex login status` 都走這裡；
//! 其中任何一家卡住，整份偵測就回不來。假指令是真的 .cmd／sh 腳本，背景程序睡 8 秒、握著繼承來的輸出管線。
use super::*;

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
fn 指令結束後管線被背景程序握著_不無限等_沒讀完的輸出不交出去_結束碼照給() {
    let d = tempfile::tempdir().unwrap();
    let exe = write_script(d.path(), "held", "start /b ping -n 9 127.0.0.1\r\necho 1.2.3\r\nexit /b 0", "sleep 8 &\necho 1.2.3\nexit 0");
    let t0 = Instant::now();
    let r = run_capture(&exe, &["--version"], Duration::from_secs(30)).unwrap();
    // 背景程序睡 8 秒；只多等 1 秒。舊寫法 read_to_string 要等到背景程序結束才回
    assert!(t0.elapsed() < Duration::from_secs(6), "不能等背景程序：{:?}", t0.elapsed());
    assert_eq!(r.0, 0, "指令自己已經結束，結束碼可信");
    assert_eq!(r.1, "", "管線沒讀完：半截的 JSON 或版本號比沒有更糟，輸出不交出去（呼叫端把空當看不懂）");
}

#[test]
fn 正常結束管線都關了_輸出完整() {
    let d = tempfile::tempdir().unwrap();
    let exe = write_script(d.path(), "plain", "echo 1.2.3\r\nexit /b 0", "echo 1.2.3\nexit 0");
    let (code, out) = run_capture(&exe, &["--version"], Duration::from_secs(30)).unwrap();
    assert_eq!(code, 0);
    assert_eq!(out.trim(), "1.2.3");
}

/// 輸出超過上限（8192 位元組）：只留前面、指令不能被擋在寫入（Windows 的管線緩衝區只有 4KB，舊寫法要等結束才讀，會卡到逾時）
#[test]
fn 輸出超過上限_只留前面_指令不被擋住_結束碼照給() {
    let d = tempfile::tempdir().unwrap();
    let line = "x".repeat(50);
    let exe = write_script(
        d.path(),
        "big",
        &format!("for /L %%i in (1,1,400) do @echo {line}\r\nexit /b 0"),
        &format!("i=0\nwhile [ $i -lt 400 ]; do echo {line}; i=$((i+1)); done\nexit 0"),
    );
    let (code, out) = run_capture(&exe, &[], Duration::from_secs(30)).unwrap();
    assert_eq!(code, 0, "輸出再大，指令也要能正常結束");
    assert_eq!(out.len(), 8192, "只留前 8192 位元組");
    assert!(out.starts_with(&line));
}
