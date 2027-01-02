use super::mail_hold::Letter;
use super::{now_ms, Inner};
use crate::bridge::clock_step::moved_back;
use crate::bridge::engines::codex_state::{held_since_ms, locked_thread_ids};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

const FILE: &str = "codex-outstanding.json";

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(super) struct Out {
    pub thread_id: String,
    pub name: String,
    pub t0: u64,
    #[serde(skip)]
    pub warned: bool,
    #[serde(default)]
    pub told_held: bool,
    #[serde(skip)]
    pub closed_at: Option<u64>,
    #[serde(skip)]
    pub text: Option<String>,
}

fn text<'a>(list: impl Iterator<Item = (&'a String, &'a Out)>) -> String {
    let mut rows: Vec<(&String, &Out)> = list.collect();
    rows.sort_by_key(|(id, o)| (o.t0, *id));
    serde_json::json!(rows).to_string()
}

fn save(file: &Path, text: &str) -> Result<(), String> {
    crate::settings::atomic::write(file, text.as_bytes(), crate::settings::atomic::QUEUE).map(|_| ()).map_err(|e| e.to_string())
}

fn load(file: &Path) -> Result<Vec<(String, Out)>, String> {
    match std::fs::read(file) {
        Ok(b) => serde_json::from_slice(&b).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.to_string()),
    }
}

impl Out {
    fn left_behind(&self, now_in: &str) -> Option<String> {
        self.closed_at.filter(|_| self.thread_id != now_in).and(self.text.clone())
    }
}

impl Inner {
    pub(super) fn sent_on(&self, id: &str) -> bool {
        let Some(o) = self.outstanding.lock().unwrap().get(id).cloned() else { return false };
        let Some(now_in) = self.seat_of(&o.thread_id, &o.name).map(|w| w.thread_id) else { return false };
        let Some(text) = o.left_behind(&now_in) else { return false };
        if !locked_thread_ids(&self.home, self.exists_only).contains(&now_in) {
            return false;
        }
        self.outstanding.lock().unwrap().remove(id);
        if !self.queue_tx.lock().unwrap().as_ref().is_some_and(|tx| tx.send(Letter { thread: now_in.clone(), id: id.to_string(), to: o.name.clone(), text }).is_ok()) {
            self.outstanding.lock().unwrap().insert(id.to_string(), o);
            return false;
        }
        self.ctx.log(format!("codex: still queued in the closed conversation {}, sent on to {now_in} id={id}", o.thread_id));
        true
    }

    fn outstanding_file(&self) -> PathBuf {
        self.ctx.work_dir.join(FILE)
    }

    pub(super) fn outstanding_clock_back(&self, now: u64) {
        let Some(by_ms) = self.clock.lock().unwrap().back_by(Instant::now(), now) else { return };
        for o in self.outstanding.lock().unwrap().values_mut() {
            o.t0 = moved_back(o.t0, by_ms, now);
            o.closed_at = o.closed_at.map(|at| moved_back(at, by_ms, now));
        }
    }

    pub(super) fn held_since(&self, thread_id: &str) -> Option<u64> {
        let at = held_since_ms(&self.home, thread_id, self.exists_only)?;
        let mut early = self.early_locks.lock().unwrap();
        if at > now_ms() {
            early.insert(thread_id.to_string(), at);
        }
        Some(if early.get(thread_id) == Some(&at) { 0 } else { at })
    }

    pub(super) fn save_outstanding(&self) {
        let now = text(self.outstanding.lock().unwrap().iter());
        let mut saved = self.saved.lock().unwrap();
        if *saved == now {
            return;
        }
        match save(&self.outstanding_file(), &now) {
            Ok(()) => *saved = now,
            Err(e) => self.once("outstanding-save", format!("等 Codex 回覆的信存不進工作資料夾，重開後會對不上：{e}")),
        }
    }

    pub(super) fn restore_outstanding(self: &Arc<Self>) {
        let mut list = load(&self.outstanding_file()).unwrap_or_else(|e| {
            self.ctx.log(format!("等 Codex 回覆的信讀不回來：{e}"));
            vec![]
        });
        let now = now_ms();
        for (_, o) in &mut list {
            o.t0 = o.t0.min(now);
        }
        if !list.is_empty() {
            self.ctx.log(format!("重開前等 Codex 回覆的信 {} 封，接著等", list.len()));
            self.outstanding.lock().unwrap().extend(list);
            self.start_polling();
        }
    }
}

#[cfg(test)]
#[path = "codex_outstanding_tests.rs"]
mod tests;
