//! 認完之後落地（#2479 C1b）：別名搬列、每把鍵只掛一列、寫列與對話對應、記事件、清對話與列。
//! 別名的清理不在這裡（呼叫處只准 `bind.rs` 一處）。
use super::{key_hits, order_key, DirectoryNote, Round, Settle, BY_SUCCESSOR, MINTED};
use crate::partner::directory::{same_proc_ref, Row, State, PROC_TOLERANCE_MS};
use crate::partner::id::{DisplayName, PartnerId, RawName, SessionId};
use crate::partner::record::{Engine, Observation, Partner, Presence};
use crate::partner::sessions::{KEEP_MS, MAX_SESSIONS, PER_PARTNER};
use std::collections::{HashMap, HashSet};

impl Settle for State {
    fn settle(&mut self, obs: &[Observation], bound: &[(PartnerId, u8)], round: &Round, now: u64) {
        self.drop_replaced_terminal(obs, bound);
        self.merge_rows(obs, bound);
        let kept = held_keys(obs, bound);
        self.take_from_others(&kept, bound);
        self.write_rows(obs, &kept, bound, now);
        self.map_sessions(&kept, bound, &round.taken, now);
        self.report(obs, &kept, bound, round);
        let before = (self.sessions.len(), self.rows.len());
        self.trim_sessions(now);
        self.trim_rows(&round.taken, now);
        if before != (self.sessions.len(), self.rows.len()) {
            self.dirty = true;
        }
    }
}

fn has_key(o: &Observation) -> bool {
    o.session.is_some() || o.process.is_some() || o.terminal.is_some() || o.worker_id.is_some()
}

/// 每筆觀察實際拿到哪些鍵：照步驟先後（同一步照撞同一位的五項）發，前面拿走的後面拿不到
fn held_keys(obs: &[Observation], bound: &[(PartnerId, u8)]) -> Vec<Observation> {
    let mut order: Vec<usize> = (0..obs.len()).collect();
    order.sort_by_cached_key(|&i| (bound[i].1, order_key(&obs[i])));
    let mut kept = obs.to_vec();
    for (n, &i) in order.iter().enumerate() {
        let earlier = &order[..n];
        if earlier.iter().any(|&j| kept[j].session.is_some() && kept[j].session == obs[i].session) {
            kept[i].session = None;
        }
        if earlier.iter().any(|&j| matches!((kept[j].process, obs[i].process), (Some(a), Some(b)) if same_proc_ref(a, b, PROC_TOLERANCE_MS))) {
            kept[i].process = None;
        }
        if earlier.iter().any(|&j| kept[j].terminal.is_some() && kept[j].terminal == obs[i].terminal) {
            kept[i].terminal = None;
        }
        if earlier.iter().any(|&j| kept[j].worker_id.is_some() && kept[j].worker_id == obs[i].worker_id && kept[j].engine == obs[i].engine) {
            kept[i].worker_id = None;
        }
    }
    kept
}

/// 一列和本輪看到的那個視窗有多吻合（大的優先），其次看是不是在線
fn fit(row: &Row, seen: Option<&Observation>) -> (u8, bool) {
    let p = &row.partner;
    let matched = seen.map_or(0, |o| {
        if matches!((p.process, o.process), (Some(a), Some(b)) if same_proc_ref(a, b, PROC_TOLERANCE_MS)) {
            3
        } else if p.terminal.is_some() && p.terminal == o.terminal {
            2
        } else if p.session.is_some() && p.session == o.session {
            1
        } else {
            0
        }
    });
    (matched, !matches!(p.presence, Presence::Offline { .. }))
}

impl State {
    /// 接替的新視窗沒帶終端：目標列上記著的是上一個視窗的終端，清掉。
    /// 要在搬列之前做，併過來的那一列自己記著的終端不受影響
    fn drop_replaced_terminal(&mut self, obs: &[Observation], bound: &[(PartnerId, u8)]) {
        for (seen, (id, step)) in obs.iter().zip(bound) {
            if *step == BY_SUCCESSOR && seen.terminal.is_none() && self.rows.get_mut(id).and_then(|row| row.partner.terminal.take()).is_some() {
                self.dirty = true;
            }
        }
    }

    /// 別名搬列：不在正名鍵上的列搬到正名；撞到時留本輪看到的那一列（另一列的對話對應照舊走別名）
    fn merge_rows(&mut self, obs: &[Observation], bound: &[(PartnerId, u8)]) {
        let mut stale: Vec<PartnerId> = self.rows.keys().filter(|k| self.canon(k) != **k).cloned().collect();
        stale.sort_by_key(|k| k.to_string());
        for old in stale {
            let new = self.canon(&old);
            let Some(mut row) = self.rows.remove(&old) else { continue };
            row.partner.id = new.clone();
            let seen = bound.iter().position(|(b, _)| *b == new).map(|i| &obs[i]);
            let keep_other = self.rows.get(&new).is_some_and(|there| fit(there, seen) >= fit(&row, seen));
            if !keep_other {
                self.rows.insert(new, row);
            }
            self.dirty = true;
        }
    }

