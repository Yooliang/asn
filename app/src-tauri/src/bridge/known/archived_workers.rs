use super::*;
use crate::bridge::engines::acp_config::WorkerKey;

pub(super) type ArchivedWorkers = HashMap<WorkerKey, (PartnerId, u64)>;

const WORKER_KEEP_MS: u64 = 90 * 24 * 3_600_000;

impl Known {
    pub fn note_acp_workers(&mut self, pairs: impl IntoIterator<Item = (WorkerKey, PartnerId)>, now: u64) {
        for (worker, id) in pairs {
            let before = self.archived_workers.insert(worker, (id.clone(), now));
            if before.map(|(old, _)| old) != Some(id) {
                self.dirty = true;
            }
        }
        self.prune_archived_workers_at(now);
    }

    pub fn acp_worker_ids(&self) -> HashSet<PartnerId> {
        self.archived_workers.values().map(|(id, _)| id.clone()).collect()
    }

    pub fn archived_worker_keys(&self) -> HashSet<WorkerKey> {
        self.archived_workers.iter().filter(|(_, (id, _))| self.archived.contains(id)).map(|(worker, _)| worker.clone()).collect()
    }

    fn keeps_worker(&self, id: &PartnerId, seen: u64, now: u64) -> bool {
        self.archived.contains(id) || now.saturating_sub(seen) < WORKER_KEEP_MS
    }

    fn prune_archived_workers_at(&mut self, now: u64) {
        let keep: HashSet<WorkerKey> = self.archived_workers.iter().filter(|(_, (id, seen))| self.keeps_worker(id, *seen, now)).map(|(worker, _)| worker.clone()).collect();
        let before = self.archived_workers.len();
        self.archived_workers.retain(|worker, _| keep.contains(worker));
        if self.archived_workers.len() != before {
            self.dirty = true;
        }
    }

    pub(super) fn prune_archived_workers(&mut self) {
        self.prune_archived_workers_at(self.saved_at);
    }

    pub(super) fn rekey_archived_workers(&mut self, from: &PartnerId, to: &PartnerId) {
        let mut moved = false;
        for (id, _) in self.archived_workers.values_mut().filter(|(id, _)| id == from) {
            *id = to.clone();
            moved = true;
        }
        self.dirty |= moved;
    }

    pub(super) fn load_archived_workers(&mut self, v: &Value) {
        let seen = v.get("acp_workers_seen").and_then(Value::as_object);
        let seen_of = |worker: &str| seen.and_then(|m| m.get(worker)).and_then(Value::as_u64).unwrap_or(0);
        let rows = v.get("archived_workers").and_then(Value::as_object).into_iter().flatten();
        let parsed: Vec<(WorkerKey, (PartnerId, u64))> = rows.filter_map(|(worker, code)| Some((WorkerKey::new(worker)?, (code.as_str()?.parse::<PartnerId>().ok()?, seen_of(worker))))).collect();
        let now = self.saved_at;
        self.archived_workers = parsed.into_iter().filter(|(_, (id, seen))| self.keeps_worker(id, *seen, now)).collect();
    }

    pub(super) fn absorb_archived_workers(&mut self, old: ArchivedWorkers) {
        let now = self.saved_at;
        for (worker, (id, seen)) in old {
            if self.keeps_worker(&id, seen, now) {
                self.archived_workers.entry(worker).or_insert((id, seen));
            }
        }
    }

    pub(super) fn write_archived_workers(&self, body: &mut Value) {
        if !self.archived_workers.is_empty() {
            let mut rows: Vec<(&str, String, u64)> = self.archived_workers.iter().map(|(worker, (id, seen))| (worker.as_str(), id.to_string(), *seen)).collect();
            rows.sort();
            let ids: serde_json::Map<String, Value> = rows.iter().map(|(worker, id, _)| (worker.to_string(), json!(id))).collect();
            let seen: serde_json::Map<String, Value> = rows.iter().map(|(worker, _, at)| (worker.to_string(), json!(at))).collect();
            body["archived_workers"] = Value::Object(ids);
            body["acp_workers_seen"] = Value::Object(seen);
        }
    }
}

pub fn archived_workers_in(work_dir: &Path) -> Result<HashSet<WorkerKey>, &'static str> {
    let k = Known::load(&work_dir.join(KNOWN_FILE), 0);
    match k.load_note() {
        Some(note) => Err(note),
        None => Ok(k.archived_worker_keys()),
    }
}
