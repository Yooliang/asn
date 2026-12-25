use super::pi::{inbox_dir, windows_dir, write_inbox_file};
use super::LetterSeen;
use crate::bridge::roster::valid_sid;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const LETTERS_EXT: u64 = 4;

fn read(path: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn ext_of(home: &Path, sid: &str) -> u64 {
    read(&windows_dir(home).join(format!("{sid}.json"))).and_then(|v| v["ext"].as_u64()).unwrap_or(0)
}

pub fn reports_letters(home: &Path, sid: &str) -> bool {
    valid_sid(sid) && ext_of(home, sid) >= LETTERS_EXT
}

fn files(home: &Path, sid: &str, id: &str) -> Option<(PathBuf, PathBuf)> {
    let dir = inbox_dir(home).join(sid);
    (valid_sid(sid) && valid_sid(id)).then(|| (dir.join(format!("{id}.json")), dir.join("done").join(format!("{id}.json"))))
}

pub fn letter_seen(home: &Path, sid: &str, id: &str, open: bool, alive: impl Fn(u32) -> bool) -> Option<LetterSeen> {
    let (spool, done) = files(home, sid, id)?;
    if done.exists() {
        let receipt = read(&done)?;
        let here = match receipt["pid"].as_u64().and_then(|p| u32::try_from(p).ok()) {
            Some(pid) => alive(pid),
            None => open,
        };
        return Some(match receipt["step"].as_str() {
            Some("over") => LetterSeen::Over,
            Some("back") => LetterSeen::Cut,
            Some("in") if here => LetterSeen::Entered { ran: receipt["ran"] == true },
            Some(_) => LetterSeen::Cut,
            None if receipt["ledger"] != true || ext_of(home, sid) < LETTERS_EXT => LetterSeen::Over,
            None if here => LetterSeen::Entered { ran: true },
            None => LetterSeen::Cut,
        });
    }
    if spool.exists() && (open || std::fs::remove_file(&spool).is_err()) {
        return Some(LetterSeen::Queued);
    }
    Some(LetterSeen::Cut)
}

pub fn spool_letter(home: &Path, sid: &str, id: &str, to: &str, text: &str, now_ms: u64) -> Result<(), String> {
    let (_, done) = files(home, sid, id).ok_or("這封信的資料不完整，沒有送出")?;
    if let Err(e) = std::fs::remove_file(&done) {
        if done.exists() {
            return Err(format!("清不掉上次的收信紀錄：{e}"));
        }
    }
    write_inbox_file(home, sid, id, text.len(), json!({ "v": 1, "id": id, "to": to, "text": text, "at": now_ms, "ledger": true }))
}
