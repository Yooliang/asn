//! 目錄的寫入口：把一輪觀察綁到代號（#2479 C1b）。
//!
//! 絕不用名字、不用名單順序決勝。整批分輪，一步做完才做下一步，一個代號一輪最多給一筆；查到的代號先換成正名：
//! 0 接替宣告 → 1 對話（後台記的優先）→ 2 程序 → 3 終端（引擎相同）→ 4 引擎的穩定鍵 → 5 發暫時代號。
//! 認完由 `bind/settle.rs` 落地（含事件、對話與列的清理），最後在這裡清別名。這裡不讀寫任何檔。
//! 後台判定的寫入口與查詢在 `bind/verdict.rs`。
mod notes;
mod settle;
#[cfg(test)]
mod tests;
mod verdict;

pub use notes::{DirectoryNote, SuccessorKey};
// 還沒人呼叫：接上之後拿掉這一行
#[allow(unused_imports)]
pub use verdict::Declared;

use super::directory::{same_proc_ref, PartnerDirectory, Row, State, PROC_TOLERANCE_MS};
use super::id::{PartnerId, SessionId};
use super::record::{Observation, ProcRef};
use crate::bridge::core::DirectoryToken;
use crate::bridge::roster::valid_session_id;
use std::collections::{HashMap, HashSet};
use std::sync::RwLockWriteGuard;

const MAX_NOTES: usize = 200;
// 認人的步驟
const BY_SUCCESSOR: u8 = 0;
const BY_SESSION: u8 = 1;
const BY_PROCESS: u8 = 2;
const BY_TERMINAL: u8 = 3;
const BY_WORKER: u8 = 4;
const MINTED: u8 = 5;

/// 撞同一位時比的五項：引擎, 程序, 終端, 對話, 穩定鍵
type OrderKey = (String, Option<(u32, u64)>, Option<String>, Option<String>, Option<String>);

/// 認完之後落地、記事件、清對話與列（實作在 `bind/settle.rs`）
trait Settle {
    fn settle(&mut self, obs: &[Observation], bound: &[(PartnerId, u8)], round: &Round, now: u64);
}

/// 一輪認人的進度
struct Round {
    /// 第 i 筆觀察綁到誰、在哪一步
    bound: Vec<Option<(PartnerId, u8)>>,
    taken: HashSet<PartnerId>,
    /// 認到了但沒拿到：（第幾筆, 想拿的代號）
    lost: Vec<(usize, PartnerId)>,
}

impl Round {
    /// 還沒認到人的那幾筆
    fn open(&self) -> impl Iterator<Item = usize> + '_ {
        (0..self.bound.len()).filter(|&i| self.bound[i].is_none())
    }

    fn bind(&mut self, i: usize, id: PartnerId, step: u8) {
        self.taken.insert(id.clone());
        self.bound[i] = Some((id, step));
    }

    /// 一步的結果：贏家綁上，沒拿到的記下來
    fn award(&mut self, step: u8, claims: Vec<(usize, PartnerId)>, winners: HashMap<PartnerId, usize>) {
        self.lost.extend(claims.into_iter().filter(|(i, want)| winners.get(want) != Some(i)));
        for (want, i) in winners {
            self.bind(i, want, step);
        }
    }
}

impl PartnerDirectory {
    /// 拿狀態寫鎖並比世代：比對和之後的寫入在同一把鎖裡。過期回 None（記一筆事件，什麼都不改）
    fn current(&self, gen: u64) -> Option<RwLockWriteGuard<'_, State>> {
        let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
        if state.generation != gen {
            state.note(DirectoryNote::StaleWrite);
            return None;
        }
        Some(state)
    }

    /// 寫進一輪觀察（整份名單）。回傳第 i 個＝第 i 筆綁到的代號；世代過期、或本世代還沒 `load` 回 None
    pub fn ingest(&self, _token: &DirectoryToken, gen: u64, obs: Vec<Observation>, now: u64) -> Option<Vec<PartnerId>> {
        let mut state = self.current(gen)?;
        // 先讀再寫：沒讀過就寫，存檔裡認得的夥伴會被當成新的
        state.disk.as_ref()?;
        Some(state.bind_round(obs, now))
    }

    /// 宣告「這個視窗接替那一位」：一次性，`expires_at` 之前有效；同一個鍵再宣告以後面的為準。世代過期回 false
    pub fn expect_successor(&self, _token: &DirectoryToken, gen: u64, key: SuccessorKey, partner: PartnerId, expires_at: u64) -> bool {
        let Some(mut state) = self.current(gen) else { return false };
        state.successors.retain(|(k, _, _)| *k != key);
        state.successors.push((key, partner, expires_at));
        true
    }

    /// 取走累積的事件
    pub fn take_notes(&self, _token: &DirectoryToken) -> Vec<DirectoryNote> {
        self.state.write().unwrap_or_else(|e| e.into_inner()).notes.drain(..).collect()
    }
}

