use crate::bridge::known::same_boot;
use serde::{Deserialize, Serialize};
use std::path::Path;

pub const PENDING_FILE: &str = "boot-resume-pending.json";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Pending {
    pub boot_ms: u64,
    pub started_at: u64,
    pub sessions: Vec<String>,
}

pub fn load(work_dir: &Path, now: u64, boot: Option<u64>, limit_ms: u64, log: &dyn Fn(&str)) -> Option<Pending> {
    let file = work_dir.join(PENDING_FILE);
    let text = match std::fs::read_to_string(&file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            log(&format!("auto-resume 讀不到待接回紀錄，當成沒有：{e}"));
            return None;
        }
    };
    let Ok(p) = serde_json::from_str::<Pending>(&text) else {
        log("auto-resume 待接回紀錄壞了，當成沒有並刪掉");
        remove(&file, log);
        return None;
    };
    if now.saturating_sub(p.started_at) >= limit_ms {
        log("auto-resume 待接回紀錄超過 12 小時，刪掉");
        remove(&file, log);
        return None;
    }
    if !boot.is_some_and(|b| same_boot(p.boot_ms, b)) {
        log("auto-resume 待接回紀錄是上一次開機的，刪掉");
        remove(&file, log);
        return None;
    }
    Some(p)
}

pub fn save(work_dir: &Path, p: &Pending, log: &dyn Fn(&str)) {
    let Ok(text) = serde_json::to_string(p) else { return };
    if let Err(e) = crate::settings::atomic::write(&work_dir.join(PENDING_FILE), text.as_bytes(), crate::settings::atomic::STATE) {
        log(&format!("auto-resume 待接回紀錄寫不下去（不影響這一輪接回）：{e}"));
    }
}

fn remove(file: &Path, log: &dyn Fn(&str)) {
    if let Err(e) = std::fs::remove_file(file) {
        if e.kind() != std::io::ErrorKind::NotFound {
            log(&format!("auto-resume 待接回紀錄刪不掉：{e}"));
        }
    }
}

pub fn clear(work_dir: &Path, log: &dyn Fn(&str)) {
    remove(&work_dir.join(PENDING_FILE), log);
}

pub fn done(work_dir: &Path, session: &str, log: &dyn Fn(&str)) {
    let file = work_dir.join(PENDING_FILE);
    let Ok(text) = std::fs::read_to_string(&file) else { return };
    let Ok(mut p) = serde_json::from_str::<Pending>(&text) else { return };
    p.sessions.retain(|s| s != session);
    if p.sessions.is_empty() {
        clear(work_dir, log);
    } else {
        save(work_dir, &p, log);
    }
}
