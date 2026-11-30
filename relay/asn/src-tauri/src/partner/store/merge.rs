//! 讀回來的存檔併進記憶體（#2479 C1d）。這裡不碰檔。
//!
//! 順序：別名 → 缺的列／對話／穩定鍵／「確定新的」 → 本機發的暫時代號讓給檔案。記憶體裡已經有的一律不蓋；
//! 丟掉或改記過的對話兩邊取聯集。
use super::{Merge, Saved, SavedPartner};
use crate::bridge::roster::valid_session_id;
use crate::partner::bind::DirectoryNote;
use crate::partner::directory::{same_proc_ref, Row, State};
use crate::partner::id::{DisplayName, PartnerId, RawName, SessionId};
use crate::partner::record::{Engine, Partner, Presence, ProcRef, TermId};
use std::collections::HashSet;

/// 比程序建立時間的容許差，和 `directory.rs` 同一條規則
const PROC_TOLERANCE_MS: u64 = if cfg!(target_os = "linux") { 2_000 } else { 0 };
/// 事件上限，和 `bind.rs` 同一條規則
const MAX_NOTES: usize = 200;

impl Merge for State {
    fn merge(&mut self, mut saved: Saved) {
        // 併之前先挑出本機發的暫時代號：檔裡沒有它、也沒被判定過
        let mut mine: Vec<PartnerId> = self
            .rows
            .keys()
            .filter(|k| k.is_temporary() && !self.settled.contains(*k) && !saved.partners.iter().any(|(code, _)| code == *k))
            .cloned()
            .collect();
        mine.sort_by_key(|id| id.to_string());
        let mut aliases: Vec<(PartnerId, PartnerId)> = saved.aliases.drain().collect();
        aliases.sort_by_key(|(old, _)| old.to_string());
        for (old, new) in &aliases {
            self.load_alias(old, new);
        }
        saved.partners.sort_by_key(|(code, _)| code.to_string());
        let mut added: HashSet<PartnerId> = HashSet::new();
        for (code, p) in &saved.partners {
            let id = self.canon(code);
            let engine = Engine(p.engine.clone());
            if let Some(worker) = p.worker_id.clone().filter(|w| !w.is_empty()) {
                self.workers.entry((engine.clone(), worker)).or_insert_with(|| id.clone());
            }
            if self.rows.contains_key(&id) {
                continue;
            }
            if p.confirmed_new && id == *code {
                self.confirmed_new.insert(id.clone());
            }
            let partner = Partner {
                id: id.clone(),
                display: DisplayName::new(&p.display),
                engine,
                // 讀回來一律離線，看到了才算在線
                presence: Presence::Offline { last_seen: p.seen },
                session: p.session.as_deref().filter(|s| valid_session_id(s)).and_then(|s| s.parse::<SessionId>().ok()),
                process: p.process.filter(|&(pid, _)| pid != 0).map(|(pid, start)| ProcRef(pid, start)),
                terminal: p.terminal.clone().filter(|t| !t.is_empty()).map(TermId),
            };
            self.rows.insert(id.clone(), Row { partner, raw: RawName::new(&p.raw) });
            added.insert(id);
        }
        for (session, code, seen) in &saved.sessions {
            let id = self.canon(code);
            self.sessions.entry(session.clone()).or_insert((id, *seen));
        }
        self.store.overridden.append(&mut saved.overridden);
        for temporary in &mine {
            self.converge(&saved, temporary, &mut added);
        }
        self.strip_taken_keys(&added);
    }

    fn prefer_memory(&mut self, held: Vec<(SessionId, PartnerId)>, now: u64) {
        for (session, id) in held {
            let key = session.to_string();
            let Some(recorded) = self.store.get(&key).and_then(|p| p.parse::<PartnerId>().ok()) else { continue };
            let want = self.canon(&id);
            if self.canon(&recorded) == want {
                continue;
            }
            // 沒判定過的暫時代號不在這裡處理：寫入口照「後台記的優先」把它讓給存檔那一位
            if !id.is_temporary() {
                self.store.record_local(&key, &want.to_string(), now);
            } else if self.settled.contains(&id) {
                self.store.forget(&key);
            }
        }
    }
}

