//! 視窗版 Linux／macOS 的開窗：找圖形終端，沒有就直接開；開完盯一小段時間，一開就結束不回開成功（#2487）。
//! 偵測與顯示都用 Windows 那邊現成的：`watch_console_exit`、`judge_console_open`、`early_exit_failure`。
//! 無視窗版走的是另一支（見 headless_open），那邊由內建終端服務偵測
use super::script::terminal_wrapped_argv_sh;
use super::*;
use crate::launch::term;
use std::cell::RefCell;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::ExitStatusExt;
use std::process::{Child, ExitStatus};

/// 圖形終端開不起來時給使用者看的白話（原文進 log）
pub(super) const TERMINAL_FAILED: &str = "終端機視窗開不起來，這次沒有開窗。詳細原因已記在紀錄裡，請再試一次；還是不行請把紀錄交給維護的人。";

pub(super) fn start_window_unix(title: &str, command: &str, args: &[String], cwd: &Path, env: &[(String, String)]) -> Result<u32, String> {
    open_unix(pick_linux_terminal(), &std::env::temp_dir(), title, command, args, cwd, env)
}

/// 暫存檔：結束標記，或接住開窗程序輸出的原文。檔名照 [`is_exit_marker_name`]，刪不掉的由下次開窗清掉
fn temp_file(dir: &Path) -> std::path::PathBuf {
    dir.join(format!("asn-exit-{}.txt", term::new_nonce()))
}

/// 讀出開窗程序的輸出並刪檔（程序還在跑的話它照舊寫得進去，關掉就釋放）
fn take_output(file: &Path) -> String {
    // 讀不到＝沒有原文可記，不影響開窗結果
    let text = std::fs::read(file).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    // 刪不掉由下次開窗的清舊檔處理
    let _ = std::fs::remove_file(file);
    text
}

/// 結束碼的寫法和 sh 一致：被信號結束是 128+信號
fn exit_code(s: ExitStatus) -> i32 {
    s.code().unwrap_or_else(|| 128 + s.signal().unwrap_or(0))
}

/// 目前的結束狀態；還在跑、或問不到（當作還在跑）回 None
fn exited(child: &RefCell<Child>) -> Option<ExitStatus> {
    child.borrow_mut().try_wait().ok().flatten()
}

/// `terminal`＝找到的圖形終端（測試給假的）；`tmp`＝放暫存檔的資料夾
pub(super) fn open_unix(terminal: Option<Term>, tmp: &Path, title: &str, command: &str, args: &[String], cwd: &Path, env: &[(String, String)]) -> Result<u32, String> {
    for line in sweep_old_exit_markers(tmp, std::time::SystemTime::now(), EXIT_MARKER_MAX_AGE).1 {
        term::view_log(&line);
    }
    let nonce = term::new_nonce();
    let output = temp_file(tmp);
    // 建不了暫存檔就少了原文，照樣開窗（記一行）
    let sink = || {
        std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(&output).map(Stdio::from).unwrap_or_else(|e| {
            term::view_log(&format!("開「{title}」：接不住開窗程序的輸出：{e}"));
            Stdio::null()
        })
    };
    let spawned_ms = crate::heartbeat::now_ms();
    let started = || term::partner_session_started(title, spawned_ms);
    let sleep = |d| std::thread::sleep(d);

    if let Some(t) = terminal {
        let marker = tmp.join(format!("asn-exit-{nonce}.txt"));
        let argv: Vec<String> = std::iter::once(command.to_string()).chain(args.iter().cloned()).collect();
        let wrapped = terminal_wrapped_argv_sh(&argv, &nonce, &marker, term::EARLY_EXIT_WATCH.as_secs());
        let mut cmd = Command::new(&t.binary);
        cmd.no_window().env_clear().envs(super::super::config::child_env()).envs(env.iter().map(|(k, v)| (k, v)));
        // 指令與參數一律當位置參數交給 bash，不接成字串：空白、引號、$ 都不必跳脫
        cmd.args(&t.args_prefix)
            .args(&t.args_suffix)
            .args(["exec \"$@\"", "asn-login"])
            .args(&wrapped)
            .current_dir(cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(sink());
        let child = RefCell::new(cmd.spawn().map_err(|e| format!("開不起來：{e}"))?);
        let pid = child.borrow().id();
        let code = watch_console_exit(&nonce, &sleep, &|| std::fs::read_to_string(&marker).ok(), &started);
        // 沒出現就沒有檔可刪
        let _ = std::fs::remove_file(&marker);
        let said = take_output(&output);
        // 沒有結束標記，但終端程式自己失敗了（例如連不上畫面）：夥伴根本沒跑起來。
        // 有些終端交給背景服務後立刻正常結束，所以結束碼 0 不算失敗
        if let (None, Some(status)) = (code, exited(&child).filter(|s| !s.success())) {
            term::view_log(&format!("開「{title}」：終端程式 {} 沒開成（結束碼 {}），它的輸出：", t.binary, exit_code(status)));
            for l in term::screen_tail(&said, &nonce) {
                term::view_log(&format!("    {l}"));
            }
            return Err(TERMINAL_FAILED.into());
        }
        return judge_console_open(Ok(pid), code, title);
    }

    let mut cmd = Command::new(command);
    cmd.no_window().env_clear().envs(super::super::config::child_env()).envs(env.iter().map(|(k, v)| (k, v)));
    cmd.args(args).current_dir(cwd).stdin(Stdio::null()).stdout(sink()).stderr(sink());
    let child = RefCell::new(cmd.spawn().map_err(|e| format!("開不起來：{e}"))?);
    let pid = child.borrow().id();
    // 沒有視窗也沒有包裝殼：直接看程序結束了沒，寫成同一種標記交給同一支盯法
    let code = watch_console_exit(&nonce, &sleep, &|| exited(&child).map(|s| exit_marker(&nonce, exit_code(s))), &started);
    let said = take_output(&output);
    match code {
        Some(code) => Err(term::early_exit_failure(&crate::partner::id::DisplayName::new(title), code, &said, &nonce)),
        None => Ok(pid),
    }
}

pub(super) struct Term {
    pub(super) binary: String,
    pub(super) args_prefix: Vec<String>,
    pub(super) args_suffix: Vec<String>,
}

fn pick_linux_terminal() -> Option<Term> {
    pick_terminal_in(&std::env::var("PATH").unwrap_or_default())
}

fn pick_terminal_in(path: &str) -> Option<Term> {
    let tries: &[(&str, &[&str], &[&str])] = &[
        ("gnome-terminal", &[] as &[&str], &["--", "bash", "-lc"]),
        ("konsole", &[], &["-e", "bash", "-lc"]),
        ("xfce4-terminal", &[], &["-x", "bash", "-lc"]),
        ("xterm", &[], &["-e", "bash", "-lc"]),
    ];
    for dir in path.split(':').filter(|d| !d.is_empty()) {
        for (name, pre, suf) in tries {
            let p = format!("{dir}/{name}");
            if std::path::Path::new(&p).is_file() {
                return Some(Term {
                    binary: p,
                    args_prefix: pre.iter().map(|s| s.to_string()).collect(),
                    args_suffix: suf.iter().map(|s| s.to_string()).collect(),
                });
            }
        }
    }
    None
}

#[cfg(test)]
mod tests;
