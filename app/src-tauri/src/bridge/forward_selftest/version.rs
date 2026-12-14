//! 啟動自我測試前先問 `claude --version`（#780；#3234 改成指令自己有時限、輸出管線不無限等）。
use crate::launch::child_pipes::{ChildPipes, PIPE_DRAIN};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// `claude --version` 的版本（第一個詞）；跑不起來是 None
pub fn claude_version(claude: &str) -> Option<String> {
    claude_version_within(claude, VERSION_TIMEOUT)
}

/// `claude --version` 本來就是秒回；超過這麼久就當讀不到
const VERSION_TIMEOUT: Duration = Duration::from_secs(10);

/// 指令自己有時限，結束後管線最多再等 `PIPE_DRAIN`（#3234：舊寫法 `output()` 要等管線到檔尾，指令留下握著管線的背景程序就永遠不回）。
/// 沒讀完的輸出不信（半截的版本號比讀不到更糟）：回 None，自我測試稍後再試
pub(super) fn claude_version_within(claude: &str, timeout: Duration) -> Option<String> {
    use crate::nowin::NoWindow;
    let mut child = Command::new(claude).no_window().arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let pipes = ChildPipes::start_capped(&mut child, 4096);
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait().ok()? {
            Some(st) => break st,
            None if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            None => std::thread::sleep(Duration::from_millis(20)),
        }
    };
    let got = pipes.finish(PIPE_DRAIN);
    if !status.success() || !got.complete {
        return None;
    }
    String::from_utf8_lossy(&got.out).split_whitespace().next().map(String::from).filter(|s| s.chars().next().is_some_and(|c| c.is_ascii_digit()))
}
