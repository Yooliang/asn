use crate::key_tables::MailIdTable;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const KEEP_MS: u64 = 30 * 86_400_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Typed {
    Skipped(String),
    Sent,
    Unsure(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Stage {
    Typing,
    Sent,
    Unsure,
    Told,
}

impl Stage {
    pub(crate) fn tag(self) -> &'static str {
        match self {
            Stage::Typing => "typing",
            Stage::Sent => "sent",
            Stage::Unsure => "unsure",
            Stage::Told => "told",
        }
    }

    pub(crate) fn from_tag(tag: &str) -> Option<Stage> {
        [Stage::Typing, Stage::Sent, Stage::Unsure, Stage::Told].into_iter().find(|s| s.tag() == tag)
    }
}

pub(crate) trait Mark: Clone {
    fn to_json(&self) -> Value;
    fn from_json(id: &str, v: &Value) -> Option<Self>;
    fn at(&self) -> u64;
}

pub(crate) struct MarkBook<M> {
    path: PathBuf,
    entries: Mutex<MailIdTable<M>>,
    unreadable: Option<String>,
}

impl<M: Mark> MarkBook<M> {
    pub(crate) fn load(work_dir: &Path, file: &'static str, now: u64) -> MarkBook<M> {
        let path = work_dir.join(file);
        let read = match std::fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str::<serde_json::Map<String, Value>>(&text).map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Default::default()),
            Err(e) => Err(e.to_string()),
        };
        let (found, unreadable) = match read {
            Ok(m) => (m, None),
            Err(e) => (Default::default(), Some(e)),
        };
        let entries = found
            .iter()
            .filter_map(|(id, v)| M::from_json(id, v).filter(|e| now.saturating_sub(e.at()) < KEEP_MS).map(|e| (id.to_string(), e)))
            .collect();
        MarkBook { path, entries:Mutex::new(entries), unreadable }
    }

    pub(crate) fn unreadable(&self) -> Option<&str> {
        self.unreadable.as_deref()
    }

    pub(crate) fn get(&self, id: &str) -> Option<M> {
        self.entries.lock().unwrap().get(id).cloned()
    }

    pub(crate) fn with<T>(&self, read: impl FnOnce(&MailIdTable<M>) -> T) -> T {
        read(&self.entries.lock().unwrap())
    }

    pub(crate) fn each(self, change: impl FnMut(&mut M)) -> MarkBook<M> {
        self.entries.lock().unwrap().values_mut().for_each(change);
        self
    }

    pub(crate) fn put(&self, id: &str, new: impl FnOnce(Option<&M>) -> M) -> Result<(), String> {
        let mut g = self.entries.lock().unwrap();
        let entry = new(g.get(id));
        let before = g.insert(id.to_string(), entry);
        if let Err(e) = self.save(&g) {
            match before {
                Some(old) => g.insert(id.to_string(), old),
                None => g.remove(id),
            };
            return Err(e);
        }
        Ok(())
    }

    pub(crate) fn forget(&self, id: &str) -> Result<(), String> {
        let mut g = self.entries.lock().unwrap();
        let Some(old) = g.remove(id) else { return Ok(()) };
        if let Err(e) = self.save(&g) {
            g.insert(id.to_string(), old);
            return Err(e);
        }
        Ok(())
    }

    fn save(&self, entries: &MailIdTable<M>) -> Result<(), String> {
        let all: serde_json::Map<String, Value> = entries.iter().map(|(k, e)| (k.to_string(), e.to_json())).collect();
        crate::settings::atomic::write(&self.path, Value::Object(all).to_string().as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string())
    }
}