    /// 每把鍵只掛一列：本輪發出去的鍵從別列拿掉（不併身分）
    fn take_from_others(&mut self, kept: &[Observation], bound: &[(PartnerId, u8)]) {
        let mut moved: Vec<(PartnerId, PartnerId, u8)> = Vec::new();
        for (got, (to, by)) in kept.iter().zip(bound) {
            for (from, row) in self.rows.iter_mut().filter(|(from, _)| *from != to) {
                let p = &mut row.partner;
                let mut lost = false;
                if got.session.is_some() && p.session == got.session {
                    p.session = None;
                    lost = true;
                }
                if matches!((p.process, got.process), (Some(a), Some(b)) if same_proc_ref(a, b, PROC_TOLERANCE_MS)) {
                    p.process = None;
                    lost = true;
                }
                if got.terminal.is_some() && p.terminal == got.terminal {
                    p.terminal = None;
                    lost = true;
                }
                if lost {
                    moved.push((from.clone(), to.clone(), *by));
                }
            }
            let Some(worker) = got.worker_id.clone() else { continue };
            let before = self.workers.insert((got.engine.clone(), worker), to.clone());
            if before.as_ref() != Some(to) {
                self.dirty = true;
            }
            if let Some(from) = before.map(|p| self.canon(&p)).filter(|p| p != to) {
                moved.push((from, to.clone(), *by));
            }
        }
        for (i, one) in moved.iter().enumerate() {
            if !moved[..i].contains(one) {
                self.dirty = true;
                self.note(DirectoryNote::Switched { from: one.0.clone(), to: one.1.clone(), by: one.2 });
            }
        }
    }

    /// 本輪看到的列寫上；沒看到的轉離線（時間只記轉離線那一次）
    fn write_rows(&mut self, obs: &[Observation], kept: &[Observation], bound: &[(PartnerId, u8)], now: u64) {
        for ((seen, got), (id, _)) in obs.iter().zip(kept).zip(bound) {
            // 只改名也要存：顯示名與現名寫在目錄檔裡（這裡比的是同一列前後有沒有變，不拿名字認人）
            let renamed = self.rows.get(id).is_some_and(|r| r.partner.display.to_string() != seen.name.text() || r.raw.to_string() != seen.name.text());
            let old = self.rows.get(id).map(|r| &r.partner);
            // 觀察沒帶的鍵保留原值；帶了但沒拿到就是沒有
            let session = if seen.session.is_some() { got.session.clone() } else { old.and_then(|p| p.session.clone()) };
            let process = if seen.process.is_some() { got.process } else { old.and_then(|p| p.process) };
            let terminal = if seen.terminal.is_some() { got.terminal.clone() } else { old.and_then(|p| p.terminal.clone()) };
            let partner = Partner { id: id.clone(), display: DisplayName::new(seen.name.text()), engine: seen.engine.clone(), presence: seen.presence, session, process, terminal };
            let unchanged = old.is_some_and(|p| (p.presence, &p.engine, &p.session, p.process, &p.terminal) == (partner.presence, &partner.engine, &partner.session, partner.process, &partner.terminal));
            if renamed || !unchanged {
                self.dirty = true;
            }
            self.rows.insert(id.clone(), Row { partner, raw: RawName::new(seen.name.text()) });
        }
        for (id, row) in self.rows.iter_mut() {
            if !bound.iter().any(|(b, _)| b == id) && !matches!(row.partner.presence, Presence::Offline { .. }) {
                row.partner.presence = Presence::Offline { last_seen: now };
                self.dirty = true;
            }
        }
    }

    /// 拿到對話的那一筆寫對話對應（舊對話仍指原位）。後台記得的只指後台那位；
    /// 指著本輪另一筆認走的那一位時不改寫（接替宣告例外：目前對話改指目標）
    fn map_sessions(&mut self, kept: &[Observation], bound: &[(PartnerId, u8)], taken: &HashSet<PartnerId>, now: u64) {
        for (got, (id, step)) in kept.iter().zip(bound) {
            let Some(session) = got.session.clone() else { continue };
            let owner = match self.stored(&session) {
                // 接替宣告把這個視窗改給目標：本機對話表這一段要當場改掉，不然下一輪照對話又綁回舊代號
                // （後台的判定來得比下一輪晚，而且本機對應指著舊代號時它也不改記）。這不是後台回話，不算同步過；
                // 暫時代號不進那張表，只丟掉舊的那一筆
                Some(former) if *step == BY_SUCCESSOR && former != *id => {
                    if id.is_temporary() {
                        self.store.forget(&session.to_string());
                    } else {
                        self.store.record_local(&session.to_string(), &id.to_string(), now);
                    }
                    id.clone()
                }
                Some(backend) => backend,
                None if *step != BY_SUCCESSOR && self.local(&session).is_some_and(|p| p != *id && taken.contains(&p)) => continue,
                None => id.clone(),
            };
            let before = self.sessions.insert(session, (owner.clone(), now));
            if before.map(|(p, _)| p) != Some(owner) {
                self.dirty = true;
            }
        }
    }

