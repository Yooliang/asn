use super::told::no_use_again;
use super::{Entry, Tracker};
use crate::relay::Relay;
use serde_json::{json, Value};
use std::path::Path;

const TRIES: u32 = 3;
const LANG: &str = "zh-Hant";

impl Tracker {
    pub(super) fn unread(&self, slot: &str, hash: &str) -> Option<String> {
        let t = self.tracks.get(slot).filter(|t| t.hash == hash)?;
        t.id.clone().filter(|id| t.read.as_ref().is_none_or(|(told, tries)| told != id || *tries < TRIES))
    }

    pub(super) fn read_told(&mut self, slot: &str, id: &str, settled: bool) {
        if let Some(t) = self.tracks.get_mut(slot) {
            let before = t.read.take().filter(|(told, _)| told == id).map_or(0, |(_, tries)| tries);
            t.read = Some((id.to_string(), if settled { TRIES } else { before + 1 }));
        }
    }
}

pub(super) async fn send(relay: &Relay, tracker: &mut Tracker, entries: &[Entry], reading_of: impl Fn(&Entry) -> Option<Value>) {
    for e in entries {
        let slot = e.key();
        let Some(id) = tracker.unread(&slot, &e.offer.hash) else { continue };
        let Some(reading) = reading_of(e) else { continue };
        let told = relay.api("perm_req_reading", Some(json!({ "id": id, "hash": e.offer.hash, "reading": reading }))).await;
        tracker.read_told(&slot, &id, told.map_or_else(|why| no_use_again(&why), |_| true));
    }
}

pub(super) fn of(data_dir: &Path, e: &Entry) -> Option<Value> {
    crate::launch::screen_reading::reading_of(data_dir, &e.offer, LANG)
}
