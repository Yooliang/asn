//! 子程序的啟動、收輸出、殘留登入程序的測試（原本是 `proc.rs` 裡的 `mod tests`，只是搬出來，內容沒改）
use super::*;
use std::cell::RefCell;

#[cfg(unix)]
#[test]
fn 執行檔還被別處開著寫_忙碌時等一下再試_不當成失敗() {
    // 剛寫好的檔，寫入端還沒關（例如別的執行緒剛好在啟動子程序、把寫入端帶進去了）：核心會回「執行檔忙碌」。這是暫時的，等寫入端關掉就能跑
    use std::os::unix::fs::PermissionsExt;
    let d = tempfile::tempdir().unwrap();
    let exe = d.path().join("tool");
    let mut writer = std::fs::File::create(&exe).unwrap();
    writer.write_all(b"#!/bin/sh\necho 1.2.3\n").unwrap();
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
    let closer = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        drop(writer);
    });
    let (code, out) = run_capture(&exe, &["--version"], Duration::from_secs(10)).expect("忙碌是暫時的，要等到能跑");
    closer.join().unwrap();
    assert_eq!((code, out.trim()), (0, "1.2.3"));
}

#[cfg(unix)]
#[test]
fn 登入程序的執行檔還被別處開著寫_忙碌時等一下再試_不當成失敗() {
    use std::os::unix::fs::PermissionsExt;
    let d = tempfile::tempdir().unwrap();
    let exe = d.path().join("tool");
    let mut writer = std::fs::File::create(&exe).unwrap();
    writer.write_all(b"#!/bin/sh\nexit 0\n").unwrap();
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
    let closer = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        drop(writer);
    });
    let sp = RealSpawner { pid_file: None, env: vec![] };
    let started = Instant::now();
    let r = sp.spawn(&exe, &[]);
    closer.join().unwrap();
    let mut proc = r.ok().expect("忙碌是暫時的，要等到能跑");
    assert!(started.elapsed() >= Duration::from_millis(250));
    proc.kill_tree();
}

#[cfg(unix)]
#[test]
fn 執行檔一直被開著寫_重試有上限_最後照實回錯() {
    use std::os::unix::fs::PermissionsExt;
    let d = tempfile::tempdir().unwrap();
    let exe = d.path().join("tool");
    let mut writer = std::fs::File::create(&exe).unwrap();
    writer.write_all(b"#!/bin/sh\n").unwrap();
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
    let started = Instant::now();
    let err = run_capture(&exe, &[], Duration::from_secs(10)).unwrap_err();
    drop(writer);
    assert!(err.starts_with("無法執行指令"), "{err}");
    assert!(started.elapsed() < Duration::from_secs(5), "重試不能無限等：{:?}", started.elapsed());
}

#[cfg(unix)]
#[test]
fn 檔案根本不存在_不重試_馬上回錯() {
    let started = Instant::now();
    let err = run_capture(Path::new("/nonexistent/asn-3194-tool"), &[], Duration::from_secs(10)).unwrap_err();
    assert!(err.starts_with("無法執行指令"), "{err}");
    assert!(started.elapsed() < Duration::from_millis(500), "不是忙碌就不該等：{:?}", started.elapsed());
}

#[test]
fn 控制序列去掉_只留文字() {
    assert_eq!(strip_ansi("\u{1b}[32mhttps://claude.ai/x\u{1b}[0m\r"), "https://claude.ai/x");
    assert_eq!(strip_ansi("a\u{1b}]8;;https://x\u{7}b"), "ab");
    assert_eq!(strip_ansi("平常文字"), "平常文字");
    assert_eq!(strip_ansi("\u{1b}(B\u{1b}[0m收到\u{1b}(B\u{1b}[0m"), "收到");
}

#[test]
fn 殘留子程序_編號和建立時間都相符才結束() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("login.pid");
    write_pid_file(&f, 4242, Some(1000));
    let killed = RefCell::new(vec![]);
    assert!(reap_stale_at(&f, &|_| Some(1000), &|p| killed.borrow_mut().push(p)));
    assert_eq!(*killed.borrow(), vec![4242]);
    assert!(!f.exists(), "檔案一定刪掉");
}

#[test]
fn 殘留子程序_編號被別的程序用掉就不動() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("login.pid");
    write_pid_file(&f, 4242, Some(1000));
    let killed = RefCell::new(vec![]);
    assert!(!reap_stale_at(&f, &|_| Some(2000), &|p| killed.borrow_mut().push(p)), "建立時間不同");
    assert!(killed.borrow().is_empty());
    assert!(!f.exists());
    // 量不到建立時間（程序已不在）也不動
    write_pid_file(&f, 4242, Some(1000));
    assert!(!reap_stale_at(&f, &|_| None, &|p| killed.borrow_mut().push(p)));
    // 記錄時就量不到建立時間：不下結論，不動
    write_pid_file(&f, 4242, None);
    assert!(!reap_stale_at(&f, &|_| Some(1000), &|p| killed.borrow_mut().push(p)));
    assert!(killed.borrow().is_empty());
    // 壞檔
    std::fs::write(&f, "not json").unwrap();
    assert!(!reap_stale_at(&f, &|_| Some(1000), &|p| killed.borrow_mut().push(p)));
    assert!(killed.borrow().is_empty());
}

