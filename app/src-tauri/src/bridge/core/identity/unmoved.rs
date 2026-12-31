use crate::bridge::core::BridgeLog;
use crate::partner::id::PartnerId;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

pub(in crate::bridge) const FILE: &str = "id-moves.json";
const RETRY_MS: u64 = 60_000;
const KEEP_MS: u64 = 7 * 24 * 3_600_000;
const MAX: usize = 200;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::bridge) enum Kept {
    Letters,
    Usage,
}

impl Kept {
    fn label(self) -> &'static str {
        match self {
            Kept::Letters => "correspondence log",
            Kept::Usage => "usage totals",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Left {
    what: Kept,
    from: PartnerId,
    to: PartnerId,
    at: u64,
    #[serde(skip)]
    tried: u64,
}

pub(in crate::bridge) struct Unmoved {
    file: PathBuf,
    left: Mutex<Vec<Left>>,
    log: Arc<BridgeLog>,
}

impl Unmoved {
    pub(in crate::bridge) fn load(work_dir: &Path, log: Arc<BridgeLog>) -> Unmoved {
        let file = work_dir.join(FILE);
        let left = match std::fs::read_to_string(&file) {
            Ok(t) => serde_json::from_str(&t).unwrap_or_else(|e| {
                log.line(&format!("{FILE} unreadable, moves left from last time are not retried: {e}"));
                Vec::new()
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => {
                log.line(&format!("{FILE} unreadable, moves left from last time are not retried: {e}"));
                Vec::new()
            }
        };
        Unmoved { file, left: Mutex::new(left), log }
    }

    fn left(&self) -> MutexGuard<'_, Vec<Left>> {
        self.left.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn save(&self, left: &[Left]) {
        let saved = serde_json::to_string(left).map_err(|e| e.to_string()).and_then(|t| crate::settings::atomic::write(&self.file, t.as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string()));
        if let Err(e) = saved {
            self.log.line(&format!("{FILE} save failed: {e}"));
        }
    }

    pub(super) fn follow(&self, from: &PartnerId, to: &PartnerId) {
        let mut left = self.left();
        if !left.iter().any(|l| l.to == *from) {
            return;
        }
        for l in left.iter_mut().filter(|l| l.to == *from) {
            l.to = to.clone();
        }
        left.retain(|l| l.from != l.to);
        self.save(&left);
    }

    pub(super) fn due(&self, now: u64) -> Vec<(Kept, PartnerId, PartnerId)> {
        let mut left = self.left();
        let before = left.len();
        left.retain(|l| now.saturating_sub(l.at) < KEEP_MS);
        if left.len() != before {
            self.save(&left);
        }
        let due = left.iter_mut().filter(|l| now.abs_diff(l.tried) >= RETRY_MS);
        due.map(|l| {
            l.tried = now;
            (l.what, l.from.clone(), l.to.clone())
        })
        .collect()
    }

    pub(super) fn settle(&self, what: Kept, from: &PartnerId, to: &PartnerId, res: Result<bool, String>, now: u64) {
        let mut left = self.left();
        let at = left.iter().position(|l| l.what == what && l.from == *from && l.to == *to);
        match (res, at) {
            (Ok(_), None) | (Err(_), Some(_)) => return,
            (Ok(_), Some(i)) => {
                left.remove(i);
                self.log.line(&format!("{} moved from {from} to {to} on a later try", what.label()));
            }
            (Err(e), None) => {
                self.log.line(&format!("{} not moved from {from} to {to}: {e} (will retry)", what.label()));
                left.push(Left { what, from: from.clone(), to: to.clone(), at: now, tried: now });
                let over = left.len().saturating_sub(MAX);
                left.drain(..over);
            }
        }
        self.save(&left);
    }
}
