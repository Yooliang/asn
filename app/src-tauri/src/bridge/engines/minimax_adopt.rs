use super::grok_adopt::{entry_pid, parse_utc_ms};
use super::pi_adopt::norm;
use serde_json::Value;
use std::path::{Path, PathBuf};

pub const PROFILE: &str = "mcode";
pub const ENGINE: &str = "minimax";
pub const APP: &str = "MiniMax";

#[derive(Debug, Clone, PartialEq)]
pub struct Talk {
    pub session_id: String,
    pub cwd: String,
    pub updated_ms: u64,
}

pub struct Facts<'a> {
    pub cwd: &'a str,
    pub started_ms: u64,
    pub neighbors: usize,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Unclear {
    Neighbor,
    Silent,
    Many,
}

impl Unclear {
    pub fn told(self) -> String {
        match self {
            Unclear::Neighbor => crate::i18n::text("zh-Hant", "partner.adopt_neighbor", &[("app", APP)]),
            Unclear::Silent => crate::i18n::text("zh-Hant", "partner.adopt_silent", &[("app", APP)]),
            Unclear::Many => crate::i18n::text("zh-Hant", "partner.adopt_many", &[("app", APP)]),
        }
    }
}

pub fn proc_pid(entry_label: &str) -> Option<u32> {
    entry_pid(ENGINE, entry_label)
}

pub fn valid_session_id(s: &str) -> bool {
    s.strip_prefix("mvs_").is_some_and(|id| (8..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_hexdigit()))
}

pub fn read_talks(rows: &[Value]) -> Vec<Talk> {
    rows.iter()
        .filter_map(|r| {
            let text = |k: &str| r.get(k).and_then(Value::as_str);
            let session_id = text("sessionId").filter(|s| valid_session_id(s))?;
            Some(Talk { session_id: session_id.into(), cwd: text("cwd")?.into(), updated_ms: parse_utc_ms(text("updatedAt")?)? })
        })
        .collect()
}

pub fn same_folder(a: &str, b: &str) -> bool {
    norm(a) == norm(b)
}

pub fn resolve(f: &Facts, talks: &[Talk]) -> Result<Talk, Unclear> {
    if f.neighbors > 0 {
        return Err(Unclear::Neighbor);
    }
    let mut hits = talks.iter().filter(|t| t.updated_ms >= f.started_ms && same_folder(&t.cwd, f.cwd));
    match (hits.next(), hits.next()) {
        (Some(only), None) => Ok(only.clone()),
        (None, _) => Err(Unclear::Silent),
        _ => Err(Unclear::Many),
    }
}

pub fn data_dir(home: &Path, set: Option<String>) -> PathBuf {
    set.filter(|d| !d.trim().is_empty()).map_or_else(|| home.join(".minimax"), PathBuf::from)
}

fn book(data_dir: &Path, session_id: &str) -> Option<PathBuf> {
    use base64::Engine;
    let tail = format!("session_{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(session_id));
    let under = |dirs: Vec<PathBuf>| -> Vec<PathBuf> { dirs.iter().filter_map(|d| std::fs::read_dir(d).ok()).flat_map(|rd| rd.flatten().map(|e| e.path())).collect() };
    let days = under(under(under(vec![data_dir.join("v2").join("sessions")])));
    under(days).into_iter().find(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with(&tail))).map(|p| p.join("messages.jsonl"))
}

fn finished(tail: &str) -> Option<bool> {
    tail.lines().rev().find_map(|l| {
        let m = serde_json::from_str::<Value>(l).ok()?.get("message")?.clone();
        Some(m["role"] == "assistant" && m["stopReason"] != "toolUse")
    })
}

pub fn busy(data_dir: &Path, session_id: &str) -> bool {
    let Some(file) = book(data_dir, session_id) else {
        elog!("adopt minimax: its message book was not found, going on as if idle");
        return false;
    };
    match super::grok_busy::read_tail(&file) {
        Ok((tail, cut)) => !finished(&tail).unwrap_or(!cut),
        Err(e) => {
            elog!("adopt minimax: cannot tell whether it is busy, going on as if idle: {e}");
            false
        }
    }
}

pub fn partner_name(cwd: &str, session_id: &str) -> [String; 2] {
    let name = super::pi_adopt::folder_name(APP, cwd);
    let tail: String = session_id.trim_start_matches("mvs_").chars().take(4).collect();
    [name.clone(), format!("{name}-{tail}")]
}

pub fn manual_command(talk: &Talk) -> String {
    let argv = ["mcode", "--session", &talk.session_id].map(String::from);
    crate::launch::switch::manual_command_here(&crate::launch::local::strip_verbatim_prefix(&talk.cwd), &argv, None)
}

#[cfg(test)]
#[path = "minimax_adopt_tests.rs"]
mod tests;