    /// 發代號當下能不能確定是新的一位：存檔完整、不是「第一次跑又還沒同步成功過」、沒有接替宣告在等這個視窗
    fn surely_new(&self, o: &Observation) -> bool {
        let first_run = self.loaded.directory_file_missing && self.store.backend_knew("").is_none();
        self.loaded.complete && !first_run && !self.successors.iter().any(|(key, _, _)| key_hits(key, o))
    }

    /// 新發的代號：記事件、判定是不是確定新的。沒拿到任何鍵的不記事件（每輪都會重發）
    fn report(&mut self, obs: &[Observation], kept: &[Observation], bound: &[(PartnerId, u8)], round: &Round) {
        let mut contested: HashSet<&PartnerId> = HashSet::new();
        for (i, (id, step)) in bound.iter().enumerate() {
            if *step != MINTED {
                continue;
            }
            if has_key(&kept[i]) {
                self.note(DirectoryNote::Minted(id.clone()));
                for (_, want) in round.lost.iter().filter(|(who, want)| *who == i && round.taken.contains(want)) {
                    if contested.insert(want) {
                        self.note(DirectoryNote::Contested(want.clone()));
                    }
                }
            }
            if has_key(&obs[i]) && self.surely_new(&obs[i]) {
                self.confirmed_new.insert(id.clone());
                self.dirty = true;
            }
        }
    }

    /// 本機的對話對應：太久沒看到、同一位超過段數上限、整份超過上限，都丟最舊的
    fn trim_sessions(&mut self, now: u64) {
        self.sessions.retain(|_, (_, at)| now.saturating_sub(*at) < KEEP_MS);
        let mut per: HashMap<PartnerId, Vec<(u64, String, SessionId)>> = HashMap::new();
        for (s, (p, at)) in &self.sessions {
            per.entry(self.canon(p)).or_default().push((*at, s.to_string(), s.clone()));
        }
        for (id, mut list) in per {
            let extra = list.len().saturating_sub(PER_PARTNER);
            if extra == 0 {
                continue;
            }
            list.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
            for (_, _, s) in list.drain(..extra) {
                self.sessions.remove(&s);
            }
            self.note(DirectoryNote::Dropped(id, extra));
        }
        let over = self.sessions.len().saturating_sub(MAX_SESSIONS);
        if over > 0 {
            let mut all: Vec<(u64, String, SessionId)> = self.sessions.iter().map(|(s, (_, at))| (*at, s.to_string(), s.clone())).collect();
            all.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
            for (_, _, s) in all.into_iter().take(over) {
                self.sessions.remove(&s);
            }
        }
    }

    /// 沒看到的列（`seen` 以外；在線的不清）：一把鍵都沒有、離線太久、或離線列超過上限（丟最舊）就拿掉，穩定鍵跟著拿掉
    fn trim_rows(&mut self, seen: &HashSet<PartnerId>, now: u64) {
        let working: HashSet<PartnerId> = self.workers.values().map(|p| self.canon(p)).collect();
        let mut gone: HashSet<PartnerId> = HashSet::new();
        let mut offline: Vec<(u64, String, PartnerId)> = Vec::new();
        for (id, row) in self.rows.iter().filter(|(id, _)| !seen.contains(*id)) {
            let p = &row.partner;
            let keyless = p.session.is_none() && p.process.is_none() && p.terminal.is_none() && !working.contains(id);
            let last = match p.presence {
                Presence::Offline { last_seen } => last_seen,
                _ => now,
            };
            if keyless || now.saturating_sub(last) >= KEEP_MS {
                gone.insert(id.clone());
            } else {
                offline.push((last, id.to_string(), id.clone()));
            }
        }
        offline.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
        let over = offline.len().saturating_sub(MAX_SESSIONS);
        gone.extend(offline.into_iter().take(over).map(|o| o.2));
        let orphaned: Vec<(Engine, String)> = self.workers.iter().filter(|(_, p)| gone.contains(&self.canon(p))).map(|(k, _)| k.clone()).collect();
        for key in orphaned {
            self.workers.remove(&key);
        }
        self.rows.retain(|id, _| !gone.contains(id));
        let rows = &self.rows;
        self.confirmed_new.retain(|id| rows.contains_key(id));
    }
}
