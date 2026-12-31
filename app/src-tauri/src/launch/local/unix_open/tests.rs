//! #2487：非 Windows 一開就結束不回開成功。程序、sh 包裝殼、結束標記檔都是真的跑；只有圖形終端用一支小腳本代替
use super::*;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

/// #2485 實機那句（Codex 0.153.4，結束碼 1）
const CODEX_LINE: &str = "ERROR: No saved session found with ID";

fn script(dir: &Path, file: &str, body: &str) -> String {
    let p = dir.join(file);
    std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    p.to_string_lossy().into_owned()
}

/// 假的圖形終端：和 gnome-terminal 一樣把 `--` 後面的整串照原樣執行
fn fake_terminal(dir: &Path, body: &str) -> Term {
    Term { binary: script(dir, "term", body), args_prefix: vec![], args_suffix: ["--", "bash", "-c"].iter().map(|s| s.to_string()).collect() }
}

fn open(terminal: Option<Term>, dir: &Path, command: &str, args: &[&str]) -> (Result<u32, String>, String) {
    crate::launch::term::TEST_LOG.with(|l| l.borrow_mut().clear());
    let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    let r = open_unix(terminal, dir, "測試名", command, &args, dir, &[]);
    (r, crate::launch::term::TEST_LOG.with(|l| l.borrow().join("\n")))
}

fn leftovers(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir).unwrap().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "txt")).collect()
}

fn early(code: i32) -> String {
    format!("測試名 一開就結束了（結束碼 {code}），沒有開起來。詳細原因已記在紀錄裡，請再試一次；還是不行請把紀錄交給維護的人。")
}

#[test]
fn 沒有圖形終端_一開就結束_回錯誤_原文進紀錄() {
    let d = tempfile::tempdir().unwrap();
    let exe = script(d.path(), "codex", &format!("echo '{CODEX_LINE}' >&2\nexit 1"));
    let (r, log) = open(None, d.path(), &exe, &[]);
    assert_eq!(r, Err(early(1)));
    assert!(log.contains(CODEX_LINE), "原文進 log：{log}");
    assert_eq!(leftovers(d.path()), Vec::<PathBuf>::new(), "暫存檔清掉");
}

#[cfg(target_os = "linux")]
#[test]
fn 接輸出的暫存檔_只有本人讀寫() {
    let d = tempfile::tempdir().unwrap();
    let exe = script(d.path(), "codex", "stat -L -c %a /proc/self/fd/2 > mode\nexit 1");
    let _ = open(None, d.path(), &exe, &[]);
    assert_eq!(std::fs::read_to_string(d.path().join("mode")).unwrap().trim(), "600");
}

#[test]
fn 終端機視窗裡_一開就結束_回錯誤() {
    let d = tempfile::tempdir().unwrap();
    let exe = script(d.path(), "codex", "exit 1");
    let (r, log) = open(Some(fake_terminal(d.path(), "shift\nexec \"$@\"")), d.path(), &exe, &[]);
    assert_eq!(r, Err(early(1)));
    assert!(log.contains("終端機視窗裡的程式一開就結束（結束碼 1）"), "{log}");
    assert_eq!(leftovers(d.path()), Vec::<PathBuf>::new());
}

/// gnome-terminal 這類把指令交給背景服務後自己立刻結束：終端程式結束碼 0 不能當成開好了
#[test]
fn 終端交給背景服務後立刻結束_照樣抓得到() {
    let d = tempfile::tempdir().unwrap();
    let exe = script(d.path(), "codex", "sleep 1\nexit 7");
    let (r, _) = open(Some(fake_terminal(d.path(), "shift\n\"$@\" </dev/null >/dev/null 2>&1 &\nexit 0")), d.path(), &exe, &[]);
    assert_eq!(r, Err(early(7)));
}

/// 交給背景服務的終端：自己結束碼 0、夥伴還在跑（沒有結束標記）＝開成功
#[test]
fn 終端交給背景服務後立刻結束_夥伴還開著_回開成功() {
    let d = tempfile::tempdir().unwrap();
    let exe = script(d.path(), "claude", "exec sleep 8");
    let (r, _) = open(Some(fake_terminal(d.path(), "shift\n\"$@\" </dev/null >/dev/null 2>&1 &\nexit 0")), d.path(), &exe, &[]);
    assert!(r.is_ok(), "{r:?}");
}

