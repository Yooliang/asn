use super::*;
use std::collections::BTreeMap;

pub(super) type ArchivedWorkers = BTreeMap<String, PartnerId>;

impl Known {
    pub fn note_archived_workers(&mut self, pairs: impl IntoIterator<Item = (String, PartnerId)>) {
        for (worker, id) in pairs {
            if !worker.is_empty() && self.archived.contains(&id) && self.archived_workers.get(&worker) != Some(&id) {
                self.archived_workers.insert(worker, id);
                self.dirty = true;
            }
        }
    }

    pub fn archived_worker_ids(&self) -> HashSet<String> {
        self.archived_workers.keys().cloned().collect()
    }

    pub(super) fn prune_archived_workers(&mut self) {
        let before = self.archived_workers.len();
        let archived = &self.archived;
        self.archived_workers.retain(|_, id| archived.contains(id));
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
        let parsed = rows.filter_map(|(worker, code)| Some((worker.clone(), code.as_str()?.parse::<PartnerId>().ok()?)));
        self.archived_workers = parsed.filter(|(worker, id)| !worker.is_empty() && self.archived.contains(id)).collect();
    }

    pub(super) fn absorb_archived_workers(&mut self, old: ArchivedWorkers) {
        for (worker, id) in old {
            if self.archived.contains(&id) {
                self.archived_workers.entry(worker).or_insert(id);
            }
        }
    }

    pub(super) fn write_archived_workers(&self, body: &mut Value) {
        if !self.archived_workers.is_empty() {
            let map: serde_json::Map<String, Value> = self.archived_workers.iter().map(|(worker, id)| (worker.clone(), json!(id.to_string()))).collect();
            body["archived_workers"] = Value::Object(map);
        }
    }
}

pub fn archived_workers_in(work_dir: &Path) -> Result<HashSet<String>, &'static str> {
    let k = Known::load(&work_dir.join(KNOWN_FILE), 0);
    match k.load_note() {
        Some(note) => Err(note),
        None => Ok(k.archived_worker_ids()),
    }
}
