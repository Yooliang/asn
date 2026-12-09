//! 互動子程序：持續讀它的輸出、寫它的標準輸入、逾時殺整棵樹（登入流程用，#628）。
//! 和別處「等它結束」的 Runner 不同：登入子程序要先印出網址、等外面把授權碼送回來才會往下走。
//! 啟動時把「編號＋建立時間」記到檔案，ASN 被關掉又重開時，只在建立時間相符才清掉上次留下的子程序。

use crate::launch::child_pipes::{ChildPipes, PIPE_DRAIN};
use crate::nowin::NoWindow;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

/// 一行輸出最多收這麼多字元（超過就截掉，免得被灌爆）
const MAX_LINE_CHARS: usize = 4096;

#[derive(Debug, PartialEq, Eq)]
pub enum ReadLine {
    Line(String),
    Timeout,
    /// 輸出結束（子程序關掉了輸出）
    Eof,
}

pub trait LoginProc {
    /// 最多等 `timeout` 讀一行
    fn read_line(&mut self, timeout: Duration) -> ReadLine;
    /// 寫進子程序的標準輸入。呼叫端負責不把內容寫進 log
    fn write_stdin(&mut self, data: &[u8]) -> Result<(), String>;
    /// 最多等 `timeout` 讓它結束；結束了回結束碼，還沒結束回 None
    fn wait(&mut self, timeout: Duration) -> Option<i32>;
    /// 結束整棵程序樹（只動自己啟動的這一棵）
    fn kill_tree(&mut self);
    /// 只結束自己啟動的這一個程序，不動它的子孫（Grok 會自己開瀏覽器，瀏覽器可能是它的子程序，不能一起關）。
    /// 真的實作要覆寫；預設等於 `kill_tree` 只給既有的測試假物件用
    fn kill_self(&mut self) {
        self.kill_tree();
    }
}

pub trait Spawner {
    fn spawn(&self, exe: &Path, args: &[&str]) -> Result<Box<dyn LoginProc>, String>;
}

/// 去掉終端機控制序列（顏色、游標），只留文字
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c == '\u{1b}' {
            if it.peek() == Some(&'[') {
                it.next();
                for n in it.by_ref() {
                    if ('@'..='~').contains(&n) {
                        break;
                    }
                }
            } else if it.peek() == Some(&']') {
                // OSC：到 BEL 或 ESC \ 為止
                it.next();
                while let Some(n) = it.next() {
                    if n == '\u{7}' {
                        break;
                    }
                    if n == '\u{1b}' {
                        it.next();
                        break;
                    }
                }
            } else {
                it.next();
            }
        } else if c != '\r' {
            out.push(c);
        }
    }
    out
}

pub struct RealSpawner {
    /// 記錄子程序編號與建立時間的檔案（None＝不記）
    pub pid_file: Option<PathBuf>,
    /// 額外帶給子程序的環境變數（例如 Claude 登入要印完整網址，#2517）
    pub env: Vec<(&'static str, &'static str)>,
}

impl Spawner for RealSpawner {
    fn spawn(&self, exe: &Path, args: &[&str]) -> Result<Box<dyn LoginProc>, String> {
        let mut child = Command::new(exe)
            .no_window()
            .args(args)
            .envs(self.env.iter().copied())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("無法啟動登入程序：{e}"))?;
        let (tx, rx) = channel::<String>();
        for pipe in [child.stdout.take().map(Pipe::Out), child.stderr.take().map(Pipe::Err)].into_iter().flatten() {
            let tx = tx.clone();
            std::thread::spawn(move || match pipe {
                Pipe::Out(p) => pump(BufReader::new(p), tx),
                Pipe::Err(p) => pump(BufReader::new(p), tx),
            });
        }
        drop(tx);
        let stdin = child.stdin.take();
        let pid = child.id();
        if let Some(f) = &self.pid_file {
            write_pid_file(f, pid, crate::heartbeat::process_started_ms(pid));
        }
        Ok(Box::new(RealProc { child, stdin, rx, pid, pid_file: self.pid_file.clone(), done: false }))
    }
}

enum Pipe {
    Out(std::process::ChildStdout),
    Err(std::process::ChildStderr),
}

fn pump<R: std::io::Read>(mut r: BufReader<R>, tx: std::sync::mpsc::Sender<String>) {
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match r.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => return,
            Ok(_) => {
                let s = String::from_utf8_lossy(&buf);
                let t: String = s.trim_end_matches(['\n', '\r']).chars().take(MAX_LINE_CHARS).collect();
                if tx.send(t).is_err() {
                    return;
                }
            }
        }
    }
}