impl State {
    /// 檔裡和這個暫時代號共用鍵的那一位：依 對話 → 程序 → 終端（引擎相同） → 穩定鍵，同一層取代號最小的
    fn counterpart(&self, saved: &Saved, mine: &PartnerId) -> Option<PartnerId> {
        let row = &self.rows.get(mine)?.partner;
        let owns = |s: &SessionId| row.session.as_ref() == Some(s) || self.sessions.get(s).is_some_and(|(p, _)| self.canon(p) == *mine);
        let mut tiers: [Vec<&PartnerId>; 4] = Default::default();
        for (code, p) in &saved.partners {
            let SavedPartner { engine, session, process, terminal, worker_id, .. } = p;
            if session.as_deref().and_then(|s| s.parse::<SessionId>().ok()).is_some_and(|s| owns(&s)) {
                tiers[0].push(code);
            }
            if matches!((*process, row.process), (Some((pid, start)), Some(live)) if same_proc_ref(ProcRef(pid, start), live, PROC_TOLERANCE_MS)) {
                tiers[1].push(code);
            }
            if *engine == row.engine.0 && row.terminal.as_ref().is_some_and(|t| terminal.as_ref() == Some(&t.0)) {
                tiers[2].push(code);
            }
            if worker_id.as_ref().is_some_and(|w| self.workers.get(&(Engine(engine.clone()), w.clone())).is_some_and(|o| self.canon(o) == *mine)) {
                tiers[3].push(code);
            }
        }
        tiers[0].extend(saved.sessions.iter().filter(|(s, _, _)| owns(s)).map(|(_, code, _)| code));
        tiers.into_iter().find_map(|tier| tier.into_iter().map(|code| self.canon(code)).filter(|id| id != mine).min_by_key(|id| id.to_string()))
    }

    /// 本機發的暫時代號讓給檔裡那一位；那一位正被另一個在線列拿著就不併
    fn converge(&mut self, saved: &Saved, mine: &PartnerId, added: &mut HashSet<PartnerId>) {
        let Some(theirs) = self.counterpart(saved, mine) else { return };
        if self.rows.get(&theirs).is_some_and(|r| !matches!(r.partner.presence, Presence::Offline { .. })) {
            return;
        }
        self.set_alias(mine, &theirs);
        self.confirmed_new.remove(mine);
        self.dirty = true;
        self.notes.push_back(DirectoryNote::Aliased { old: mine.clone(), new: theirs.clone() });
        while self.notes.len() > MAX_NOTES {
            self.notes.pop_front();
        }
        let Some(mut row) = self.rows.remove(mine) else { return };
        // 兩列併成一列：本機那一列在線、或檔裡那一位沒有列，用本機的
        if !matches!(row.partner.presence, Presence::Offline { .. }) || !self.rows.contains_key(&theirs) {
            row.partner.id = theirs.clone();
            added.remove(&theirs);
            self.rows.insert(theirs, row);
        }
    }

    /// 每把鍵只掛一列：剛從檔案放回的列，拿不走記憶體裡別列掛著的鍵
    fn strip_taken_keys(&mut self, added: &HashSet<PartnerId>) {
        let live: Vec<Partner> = self.rows.iter().filter(|(k, _)| !added.contains(*k)).map(|(_, r)| r.partner.clone()).collect();
        for (_, row) in self.rows.iter_mut().filter(|(k, _)| added.contains(*k)) {
            let p = &mut row.partner;
            if live.iter().any(|o| o.session.is_some() && o.session == p.session) {
                p.session = None;
            }
            if live.iter().any(|o| matches!((o.process, p.process), (Some(a), Some(b)) if same_proc_ref(a, b, PROC_TOLERANCE_MS))) {
                p.process = None;
            }
            if live.iter().any(|o| o.terminal.is_some() && o.terminal == p.terminal) {
                p.terminal = None;
            }
        }
    }
}
