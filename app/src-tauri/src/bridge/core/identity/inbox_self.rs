use super::*;
use crate::inbox_mode::MailApi;
use crate::partner::bind::Claimed;
use serde_json::Value;
use std::path::{Path, PathBuf};

pub const INBOX_WORKER_ID: &str = "asn-inbox";

pub struct InboxSelf {
    identity: Identity,
    dir: PathBuf,
    claim_off: bool,
    sync_off: bool,
    claim_warned: bool,
    sync_warned: bool,
    unsaved_told: bool,
    dropped_told: Vec<String>,
}

impl InboxSelf {
    pub fn new(dir: &Path) -> InboxSelf {
        InboxSelf { identity: Identity::new(), dir: dir.to_path_buf(), claim_off: false, sync_off: false, claim_warned: false, sync_warned: false, unsaved_told: false, dropped_told: Vec::new() }
    }

    pub async fn sync<A: MailApi>(&mut self, api: &A, windows: &mut [Window], now: u64, log: &(dyn Fn(&str) + Sync)) {
        let Some(me) = windows.first_mut() else { return };
        me.worker_id = Some(INBOX_WORKER_ID.to_string());
        for w in windows.iter_mut() {
            w.partner_id = None;
        }
        self.load(now, log);
        let process = |pid: u32| (pid != 0).then(|| crate::heartbeat::process_started_ms(pid).map(|at| ProcRef(pid, at))).flatten();
        let seen: Vec<Observation> = windows.iter().map(|w| partner_round::observe(w, process(w.pid))).collect();
        let keyed: Vec<bool> = seen.iter().map(crate::partner::bind::has_usable_key).collect();
        self.identity.fleeting.clear();
        let Some(ids) = self.identity.directory.ingest(&self.identity.token, self.identity.gen, seen, now) else { return };
        self.identity.fleeting = ids.iter().zip(&keyed).filter(|(_, keyed)| !**keyed).map(|(id, _)| id.clone()).collect();
        for (w, id) in windows.iter_mut().zip(ids) {
            w.partner_id = Some(id);
        }
        self.save(now, log);
        self.claim(api, windows, now, log).await;
        self.report(api, windows, now, log).await;
    }

    pub fn who(&self, address: &str) -> Option<PartnerId> {
        match resolved_in(&self.identity.directory, None, address) {
            Resolve::One(id) => Some(id).filter(|id| !self.identity.is_fleeting(id)),
            _ => None,
        }
    }

    fn load(&self, now: u64, log: &(dyn Fn(&str) + Sync)) {
        let identity = &self.identity;
        for (file, note) in identity.directory.load(&identity.token, identity.gen, &self.dir, now) {
            log(&format!("{file}: {note:?}"));
        }
    }

    fn save(&self, now: u64, log: &(dyn Fn(&str) + Sync)) {
        let identity = &self.identity;
        for note in identity.directory.take_notes(&identity.token) {
            log(&note.to_string());
        }
        if let Some(e) = identity.directory.save_if_dirty(&identity.token, identity.gen, &self.dir, now) {
            log(&format!("partner directory save failed: {e} (kept in memory)"));
        }
    }

    fn claim_failed(&mut self, why: &str, log: &(dyn Fn(&str) + Sync)) {
        if !std::mem::replace(&mut self.claim_warned, true) {
            log(&format!("partner_claim failed: {why} (will retry with the same key)"));
        }
    }

    async fn claim<A: MailApi>(&mut self, api: &A, windows: &mut [Window], now: u64, log: &(dyn Fn(&str) + Sync)) {
        if self.claim_off {
            return;
        }
        self.save(now, log);
        let mine: Vec<(PartnerId, String)> = self.identity.directory.pending_claims(claim::MAX_PER_ROUND).into_iter().filter(|(id, _)| windows.iter().any(|w| w.partner_id.as_ref() == Some(id))).collect();
        if mine.is_empty() {
            return;
        }
        if self.identity.directory.has_unsaved() {
            if !std::mem::replace(&mut self.unsaved_told, true) {
                log("partner_claim not sent: partner directory not saved yet");
            }
            return;
        }
        self.unsaved_told = false;
        for (temp, key) in mine {
            let Some(w) = windows.iter_mut().find(|w| w.partner_id.as_ref() == Some(&temp)) else { continue };
            let body = claim::claim_request(&key, Some(w.label().to_string()), w.model.clone());
            match api.call("partner_claim", Some(body)).await {
                Ok(v) => {
                    let Some(real) = v.get("partner_id").and_then(Value::as_str).and_then(|s| s.parse::<PartnerId>().ok()) else {
                        self.claim_failed("answer has no valid partner_id", log);
                        return;
                    };
                    let identity = &self.identity;
                    let settled = identity.directory.claimed(&identity.token, identity.gen, &temp, &real);
                    match settled {
                        Claimed::Done => {
                            self.claim_warned = false;
                            w.partner_id = Some(real);
                            self.save(now, log);
                        }
                        Claimed::Taken => {
                            self.claim_failed("answered id already used by another local entry", log);
                            return;
                        }
                        Claimed::Gone | Claimed::NotReady => {}
                    }
                }
                Err(e) if crate::relay::partner_sync_unsupported(&e) => {
                    self.claim_off = true;
                    log("partner_claim not supported by backend (window keeps temporary id, not reported)");
                    return;
                }
                Err(e) => {
                    self.claim_failed(&e, log);
                    return;
                }
            }
        }
    }

    async fn report<A: MailApi>(&mut self, api: &A, windows: &mut [Window], now: u64, log: &(dyn Fn(&str) + Sync)) {
        if self.sync_off {
            return;
        }
        let ready: Vec<Window> = windows.iter().filter(|w| w.partner_id.as_ref().is_some_and(|id| !self.identity.is_unreported(id))).cloned().collect();
        if ready.is_empty() {
            return;
        }
        let body = roster::partner_body_with_usage(&ready, None, &[]);
        let sent = vet::sent_codes(&body);
        match api.call("partner_sync", Some(body)).await {
            Ok(v) => {
                self.sync_warned = false;
                let dropped = roster::parse_dropped(&v);
                if dropped != self.dropped_told {
                    if !dropped.is_empty() {
                        log(&format!("partner_sync dropped {} window name(s) the backend would not accept: {:?}", dropped.len(), dropped));
                    }
                    self.dropped_told = dropped;
                }
                let mut answer = roster::parse_partner_answer(&v);
                answer.replaced.retain(|(from, _)| sent.contains(from));
                answer.refused.retain(|from| sent.contains(from));
                let changed = self.identity.apply_answer(answer);
                for (from, to) in changed {
                    for w in windows.iter_mut().filter(|w| w.partner_id.as_ref() == Some(&from)) {
                        w.partner_id = Some(to.clone());
                    }
                }
                self.save(now, log);
            }
            Err(e) if crate::relay::partner_sync_unsupported(&e) => {
                self.sync_off = true;
                log("partner_sync not supported by backend (carrying on without partner ids)");
            }
            Err(e) => {
                if !std::mem::replace(&mut self.sync_warned, true) {
                    log(&format!("partner_sync failed: {e} (will keep trying quietly)"));
                }
            }
        }
    }
}