struct RealProc {
    child: Child,
    stdin: Option<ChildStdin>,
    rx: Receiver<String>,
    pid: u32,
    pid_file: Option<PathBuf>,
    done: bool,
}

impl RealProc {
    fn finish(&mut self) {
        if !self.done {
            self.done = true;
            if let Some(f) = &self.pid_file {
                let _ = std::fs::remove_file(f);
            }
        }
    }
}

impl LoginProc for RealProc {
    fn read_line(&mut self, timeout: Duration) -> ReadLine {
        match self.rx.recv_timeout(timeout) {
            Ok(l) => ReadLine::Line(l),
            Err(RecvTimeoutError::Timeout) => ReadLine::Timeout,
            Err(RecvTimeoutError::Disconnected) => ReadLine::Eof,
        }
    }

    fn write_stdin(&mut self, data: &[u8]) -> Result<(), String> {
        let Some(si) = self.stdin.as_mut() else {
            return Err("登入程序的輸入已關閉".to_string());
        };
        si.write_all(data).and_then(|_| si.flush()).map_err(|_| "無法把資料送給登入程序".to_string())
    }

    fn wait(&mut self, timeout: Duration) -> Option<i32> {
        let start = Instant::now();
        loop {
            match self.child.try_wait() {
                Ok(Some(st)) => {
                    self.finish();
                    return Some(st.code().unwrap_or(-1));
                }
                Ok(None) => {}
                Err(_) => return None,
            }
            if start.elapsed() >= timeout {
                return None;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn kill_tree(&mut self) {
        if matches!(self.child.try_wait(), Ok(Some(_))) {
            self.finish();
            return;
        }
        // 只結束自己啟動、記下編號的這一棵
        let _ = Command::new("taskkill").no_window().args(["/PID", &self.pid.to_string(), "/T", "/F"]).output();
        let _ = self.child.kill();
        let _ = self.child.wait();
        self.finish();
    }

    fn kill_self(&mut self) {
        if matches!(self.child.try_wait(), Ok(Some(_))) {
            self.finish();
            return;
        }
        // 只結束這一個（不加 /T）；它結束後 Drop 看到已結束，不會再收整棵樹
        let _ = self.child.kill();
        let _ = self.child.wait();
        self.finish();
    }
}

impl Drop for RealProc {
    fn drop(&mut self) {
        // 沒走完就被丟掉（出錯或被取消）也不留孤兒
        self.kill_tree();
    }
}

/// 跑子程序時，各呼叫端不同的幾個值：輪詢間隔、輸出上限（`None`＝不收輸出，標準輸出直接丟掉），與三種失敗訊息的開頭
pub(super) struct CaptureOpts {
    pub poll: Duration,
    pub max_out: Option<u64>,
    pub spawn_fail: &'static str,
    pub wait_fail: &'static str,
    pub timed_out: &'static str,
}

/// 跑一個短命令、取標準輸出（最多 8 KB）與結束碼；逾時只結束自己啟動的這一棵並回錯
pub fn run_capture(exe: &Path, args: &[&str], timeout: Duration) -> Result<(i32, String), String> {
    const OPTS: CaptureOpts =
        CaptureOpts { poll: Duration::from_millis(50), max_out: Some(8192), spawn_fail: "無法執行指令", wait_fail: "等不到指令結束", timed_out: "指令跑太久，已結束它" };
    run_capture_with(exe, args, None, timeout, &OPTS)
}

/// 啟動子程序。剛寫好的執行檔（下載下來的更新檔、剛裝好的工具）可能還有一個寫入端沒關：
/// 同一時間別的執行緒啟動子程序，會把還開著的寫入端帶進去，直到那個子程序真的開始執行才關掉；這段時間去執行那個檔，核心回「執行檔忙碌」（Linux 的 ETXTBSY）。
/// 這是暫時的，等一下就好，所以只對這個錯誤重試（每次 50 毫秒、最多 40 次，約 2 秒）；其他錯誤與重試用完都照實回。其他系統沒有這個錯誤，一次就回
fn spawn_retrying_busy(cmd: &mut Command) -> std::io::Result<Child> {
    const TRIES: u32 = 40;
    for _ in 1..TRIES {
        match cmd.spawn() {
            Err(e) if is_text_file_busy(&e) => std::thread::sleep(Duration::from_millis(50)),
            done => return done,
        }
    }
    cmd.spawn()
}

#[cfg(unix)]
fn is_text_file_busy(e: &std::io::Error) -> bool {
    e.raw_os_error() == Some(26) // ETXTBSY（Linux 與 macOS 都是 26）
}
#[cfg(not(unix))]
fn is_text_file_busy(_: &std::io::Error) -> bool {
    false
}

/// `run_capture` 的本體：啟動（`cwd` 有給就在那個資料夾跑）、輪詢、逾時只結束自己啟動的這一棵、讀標準輸出；有差別的值由 `o` 帶進來。
/// `o.max_out` 是 `None` 時不收輸出（官方安裝程式用），回的字串是空的。
/// 輸出沒讀完（指令結束後管線還被背景程序握著）時回空字串、結束碼照給；呼叫端要分得出「沒讀完」和「真的沒輸出」就用 `run_capture_opt`
pub(super) fn run_capture_with(exe: &Path, args: &[&str], cwd: Option<&Path>, timeout: Duration, o: &CaptureOpts) -> Result<(i32, String), String> {
    run_capture_opt(exe, args, cwd, timeout, o).map(|(code, out)| (code, out.unwrap_or_default()))
}

/// 同 `run_capture_with`，但輸出沒讀完時輸出是 `None`（不是空字串）：#3238，版本輸出沒讀完不能當成「真的沒輸出」
pub(super) fn run_capture_opt(exe: &Path, args: &[&str], cwd: Option<&Path>, timeout: Duration, o: &CaptureOpts) -> Result<(i32, Option<String>), String> {
    let mut cmd = Command::new(exe);
    cmd.no_window().args(args);
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.stdin(Stdio::null()).stdout(if o.max_out.is_some() { Stdio::piped() } else { Stdio::null() }).stderr(Stdio::null());
    let mut child = spawn_retrying_busy(&mut cmd).map_err(|e| format!("{}：{e}", o.spawn_fail))?;
    let pid = child.id();
    // 一開始就有人讀管線（只留 max_out 位元組，多的讀掉丟棄）：不等程序結束才讀，也不在結束後無限等讀完（#3234，做法在 launch/child_pipes.rs）
    let pipes = ChildPipes::start_capped(&mut child, o.max_out.map_or(0, |m| m as usize));
    let start = Instant::now();
    let code = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st.code().unwrap_or(-1),
            Ok(None) => {}
            Err(e) => return Err(format!("{}：{e}", o.wait_fail)),
        }
        if start.elapsed() >= timeout {
            let _ = Command::new("taskkill").no_window().args(["/PID", &pid.to_string(), "/T", "/F"]).output();
            let _ = child.kill();
            let _ = child.wait();
            return Err(o.timed_out.to_string());
        }
        std::thread::sleep(o.poll);
    };
    // 指令結束後管線還被它留下的背景程序握著：最多再等 PIPE_DRAIN。沒讀完的輸出不交出去——
    // 半截的 JSON 或版本號比沒有更糟（呼叫端把空輸出當「看不懂」，結束碼照給）
    let got = pipes.finish(PIPE_DRAIN);
    let out = got.complete.then(|| String::from_utf8_lossy(&got.out).into_owned());
    Ok((code, out))
}

fn write_pid_file(path: &Path, pid: u32, started_ms: Option<u64>) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let body = serde_json::json!({ "pid": pid, "started_ms": started_ms });
    // 登入子程序的 pid 記錄（下次啟動用來收殭屍），掉了只是少收一次：純狀態
    let _ = crate::settings::atomic::write(path, body.to_string().as_bytes(), crate::settings::atomic::STATE);
}

/// 上次留下的登入子程序：檔案裡的編號現在還活著，而且建立時間和當時記的一樣才結束（編號可能已被別的程序用掉）。
/// 回傳有沒有結束了一個程序。檔案一定會刪掉
pub fn reap_stale_at(path: &Path, started_of: &dyn Fn(u32) -> Option<u64>, kill: &dyn Fn(u32)) -> bool {
    let Ok(text) = std::fs::read_to_string(path) else { return false };
    let _ = std::fs::remove_file(path);
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else { return false };
    let (Some(pid), Some(was)) = (v.get("pid").and_then(|x| x.as_u64()), v.get("started_ms").and_then(|x| x.as_u64())) else {
        return false;
    };
    let pid = pid as u32;
    if started_of(pid) == Some(was) {
        kill(pid);
        true
    } else {
        false
    }
}

/// 真的環境版：ASN 啟動時呼叫一次
pub fn reap_stale(path: &Path) -> bool {
    reap_stale_at(path, &crate::heartbeat::process_started_ms, &|pid| {
        let _ = Command::new("taskkill").no_window().args(["/PID", &pid.to_string(), "/T", "/F"]).output();
    })
}

#[cfg(test)]
mod hold_tests;

#[cfg(test)]
mod tests {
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
}
