use super::*;
use crate::bridge::engines::acp_config::WorkerKey;

pub(super) type ArchivedWorkers = HashMap<WorkerKey, PartnerId>;

impl Known {
    pub fn note_acp_workers(&mut self, pairs: impl IntoIterator<Item = (WorkerKey, PartnerId)>) {
        let mut seen = HashSet::new();
        for (worker, id) in pairs {
            seen.insert(worker.clone());
            if self.archived_workers.get(&worker) != Some(&id) {
                self.archived_workers.insert(worker, id);
                self.dirty = true;
            }
        }
        self.prune_workers_except(&seen);
    }

    pub fn archived_worker_keys(&self) -> HashSet<WorkerKey> {
        self.archived_workers.iter().filter(|(_, id)| self.archived.contains(*id)).map(|(worker, _)| worker.clone()).collect()
    }

    fn keeps_worker(&self, id: &PartnerId) -> bool {
        self.archived.contains(id) || self.rows.contains_key(id)
    }

    pub(super) fn prune_archived_workers(&mut self) {
        self.prune_workers_except(&HashSet::new());
    }

    fn prune_workers_except(&mut self, seen: &HashSet<WorkerKey>) {
        let keep: HashSet<WorkerKey> = self.archived_workers.iter().filter(|(worker, id)| seen.contains(*worker) || self.keeps_worker(id)).map(|(worker, _)| worker.clone()).collect();
        let before = self.archived_workers.len();
        self.archived_workers.retain(|worker, _| keep.contains(worker));
        if self.archived_workers.len() != before {
            self.dirty = true;
        }
    }

    pub(super) fn rekey_archived_workers(&mut self, from: &PartnerId, to: &PartnerId) {
        let mut moved = false;
        for id in self.archived_workers.values_mut().filter(|id| *id == from) {
            *id = to.clone();
            moved = true;
        }
        self.dirty |= moved;
    }

    pub(super) fn load_archived_workers(&mut self, v: &Value) {
        let rows = v.get("archived_workers").and_then(Value::as_object).into_iter().flatten();
        let parsed = rows.filter_map(|(worker, code)| Some((WorkerKey::new(worker)?, code.as_str()?.parse::<PartnerId>().ok()?)));
        self.archived_workers = parsed.filter(|(_, id)| self.keeps_worker(id)).collect();
    }

    pub(super) fn absorb_archived_workers(&mut self, old: ArchivedWorkers) {
        for (worker, id) in old {
            if self.keeps_worker(&id) {
                self.archived_workers.entry(worker).or_insert(id);
            }
        }
    }

    pub(super) fn write_archived_workers(&self, body: &mut Value) {
        if !self.archived_workers.is_empty() {
            let mut rows: Vec<(&str, String)> = self.archived_workers.iter().map(|(worker, id)| (worker.as_str(), id.to_string())).collect();
            rows.sort();
            let map: serde_json::Map<String, Value> = rows.into_iter().map(|(worker, id)| (worker.to_string(), json!(id))).collect();
            body["archived_workers"] = Value::Object(map);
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
