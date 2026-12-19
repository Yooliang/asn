use crate::launch::auto_resume::{perm_args_from_argv, with_recorded_perm};
use std::io::BufRead;
use std::path::Path;

const CARRIED: [&str; 4] = ["acceptEdits", "auto", "dontAsk", "plan"];
const ALLOW_FLAG: &str = "--allow-dangerously-skip-permissions";
const NOT_CARRIED: [&str; 2] = ["default", "manual"];

pub(super) const UNREAD_NOTE: &str = "沒讀到原本視窗的權限模式，新的視窗用預設的。請看畫面底部的狀態列，需要的話自己切回去";
pub(super) const BYPASS_NOTE: &str = "原本的視窗是「略過所有確認」模式，為了安全沒有帶過來，新的視窗用預設的。需要的話請自己重開並指定";

pub(super) fn last_mode(transcript: &Path) -> Option<String> {
    let file = std::fs::File::open(transcript).ok()?;
    let mut reader = std::io::BufReader::new(file);
    let mut last = None;
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line).ok()? == 0 {
            break;
        }
        if !line.windows(17).any(|w| w == b"\"permission-mode\"") {
            continue;
        }
        let Ok(v) = serde_json::from_slice::<serde_json::Value>(&line) else { continue };
        if v.get("type").and_then(|t| t.as_str()) == Some("permission-mode") {
            if let Some(m) = v.get("permissionMode").and_then(|m| m.as_str()) {
                last = Some(m.to_string());
            }
        }
    }
    last
}

pub(super) struct Carry {
    pub argv: Vec<String>,
    pub note: Option<&'static str>,
    pub seen: String,
}

fn keep_allow(mut out: Vec<String>, before: &[String]) -> Vec<String> {
    if before.iter().any(|a| a == ALLOW_FLAG) && !out.iter().any(|a| a == ALLOW_FLAG) {
        out.push(ALLOW_FLAG.to_string());
    }
    out
}

pub(super) fn carry(argv: Vec<String>, original: &[String], transcript: &Path) -> Carry {
    if perm_args_from_argv(original).iter().any(|a| a != ALLOW_FLAG) {
        return Carry { argv, note: None, seen: "cmdline".into() };
    }
    let mode = last_mode(transcript);
    match mode.as_deref() {
        Some(m) if CARRIED.contains(&m) => Carry { argv: keep_allow(with_recorded_perm(argv.clone(), Some(vec!["--permission-mode".into(), m.into()])), &argv), note: None, seen: m.into() },
        Some(m) if NOT_CARRIED.contains(&m) => Carry { argv, note: None, seen: m.into() },
        Some("bypassPermissions") => Carry { argv, note: Some(BYPASS_NOTE), seen: "bypassPermissions".into() },
        Some(m) => Carry { argv, note: Some(UNREAD_NOTE), seen: super::clean(m, 40) },
        None => Carry { argv, note: Some(UNREAD_NOTE), seen: "none".into() },
    }
}