/// 前處理：程序編號 0、空的鍵、格式不對的對話編號都當沒有
fn usable(o: &mut Observation) {
    o.process = o.process.filter(|p| p.0 != 0);
    o.terminal = o.terminal.take().filter(|t| !t.0.is_empty());
    o.session = o.session.take().filter(|s| valid_session_id(&s.to_string()));
    o.worker_id = o.worker_id.take().filter(|w| !w.is_empty());
}

fn order_key(o: &Observation) -> OrderKey {
    let terminal = o.terminal.as_ref().map(|t| t.0.clone());
    let session = o.session.as_ref().map(|s| s.to_string());
    (o.engine.0.clone(), o.process.map(|p| (p.0, p.1)), terminal, session, o.worker_id.clone())
}

fn key_hits(key: &SuccessorKey, o: &Observation) -> bool {
    match key {
        SuccessorKey::Terminal(t) => o.terminal.as_ref() == Some(t),
        SuccessorKey::Process(p) => o.process.is_some_and(|q| same_proc_ref(q, *p, PROC_TOLERANCE_MS)),
    }
}

/// 終端相同而且引擎相同
fn terminal_hits(row: &Row, o: &Observation) -> bool {
    o.terminal.is_some() && row.partner.terminal == o.terminal && row.partner.engine == o.engine
}

impl State {
    /// 記事件：滿了丟最舊；連續的過期寫入只留一筆
    fn note(&mut self, note: DirectoryNote) {
        if note == DirectoryNote::StaleWrite && self.notes.back() == Some(&note) {
            return;
        }
        self.notes.push_back(note);
        while self.notes.len() > MAX_NOTES {
            self.notes.pop_front();
        }
    }

    fn alias(&mut self, old: &PartnerId, new: &PartnerId) {
        self.set_alias(old, new);
        self.dirty = true;
        self.note(DirectoryNote::Aliased { old: old.clone(), new: new.clone() });
    }

    fn bind_round(&mut self, mut obs: Vec<Observation>, now: u64) -> Vec<PartnerId> {
        obs.iter_mut().for_each(usable);
        self.successors.retain(|(_, _, until)| now < *until);
        let mut round = Round { bound: vec![None; obs.len()], taken: HashSet::new(), lost: Vec::new() };
        self.step_successor(&obs, &mut round);
        self.step_session(&obs, &mut round);
        for step in [BY_PROCESS, BY_TERMINAL, BY_WORKER] {
            self.step_key(step, &obs, &mut round);
        }
        let rest: Vec<usize> = round.open().collect();
        for i in rest {
            let id = self.mint(&round.taken);
            round.bind(i, id, MINTED);
        }
        let bound: Vec<(PartnerId, u8)> = std::mem::take(&mut round.bound).into_iter().flatten().collect();
        self.settle(&obs, &bound, &round, now);
        self.trim_aliases();
        bound.into_iter().map(|(id, _)| id).collect()
    }

    /// 後台記得這段對話是誰的
    fn stored(&self, s: &SessionId) -> Option<PartnerId> {
        let id = self.store.get(&s.to_string())?.parse::<PartnerId>().ok()?;
        Some(self.canon(&id))
    }

    /// 本機記得這段對話是誰的
    fn local(&self, s: &SessionId) -> Option<PartnerId> {
        self.sessions.get(s).map(|(p, _)| self.canon(p))
    }

    /// 步驟 1 認到誰：後台記的優先，沒有才看本機
    fn session_owner(&self, s: &SessionId) -> Option<PartnerId> {
        self.stored(s).or_else(|| self.local(s))
    }

    fn worker_owner(&self, o: &Observation) -> Option<PartnerId> {
        let key = (o.engine.clone(), o.worker_id.clone()?);
        self.workers.get(&key).map(|p| self.canon(p))
    }