/// 很快就結束時殼要真的停住（不是只印一行字），按了 Enter 才帶著原結束碼關掉
#[test]
fn 終端機包裝殼_很快結束_沒按_Enter_就不關() {
    use std::io::Write;
    let d = tempfile::tempdir().unwrap();
    let marker = d.path().join("m");
    let w = terminal_wrapped_argv_sh(&["sh".into(), "-c".into(), "exit 3".into()], "abc", &marker, 5);
    let mut child = Command::new(&w[0]).no_window().args(&w[1..]).stdin(Stdio::piped()).stdout(Stdio::null()).spawn().unwrap();
    let t = std::time::Instant::now();
    while !marker.exists() && t.elapsed().as_secs() < 5 {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    std::thread::sleep(std::time::Duration::from_millis(500));
    assert!(child.try_wait().unwrap().is_none(), "還沒按 Enter 就關掉了");
    child.stdin.take().unwrap().write_all(b"\n").unwrap();
    assert_eq!(child.wait().unwrap().code(), Some(3));
}

/// 沒有畫面時 gnome-terminal 的原話與結束碼
#[test]
fn 終端程式自己開不起來_回錯誤_原文進紀錄() {
    let d = tempfile::tempdir().unwrap();
    let (r, log) = open(Some(fake_terminal(d.path(), "echo '# Failed to parse arguments: Cannot open display:' >&2\nexit 1")), d.path(), "/bin/true", &[]);
    assert_eq!(r, Err(TERMINAL_FAILED.to_string()));
    assert!(log.contains("Cannot open display"), "{log}");
    assert_eq!(leftovers(d.path()), Vec::<PathBuf>::new());
}

#[test]
fn 一直開著的照樣回開成功_參數原樣傳進去() {
    let d = tempfile::tempdir().unwrap();
    let exe = script(d.path(), "claude", "printf '%s|' \"$@\" > got\nexec sleep 8");
    let args = ["a b", "it's", "$HOME", "`id`"];
    let (r, _) = open(Some(fake_terminal(d.path(), "shift\nexec \"$@\"")), d.path(), &exe, &args);
    let pid = r.expect("還開著就是開成功");
    assert_eq!(std::fs::read_to_string(d.path().join("got")).unwrap(), "a b|it's|$HOME|`id`|");
    assert!(crate::heartbeat::pid_alive(pid), "程式沒有被偵測弄停");
}

#[test]
fn 終端機包裝殼_很快結束會停住等按_Enter_跑久了直接關() {
    let d = tempfile::tempdir().unwrap();
    let marker = d.path().join("m");
    let run = |cmd: &str, hold: u64| {
        let w = terminal_wrapped_argv_sh(&["sh".into(), "-c".into(), cmd.into()], "abc", &marker, hold);
        let o = Command::new(&w[0]).no_window().args(&w[1..]).stdin(Stdio::null()).output().unwrap();
        (String::from_utf8_lossy(&o.stdout).into_owned(), o.status.code())
    };
    let (out, code) = run("exit 3", 5);
    assert!(out.contains("按 Enter 關閉"), "{out}");
    assert_eq!(code, Some(3));
    assert_eq!(std::fs::read_to_string(&marker).unwrap(), "[asn-exit abc 3]");
    let (out, _) = run("sleep 2", 0);
    assert!(!out.contains("按 Enter"), "{out}");
}

#[test]
fn _3052_每種圖形終端用它收得下的寫法() {
    for (file, run) in [("gnome-terminal", "--"), ("konsole", "-e"), ("xfce4-terminal", "-x"), ("xterm", "-e")] {
        let d = tempfile::tempdir().unwrap();
        let p = script(d.path(), file, "exit 0");
        let t = pick_terminal_in(&format!(":/nowhere:{}", d.path().display())).expect(file);
        assert_eq!((t.binary, t.args_prefix, t.args_suffix), (p, vec![], vec![run.to_string(), "bash".into(), "-lc".into()]));
    }
    assert!(pick_terminal_in("").is_none());
}

#[cfg(target_os = "linux")]
#[test]
fn 執行檔剛寫好還有人握著寫入端_等它放開再開_不回開不起來() {
    let hold = |p: &str| {
        let f = std::fs::OpenOptions::new().append(true).open(p).unwrap();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            drop(f);
        })
    };
    let d = tempfile::tempdir().unwrap();
    let exe = script(d.path(), "codex", "exit 1");
    let held = hold(&exe);
    let (r, _) = open(None, d.path(), &exe, &[]);
    held.join().unwrap();
    assert_eq!(r, Err(early(1)), "沒有圖形終端，直接開夥伴的程式");
    let t = fake_terminal(d.path(), "shift\nexec \"$@\"");
    let held = hold(&t.binary);
    let (r, _) = open(Some(t), d.path(), &exe, &[]);
    held.join().unwrap();
    assert_eq!(r, Err(early(1)), "開終端程式");
}
