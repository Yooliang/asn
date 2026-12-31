use crate::bridge::core::BridgeLog;
use crate::partner::id::PartnerId;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

const FILE: &str = "id-moves.json";
const RETRY_MS: u64 = 60_000;
const KEEP_MS: u64 = 7 * 24 * 3_600_000;
const MAX: usize = 200;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::bridge) enum IdFile {
    Letters,
    Usage,
}

impl IdFile {
    fn label(self) -> &'static str {
        match self {
            IdFile::Letters => "correspondence log",
            IdFile::Usage => "usage totals",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Left {
    file: IdFile,
    from: PartnerId,
    to: PartnerId,
    at: u64,
    #[serde(default)]
    failed: bool,
    #[serde(skip)]
    tried: u64,
}

pub(in crate::bridge) struct Unmoved {
    path: PathBuf,
    left: Mutex<Vec<Left>>,
    log: Arc<BridgeLog>,
}

impl Unmoved {
    pub(in crate::bridge) fn load(work_dir: &Path, log: Arc<BridgeLog>) -> Unmoved {
        let path = work_dir.join(FILE);
        let left = match std::fs::read_to_string(&path) {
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
        Unmoved { path, left: Mutex::new(left), log }
    }

    fn lock(&self) -> MutexGuard<'_, Vec<Left>> {
        self.left.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn save(&self, left: &[Left]) {
        let saved = serde_json::to_string(left).map_err(|e| e.to_string()).and_then(|t| crate::settings::atomic::write(&self.path, t.as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string()));
        if let Err(e) = saved {
            self.log.line(&format!("{FILE} save failed: {e}"));
        }
    }

    fn give_up(&self, old: Vec<Left>) {
        for l in old {
            self.log.line(&format!("{} still not moved from {} to {}, giving up", l.file.label(), l.from, l.to));
        }
    }

    pub(super) fn follow(&self, from: &PartnerId, to: &PartnerId) {
        let mut left = self.lock();
        if !left.iter().any(|l| l.to == *from) {
            return;
        }
        for l in left.iter_mut().filter(|l| l.to == *from) {
            l.to = to.clone();
        }
        left.retain(|l| l.from != l.to);
        self.save(&left);
    }

    pub(super) fn begin(&self, files: &[IdFile], from: &PartnerId, to: &PartnerId, now: u64) {
        let mut left = self.lock();
        left.retain(|l| l.from != *from || !files.contains(&l.file));
        left.extend(files.iter().map(|f| Left { file: *f, from: from.clone(), to: to.clone(), at: now, failed: false, tried: now }));
        let over = left.len().saturating_sub(MAX);
        self.give_up(left.drain(..over).collect());
        self.save(&left);
    }

    pub(super) fn due(&self, now: u64) -> Vec<(IdFile, PartnerId, PartnerId)> {
        let mut left = self.lock();
        if left.iter().any(|l| now.saturating_sub(l.at) >= KEEP_MS) {
            let (old, rest) = left.drain(..).partition(|l| now.saturating_sub(l.at) >= KEEP_MS);
            *left = rest;
            self.give_up(old);
            self.save(&left);
        }
        let due = left.iter_mut().filter(|l| now.abs_diff(l.tried) >= RETRY_MS);
        due.map(|l| {
            l.tried = now;
            (l.file, l.from.clone(), l.to.clone())
        })
        .collect()
    }

    pub(super) fn settle(&self, file: IdFile, from: &PartnerId, to: &PartnerId, res: Result<bool, String>) {
        let mut left = self.lock();
        let Some(i) = left.iter().position(|l| l.file == file && l.from == *from) else { return };
        match res {
            Ok(moved) => {
                if left.remove(i).failed {
                    self.log.line(&format!("{} {} from {from} to {to} on a later try", file.label(), if moved { "moved" } else { "had nothing left to move" }));
                }
            }
            Err(_) if left[i].failed => return,
            Err(e) => {
                self.log.line(&format!("{} not moved from {from} to {to}: {e} (will retry)", file.label()));
                left[i].failed = true;
            }
        }
        self.save(&left);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _8941_記太多就放掉最早的_最多兩百筆_放掉的寫進記錄() {
        let dir = tempfile::tempdir().unwrap();
        let log = Arc::new(BridgeLog::new(None));
        let unmoved = Unmoved::load(dir.path(), log.clone());
        let id = |tag: String| crate::bridge::known::test_id(&tag);
        for i in 0..=MAX {
            unmoved.begin(&[IdFile::Letters], &id(format!("舊{i}")), &id(format!("新{i}")), i as u64);
        }
        let left = Unmoved::load(dir.path(), log.clone());
        let left = left.lock();
        assert_eq!((left.len(), &left[0].from), (MAX, &id("舊1".into())));
        assert_eq!(log.count("giving up"), 1);
    }
}