    /// 正名是 `id` 的每一列（剛記別名、還沒搬列時會超過一列）
    fn rows_of<'a>(&'a self, id: &'a PartnerId) -> impl Iterator<Item = &'a Row> + 'a {
        self.rows.iter().filter(move |(k, _)| self.canon(k) == *id).map(|(_, r)| r)
    }

    /// 這一位記著的程序是不是 `p`
    fn runs(&self, id: &PartnerId, p: ProcRef) -> bool {
        self.rows_of(id).any(|r| r.partner.process.is_some_and(|q| same_proc_ref(q, p, PROC_TOLERANCE_MS)))
    }

    /// 步驟 2～4 認到誰（本輪已經給出去的不算）。程序有兩列符合時取時間最近的
    fn key_owner(&self, step: u8, o: &Observation, taken: &HashSet<PartnerId>) -> Option<PartnerId> {
        if step == BY_WORKER {
            return self.worker_owner(o).filter(|id| !taken.contains(id));
        }
        let hits = self.rows.iter().filter_map(|(k, r)| {
            let gap = if step == BY_PROCESS {
                let (a, b) = (r.partner.process?, o.process?);
                same_proc_ref(a, b, PROC_TOLERANCE_MS).then(|| a.1.abs_diff(b.1))?
            } else {
                terminal_hits(r, o).then_some(0)?
            };
            let id = self.canon(k);
            (!taken.contains(&id)).then(|| (gap, id.to_string(), id))
        });
        hits.min_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1))).map(|hit| hit.2)
    }

    /// 這筆觀察能不能依步驟 1～4 認到 `id`
    fn recognizes(&self, o: &Observation, id: &PartnerId) -> bool {
        o.session.as_ref().and_then(|s| self.session_owner(s)).as_ref() == Some(id)
            || o.process.is_some_and(|p| self.runs(id, p))
            || self.rows_of(id).any(|r| terminal_hits(r, o))
            || self.worker_owner(o).as_ref() == Some(id)
    }

    /// 除了第 `me` 筆，還有沒有沒認到人的觀察認得出 `id`
    fn others_know(&self, obs: &[Observation], round: &Round, me: usize, id: &PartnerId) -> bool {
        round.open().filter(|&j| j != me).any(|j| self.recognizes(&obs[j], id))
    }

    /// 撞同一位時的先後（小的贏）：上輪程序相同的在前，再比五項；全同照輸入順序
    fn rank(&self, o: &Observation, want: &PartnerId) -> (bool, OrderKey) {
        (!o.process.is_some_and(|p| self.runs(want, p)), order_key(o))
    }

    fn winners(&self, obs: &[Observation], claims: &[(usize, PartnerId)]) -> HashMap<PartnerId, usize> {
        let mut best: HashMap<PartnerId, usize> = HashMap::new();
        for (i, want) in claims {
            let beaten = best.get(want).is_some_and(|&j| self.rank(&obs[j], want) <= self.rank(&obs[*i], want));
            if !beaten {
                best.insert(want.clone(), *i);
            }
        }
        best
    }

    /// 步驟 0：宣告的鍵對上，而且本輪沒有別筆認得出目標才採用；否則留到過期
    fn step_successor(&mut self, obs: &[Observation], round: &mut Round) {
        for entry in std::mem::take(&mut self.successors) {
            let heir = self.canon(&entry.1);
            let hit = round.open().filter(|&i| key_hits(&entry.0, &obs[i])).min_by_key(|&i| self.rank(&obs[i], &heir));
            match hit {
                Some(i) if !round.taken.contains(&heir) && !self.others_know(obs, round, i, &heir) => {
                    // 這個視窗原本是哪一位：記著它程序的那一列，沒有才依序看它這段對話、終端（引擎相同）、引擎的穩定鍵。
                    // 只有暫時代號、而且沒有別的視窗認得它，才整位併過去；後台給的代號只改綁
                    let former = self
                        .key_owner(BY_PROCESS, &obs[i], &HashSet::new())
                        .or_else(|| obs[i].session.as_ref().and_then(|s| self.session_owner(s)))
                        .or_else(|| self.key_owner(BY_TERMINAL, &obs[i], &HashSet::new()))
                        .or_else(|| self.key_owner(BY_WORKER, &obs[i], &HashSet::new()))
                        .filter(|old| *old != heir && old.is_temporary())
                        .filter(|old| !round.taken.contains(old) && !self.others_know(obs, &*round, i, old));
                    if let Some(old) = former {
                        self.alias(&old, &heir);
                    }
                    // 指定的接班目標算判定過：重讀存檔時它的對話不讓給舊紀錄
                    self.set_alias(&heir, &heir);
                    round.bind(i, heir, BY_SUCCESSOR);
                }
                _ => self.successors.push(entry),
            }
        }
    }

    fn session_claims(&self, obs: &[Observation], round: &Round) -> Vec<(usize, PartnerId)> {
        round.open().filter_map(|i| Some((i, self.session_owner(obs[i].session.as_ref()?)?))).collect()
    }

    /// 後台和本機記的不是同一位、本機那位是暫時代號、本輪沒有別筆依步驟 1 認它：併到後台那位。
    /// 整批的候選先算完才記別名
    fn promote(&mut self, obs: &[Observation], round: &Round) {
        let wanted = self.session_claims(obs, round);
        let mut up: Vec<(OrderKey, PartnerId, PartnerId)> = Vec::new();
        for i in round.open() {
            let Some(s) = obs[i].session.as_ref() else { continue };
            let (Some(real), Some(local)) = (self.stored(s), self.local(s)) else { continue };
            let claimed = round.taken.contains(&local) || wanted.iter().any(|(j, p)| *j != i && *p == local);
            if real != local && local.is_temporary() && !claimed {
                up.push((order_key(&obs[i]), local, real));
            }
        }
        // 同一個暫時代號有兩個去處時，照五項排序取前面那個
        up.sort_by(|a, b| a.0.cmp(&b.0));
        for (_, old, new) in up {
            let new = self.canon(&new);
            if self.canon(&old) == old && old != new {
                self.alias(&old, &new);
            }
        }
    }

    /// 步驟 1。原程序保留：某一位記著的程序本輪還在時，別的觀察不能只憑對話拿走它，
    /// 除非那個程序的觀察在這一步贏得另一位。一直套到結果不再變
    fn step_session(&mut self, obs: &[Observation], round: &mut Round) {
        self.promote(obs, round);
        let mut claims = self.session_claims(obs, round);
        claims.retain(|(_, want)| !round.taken.contains(want));
        let owners: HashMap<PartnerId, Vec<usize>> = claims
            .iter()
            .map(|(_, p)| (p.clone(), (0..obs.len()).filter(|&k| obs[k].process.is_some_and(|q| self.runs(p, q))).collect::<Vec<usize>>()))
            .collect();
        let mut reserved: HashSet<PartnerId> = HashSet::new();
        let winners = loop {
            let allowed: Vec<(usize, PartnerId)> = claims.iter().filter(|(i, p)| !reserved.contains(p) || owners[p].contains(i)).cloned().collect();
            let winners = self.winners(obs, &allowed);
            let blocked: Vec<PartnerId> = winners
                .iter()
                .filter(|(want, i)| {
                    let own = &owners[*want];
                    !own.is_empty() && !own.contains(i) && !winners.iter().any(|(other, k)| other != *want && own.contains(k))
                })
                .map(|(want, _)| want.clone())
                .collect();
            if blocked.is_empty() {
                break winners;
            }
            reserved.extend(blocked);
        };
        round.award(BY_SESSION, claims, winners);
    }

    fn step_key(&self, step: u8, obs: &[Observation], round: &mut Round) {
        let claims: Vec<(usize, PartnerId)> = round.open().filter_map(|i| Some((i, self.key_owner(step, &obs[i], &round.taken)?))).collect();
        let winners = self.winners(obs, &claims);
        round.award(step, claims, winners);
    }

    /// 這個代號目錄裡已經用到了
    fn knows(&self, id: &PartnerId) -> bool {
        self.rows.contains_key(id) || self.aliases().contains_key(id) || self.sessions.values().any(|(p, _)| p == id) || self.workers.values().any(|p| p == id)
    }

    /// 發一個沒用過的暫時代號
    fn mint(&self, taken: &HashSet<PartnerId>) -> PartnerId {
        loop {
            let mut raw = [0u8; 10];
            getrandom::fill(&mut raw).expect("系統亂數不可用");
            let hex: String = raw.iter().map(|b| format!("{b:02x}")).collect();
            match format!("t_{hex}").parse::<PartnerId>() {
                Ok(id) if !taken.contains(&id) && !self.knows(&id) => return id,
                _ => {}
            }
        }
    }

    /// 別名清理：走到底的正名在列、本機對話、後台記的對話都找不到才刪（整批算好再刪）
    fn trim_aliases(&mut self) {
        let mut alive: HashSet<PartnerId> = self.rows.keys().map(|k| self.canon(k)).collect();
        alive.extend(self.sessions.values().map(|(p, _)| self.canon(p)));
        // 後台記的可能還是舊代號：走到同一個正名的每個代號都問
        let recorded = |end: &PartnerId| {
            let mut ids = self.aliases().keys().filter(|k| self.canon(k) == *end).chain(std::iter::once(end));
            ids.any(|k| !self.store.sessions_of(&k.to_string()).is_empty())
        };
        let dead: Vec<PartnerId> = self
            .aliases()
            .keys()
            .filter(|old| {
                let end = self.canon(old);
                !alive.contains(&end) && !recorded(&end)
            })
            .cloned()
            .collect();
        if !dead.is_empty() {
            self.dirty = true;
        }
        self.prune_aliases(&dead);
    }
}
