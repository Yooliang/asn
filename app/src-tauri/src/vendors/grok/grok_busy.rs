use serde_json::Value;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

const TAIL: u64 = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Doing {
    Nothing,
    Working,
    Asking,
}

pub(super) fn read_tail(path: &Path) -> std::io::Result<(String, bool)> {
    let mut f = std::fs::File::open(path)?;
    let from = f.metadata()?.len().saturating_sub(TAIL);
    f.seek(SeekFrom::Start(from))?;
    let mut buf = Vec::new();
    f.take(TAIL).read_to_end(&mut buf)?;
    Ok((String::from_utf8_lossy(&buf).into_owned(), from > 0))
}

fn judge(tail: &str, cut: bool) -> Doing {
    let kinds: Vec<String> = tail.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()?.get("type")?.as_str().map(String::from)).collect();
    let in_turn = kinds.iter().rev().find_map(|k| match k.as_str() {
        "turn_ended" => Some(false),
        "turn_started" => Some(true),
        _ => None,
    });
    if !in_turn.unwrap_or(cut && !kinds.is_empty()) {
        return Doing::Nothing;
    }
    if kinds.last().is_some_and(|k| k == "permission_requested") {
        Doing::Asking
    } else {
        Doing::Working
    }
}

pub fn doing(grok_home: &Path, session_id: &str) -> Doing {
    let Some(dir) = super::grok_adopt::session_dir(grok_home, session_id) else { return Doing::Nothing };
    match read_tail(&dir.join("events.jsonl")) {
        Ok((tail, cut)) => judge(&tail, cut),
        Err(e) => {
            elog!("adopt grok: cannot tell whether it is busy, going on as if idle: {e}");
            Doing::Nothing
        }
    }
}

#[cfg(test)]
#[path = "grok_busy_tests.rs"]
mod tests;
