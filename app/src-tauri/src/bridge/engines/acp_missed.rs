use super::acp_config::WorkerKey;
use crate::partner::id::PartnerId;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

pub const MISSED_FILE: &str = "acp-model-missed.json";
const VERSION: u64 = 1;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Row {
    worker_id: String,
    wanted: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    used: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Saved {
    version: u64,
    missed: Vec<Row>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Told {
    pub key: String,
    pub partner_id: PartnerId,
    pub wanted: String,
    pub used: String,
}

static LOCK: Mutex<()> = Mutex::new(());

fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

fn read(file: &Path) -> Result<Vec<Row>, String> {
    let bytes = match std::fs::read(file) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.to_string()),
    };
    let Ok(v) = serde_json::from_slice::<serde_json::Value>(&bytes) else { return Ok(vec![]) };
    if v["version"].as_u64().is_some_and(|n| n != VERSION) {
        return Err("written by another version".into());
    }
    Ok(serde_json::from_value::<Saved>(v).map(|s| s.missed).unwrap_or_default())
}

fn edit(dir: &Path, change: impl FnOnce(&mut Vec<Row>)) -> Result<(), String> {
    let _g = lock();
    let file = dir.join(MISSED_FILE);
    let before = read(&file)?;
    let mut rows = before.clone();
    change(&mut rows);
    if rows == before {
        return Ok(());
    }
    let text = serde_json::to_vec(&Saved { version: VERSION, missed: rows }).map_err(|e| e.to_string())?;
    crate::settings::atomic::write(&file, &text, crate::settings::atomic::STATE).map_err(|e| e.to_string())
}

pub fn note(dir: &Path, key: &WorkerKey, wanted: &str) -> Result<(), String> {
    edit(dir, |rows| {
        rows.retain(|r| r.worker_id != key.as_str());
        rows.push(Row { worker_id: key.as_str().into(), wanted: wanted.into(), used: None });
    })
}

pub fn clear(dir: &Path, key: &str) -> Result<(), String> {
    edit(dir, |rows| rows.retain(|r| r.worker_id != key))
}

pub fn came_back(dir: &Path, key: &WorkerKey, used: &str) -> Result<(), String> {
    edit(dir, |rows| {
        rows.retain(|r| r.worker_id != key.as_str() || r.wanted != used);
        for r in rows.iter_mut().filter(|r| r.worker_id == key.as_str() && r.used.is_none()) {
            r.used = Some(used.into());
        }
    })
}

pub fn to_tell(dir: &Path) -> Vec<Told> {
    let rows = read(&dir.join(MISSED_FILE)).unwrap_or_default();
    rows.into_iter()
        .filter_map(|r| {
            let used = r.used?;
            let partner_id = crate::partner::store::worker_partner(dir, &r.worker_id)?;
            Some(Told { key: r.worker_id, partner_id, wanted: r.wanted, used })
        })
        .collect()
}