/// 真的子程序：印兩行、讀一行標準輸入、再印出來。這條只在 Windows 的 cmd 上跑
#[cfg(windows)]
#[test]
fn 真的子程序能讀輸出_寫輸入_等結束() {
    let sp = RealSpawner { pid_file: None, env: vec![] };
    // set /p 讀一行標準輸入
    let mut p = sp.spawn(Path::new("cmd.exe"), &["/V:ON", "/Q", "/C", "echo first& echo second& set /p X=& echo got:!X!"]).unwrap();
    let mut seen = vec![];
    for _ in 0..40 {
        match p.read_line(Duration::from_millis(250)) {
            ReadLine::Line(l) => {
                let l = strip_ansi(&l);
                if l.trim() == "second" {
                    seen.push(l);
                    break;
                }
                seen.push(l);
            }
            ReadLine::Timeout => {}
            ReadLine::Eof => break,
        }
    }
    assert!(seen.iter().any(|l| l.trim() == "first"), "{seen:?}");
    p.write_stdin(b"hello\r\n").unwrap();
    let mut got = false;
    for _ in 0..40 {
        match p.read_line(Duration::from_millis(250)) {
            ReadLine::Line(l) if l.contains("got:hello") => {
                got = true;
                break;
            }
            ReadLine::Eof => break,
            _ => {}
        }
    }
    assert!(got, "輸入沒有送到");
    assert_eq!(p.wait(Duration::from_secs(5)), Some(0));
}

/// run_capture 逾時要收掉整棵（#1548 用它問各家 CLI 的版本，npm 的 .cmd 殼底下還有一層 node）：
/// 外層批次檔開內層，內層一直寫檔；逾時回錯之後檔案不再變大，才算整棵都收掉。
/// 暫存資料夾開在專案資料夾底下：批次檔裡的路徑是用系統字碼頁讀的，使用者名稱有中文的暫存路徑會讓內層根本跑不起來（測不到要測的東西）
#[cfg(windows)]
#[test]
fn run_capture逾時能殺掉整棵() {
    let d = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
    assert!(d.path().to_string_lossy().is_ascii(), "這個測試要純英文路徑：{}", d.path().display());
    let beat = d.path().join("beat.txt");
    let inner = d.path().join("inner.cmd");
    let outer = d.path().join("outer.cmd");
    let script = |lines: &[String]| lines.join("\r\n") + "\r\n";
    std::fs::write(&inner, script(&["@echo off".into(), ":loop".into(), format!("echo x>>\"{}\"", beat.display()), "ping -n 2 127.0.0.1 >NUL".into(), "goto loop".into()])).unwrap();
    std::fs::write(&outer, script(&["@echo off".into(), format!("cmd /c \"{}\"", inner.display())])).unwrap();
    let r = run_capture(&outer, &[], Duration::from_secs(3));
    assert_eq!(r.err().as_deref(), Some("指令跑太久，已結束它"));
    assert!(beat.exists(), "內層真的有跑起來");
    std::thread::sleep(Duration::from_millis(500));
    let before = std::fs::metadata(&beat).unwrap().len();
    std::thread::sleep(Duration::from_millis(2500));
    assert_eq!(std::fs::metadata(&beat).unwrap().len(), before, "逾時後內層還在寫檔：整棵沒有收掉");
}

#[cfg(windows)]
#[test]
fn 真的子程序逾時能殺掉整棵() {
    let d = tempfile::tempdir().unwrap();
    let pidf = d.path().join("login.pid");
    let sp = RealSpawner { pid_file: Some(pidf.clone()), env: vec![] };
    let mut p = sp.spawn(Path::new("cmd.exe"), &["/Q", "/C", "ping -n 30 127.0.0.1 >nul"]).unwrap();
    assert!(pidf.exists(), "啟動時記下編號");
    assert_eq!(p.wait(Duration::from_millis(300)), None, "還在跑");
    p.kill_tree();
    assert!(p.wait(Duration::from_secs(5)).is_some(), "殺掉後已結束");
    assert!(!pidf.exists(), "結束後記錄檔刪掉");
}

#[cfg(unix)]
#[test]
fn _9237_要整行的收得到整行_一般的照舊截短() {
    let say = ["-c", "head -c 20000 /dev/zero | tr '\\0' x; echo"];
    let env = |line_max| EnvSpawner { env: vec![("PATH".into(), "/usr/bin:/bin".into())], line_max };
    let got = |s: &dyn Spawner| match s.spawn(Path::new("/bin/sh"), &say).ok().unwrap().read_line(Duration::from_secs(10)) {
        ReadLine::Line(l) => l.len(),
        _ => 0,
    };
    assert_eq!((got(&env(4 << 20)), got(&env(MAX_LINE_CHARS))), (20_000, MAX_LINE_CHARS));
}
