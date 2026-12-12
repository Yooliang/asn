use crate::device_relay::pair;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use zeroize::Zeroizing;

pub const FILE: &str = "pair.json";
pub const TTL_MS: u64 = 10 * 60 * 1000;
pub const MAX_FAILS: u32 = 5;

static LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize)]
struct Stored {
    code: String,
    exp_ms: u64,
    fails: u32,
}

pub struct Live {
    pub code: Zeroizing<String>,
}

pub enum Peek {
    None,
    Expired,
    Live(Live),
}

#[derive(Debug, PartialEq, Eq)]
pub enum Failed {
    Counted(u32),
    Voided,
}

fn read(dir: &Path) -> Result<Option<Stored>, String> {
    match std::fs::read_to_string(dir.join(FILE)) {
        Ok(t) => serde_json::from_str(&t).map(Some).map_err(|_| "配對紀錄壞了".to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("讀不到配對紀錄：{e}")),
    }
}

fn write(dir: &Path, s: &Stored) -> Result<(), String> {
    let text = serde_json::to_string(s).map_err(|e| e.to_string())?;
    crate::private_fs::write_private(&dir.join(FILE), text.as_bytes()).map_err(|e| format!("存不下配對紀錄：{e}"))
}

fn remove(dir: &Path) {
    if let Err(e) = std::fs::remove_file(dir.join(FILE)) {
        if e.kind() != std::io::ErrorKind::NotFound {
            elog!("[ASN] 刪不掉配對紀錄：{e}");
        }
    }
}

pub fn issue(dir: &Path, now_ms: u64) -> Result<(Zeroizing<String>, u64), String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let code = pair::generate().map_err(str::to_string)?;
    let exp_ms = now_ms + TTL_MS;
    write(dir, &Stored { code: code.to_string(), exp_ms, fails: 0 })?;
    Ok((code, exp_ms))
}

pub fn peek(dir: &Path, now_ms: u64) -> Result<Peek, String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(s) = read(dir)? else { return Ok(Peek::None) };
    if now_ms >= s.exp_ms || s.fails >= MAX_FAILS {
        remove(dir);
        return Ok(Peek::Expired);
    }
    Ok(Peek::Live(Live { code: Zeroizing::new(s.code) }))
}

pub fn fail(dir: &Path, code: &str) -> Failed {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(Some(mut s)) = read(dir) else { return Failed::Counted(0) };
    if s.code != code {
        return Failed::Counted(0);
    }
    s.fails += 1;
    if s.fails >= MAX_FAILS {
        remove(dir);
        return Failed::Voided;
    }
    let n = s.fails;
    if write(dir, &s).is_err() {
        remove(dir);
        return Failed::Voided;
    }
    Failed::Counted(n)
}

pub fn consume(dir: &Path, code: &str) {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if matches!(read(dir), Ok(Some(s)) if s.code == code) {
        remove(dir);
    }
}
