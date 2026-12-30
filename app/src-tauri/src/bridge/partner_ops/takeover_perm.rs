use crate::launch::auto_resume::{perm_args_from_argv, with_recorded_perm};
use std::io::BufRead;
use std::path::{Path, PathBuf};

const CARRIED: [&str; 4] = ["acceptEdits", "auto", "dontAsk", "plan"];
const ALLOW_FLAG: &str = "--allow-dangerously-skip-permissions";
const BYPASS_FLAG: &str = "--dangerously-skip-permissions";
const BYPASS_MODE: &str = "bypassPermissions";
const NOT_CARRIED: [&str; 2] = ["default", "manual"];

const UNREAD_NOTE: &str = "沒讀到原本視窗的權限模式，新的視窗用預設的。請看畫面底部的狀態列，需要的話自己切回去";
const BYPASS_NOTE: &str = "原本的視窗是「略過所有確認」模式，為了安全沒有帶過來，新的視窗用預設的。需要的話請自己重開並指定";

fn kept_note(named: &str) -> String {
    if named == BYPASS_MODE {
        return crate::i18n::text("zh-Hant", "takeover.mode_kept_bypass", &[]);
    }
    crate::i18n::text("zh-Hant", "takeover.mode_kept", &[])
}

fn last_mode(transcript: &Path) -> Option<String> {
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
    pub note: Option<String>,
    pub seen: String,
}

fn keep_allow(mut out: Vec<String>, before: &[String]) -> Vec<String> {
    if before.iter().any(|a| a == ALLOW_FLAG) && !out.iter().any(|a| a == ALLOW_FLAG) {
        out.push(ALLOW_FLAG.to_string());
    }
    out
}

fn started_as(original: &[String]) -> Option<String> {
    let flags = perm_args_from_argv(original);
    let named = flags.iter().filter(|a| *a != ALLOW_FLAG).last()?;
    Some(if named == BYPASS_FLAG { BYPASS_MODE.to_string() } else { named.clone() })
}

fn same_mode(a: &str, b: &str) -> bool {
    a == b || NOT_CARRIED.contains(&a) && NOT_CARRIED.contains(&b)
}

pub(super) struct Recorded {
    pub argv: Vec<String>,
    pub original: Vec<String>,
    pub transcript: PathBuf,
}

impl Recorded {
    pub(super) fn read_after_close(&self) -> Carry {
        carry(self.argv.clone(), &self.original, &self.transcript)
    }
}

fn carry(argv: Vec<String>, original: &[String], transcript: &Path) -> Carry {
    if let Some(named) = started_as(original) {
        let other = last_mode(transcript).filter(|m| !same_mode(m, &named));
        return Carry { argv, note: other.is_some().then(|| kept_note(&named)), seen: other.map_or_else(|| "cmdline".into(), |m| format!("cmdline, recorded {}", super::clean(&m, 40))) };
    }
    let mode = last_mode(transcript);
    match mode.as_deref() {
        Some(m) if CARRIED.contains(&m) => Carry { argv: keep_allow(with_recorded_perm(argv.clone(), Some(vec!["--permission-mode".into(), m.into()])), &argv), note: None, seen: m.into() },
        Some(m) if NOT_CARRIED.contains(&m) => Carry { argv, note: None, seen: m.into() },
        Some(BYPASS_MODE) => Carry { argv, note: Some(BYPASS_NOTE.into()), seen: BYPASS_MODE.into() },
        Some(m) => Carry { argv, note: Some(UNREAD_NOTE.into()), seen: super::clean(m, 40) },
        None => Carry { argv, note: Some(UNREAD_NOTE.into()), seen: "none".into() },
    }
}
