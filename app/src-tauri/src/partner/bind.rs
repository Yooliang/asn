//! 目錄的寫入口：把一輪觀察綁到代號（#2479 C1b）。
//!
//! 絕不用名字、不用名單順序決勝。整批分輪，一步做完才做下一步，一個代號一輪最多給一筆：
//! 0 接替宣告 → 1 對話 → 2 程序 → 3 終端（引擎相同）→ 4 引擎的穩定鍵 → 5 發新代號。
//! 認完由 `bind/settle.rs` 落地（含事件、對話與列的清理）。這裡不讀寫任何檔。
mod notes;
mod settle;
#[cfg(test)]
mod tests;

pub use super::claim::Claimed;
pub use notes::{DirectoryNote, SuccessorKey};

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

/// `inherit` 的結果
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Inherited {
    /// 記下了（已經記在這一位名下的也算）
    Done,
    /// 存檔還沒讀成：什麼都沒寫，呼叫端下一輪再交
    NotReady,
    /// 不寫：世代過期、對話編號格式不對，或這段對話已經記在別位名下
    Refused,
}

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
    pub(super) fn current(&self, gen: u64) -> Option<RwLockWriteGuard<'_, State>> {
        let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
        if state.generation != gen {
            state.note(DirectoryNote::StaleWrite);
            return None;
        }
        Some(state)
    }

    /// 寫進一輪觀察（整份名單）。回傳第 i 個＝第 i 筆綁到的代號。
    /// 世代過期、或存檔還沒讀成回 None（先發了新代號再讀到舊檔，同一位就換號了）
    pub fn ingest(&self, _token: &DirectoryToken, gen: u64, obs: Vec<Observation>, now: u64) -> Option<Vec<PartnerId>> {
        let mut state = self.current(gen)?;
        if !state.loaded() {
            return None;
        }
        Some(state.bind_round(obs, now))
    }

    /// 宣告「這個視窗接替那一位」：一次性，`expires_at` 之前有效；同一個鍵再宣告以後面的為準。世代過期回 false
    pub fn expect_successor(&self, _token: &DirectoryToken, gen: u64, key: SuccessorKey, partner: PartnerId, expires_at: u64) -> bool {
        let Some(mut state) = self.current(gen) else { return false };
        state.successors.retain(|(k, _, _)| *k != key);
        state.successors.push((key, partner, expires_at));
        true
    }

    /// 後台收下了這幾位。世代過期回 false
    pub fn confirm(&self, _token: &DirectoryToken, gen: u64, ids: &[PartnerId]) -> bool {
        let Some(mut state) = self.current(gen) else { return false };
        for id in ids {
            if state.confirmed.insert(id.clone()) {
                state.dirty = true;
            }
        }
        true
    }

    /// 後台名冊說這段對話屬於代號 `id` 那一位（喚醒目錄沒有列的離線夥伴時，開窗前先記，#2706）：記成這一位的對話、標成後台收下過，
    /// 新視窗帶著這段對話出現時，認人第 1 步就認回同一位，不會另發代號。代號來自後台對本節點、同租戶的名冊，不是拿名字猜的。
    /// 這段對話已經記在別位名下（對話對應或別位的列）一律不寫，絕不把別人的對話改掛過來。
    /// 存檔沒讀成回 `NotReady`（呼叫端下一輪再交）；世代過期、對話編號格式不對、記在別位名下回 `Refused`
    pub fn inherit(&self, _token: &DirectoryToken, gen: u64, session: &SessionId, id: &PartnerId, now: u64) -> Inherited {
        let Some(mut state) = self.current(gen) else { return Inherited::Refused };
        if !state.loaded() {
            return Inherited::NotReady;
        }
        if !valid_session_id(&session.to_string()) || state.holders_of(session).iter().any(|holder| holder != id) {
            state.note(DirectoryNote::InheritRefused(id.clone()));
            return Inherited::Refused;
        }
        let before = state.sessions.insert(session.clone(), (id.clone(), now));
        let newly_confirmed = state.confirmed.insert(id.clone());
        if newly_confirmed || before.map(|(holder, _)| holder).as_ref() != Some(id) {
            state.dirty = true;
            state.note(DirectoryNote::Inherited(id.clone()));
        }
        Inherited::Done
    }

    /// 後台說 `from` 這個編號併進 `to` 了（指定接班）：`from` 的列、對話、穩定鍵全部改掛 `to`。
    /// 世代過期或存檔沒讀成回 false
    pub fn rekey(&self, _token: &DirectoryToken, gen: u64, from: &PartnerId, to: &PartnerId) -> bool {
        let Some(mut state) = self.current(gen) else { return false };
        if !state.loaded() {
            return false;
        }
        state.rekey(from, to);
        true
    }

    /// 後台不收這個編號（屬於別台）：這一位換一個新代號。回新的；世代過期、存檔沒讀成、目錄裡沒有這一位回 None。
    /// 新代號也是本機發的暫時編號：登記成待編號、換一把新的要號鍵（不重用舊鍵），之後向後台要正式編號（#2903）
    pub fn reissue(&self, _token: &DirectoryToken, gen: u64, from: &PartnerId) -> Option<PartnerId> {
        let mut state = self.current(gen)?;
        if !state.loaded() || !state.knows(from) {
            return None;
        }
        let to = state.mint(&HashSet::new());
        state.rekey(from, &to);
        state.register_claim(&to);
        Some(to)
    }

    /// 後台給了暫時編號 `temp` 的正式編號 `real`（#2903）：整列換成 `real`（換號與後台併號同一支 `rekey`）。結果見 [`Claimed`]
    pub fn claimed(&self, _token: &DirectoryToken, gen: u64, temp: &PartnerId, real: &PartnerId) -> Claimed {
        let Some(mut state) = self.current(gen) else { return Claimed::NotReady };
        if !state.loaded() {
            return Claimed::NotReady;
        }
        state.settle_claim(temp, real)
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

/// 這筆觀察有沒有任何一把下一輪還認得出同一位的鍵：照目錄認人時的標準（`usable` 之後）算，
/// 「下一輪就換號、不回報後台」的判斷與目錄認人只有這一份
pub fn has_usable_key(o: &Observation) -> bool {
    let mut cleaned = o.clone();
    usable(&mut cleaned);
    cleaned.has_key()
}

/// log 裡四把鍵的英文標籤（診斷 log 一律用這一份，bridge.log 才對照得起來）
pub const KEY_SESSION: &str = "session";
pub const KEY_PROCESS: &str = "process";
pub const KEY_TERMINAL: &str = "terminal";
pub const KEY_WORKER: &str = "worker_id";
/// 一把都沒有時 log 寫的值
pub const KEYS_NONE: &str = "none";

/// 四把鍵（對話、程序、終端、固定編號）有哪幾把，寫成 log 用的字串；一把都沒有寫 `none`
pub fn key_labels(session: bool, process: bool, terminal: bool, worker: bool) -> String {
    let all = [(session, KEY_SESSION), (process, KEY_PROCESS), (terminal, KEY_TERMINAL), (worker, KEY_WORKER)];
    let keys: Vec<&str> = all.into_iter().filter(|(on, _)| *on).map(|(_, label)| label).collect();
    if keys.is_empty() { KEYS_NONE.to_string() } else { keys.join(",") }
}

/// 這筆觀察（`usable` 之後）帶著哪幾把可認的鍵（給 log 看的英文名；沒有就是 `none`）
pub fn present_keys(o: &Observation) -> String {
    let mut cleaned = o.clone();
    usable(&mut cleaned);
    key_labels(cleaned.session.is_some(), cleaned.process.is_some(), cleaned.terminal.is_some(), cleaned.worker_id.is_some())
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
        bound.into_iter().map(|(id, _)| id).collect()
    }

    /// `from` 名下的東西全部改掛 `to`；`to` 原本的列讓給 `from` 的（那一列才是現在這個視窗）
    pub(super) fn rekey(&mut self, from: &PartnerId, to: &PartnerId) {
        if from == to || !self.knows(from) {
            return;
        }
        // 待編號的登記不跟著走：`from` 沒了；`to` 那一列被 `from` 的取代（#2903）
        self.claims.remove(from);
        self.claims.remove(to);
        if let Some(mut row) = self.rows.remove(from) {
            row.partner.id = to.clone();
            self.rows.insert(to.clone(), row);
        }
        for (owner, _) in self.sessions.values_mut().filter(|(p, _)| p == from) {
            *owner = to.clone();
        }
        for owner in self.workers.values_mut().filter(|p| *p == from) {
            *owner = to.clone();
        }
        for (_, heir, _) in self.successors.iter_mut().filter(|(_, p, _)| p == from) {
            *heir = to.clone();
        }
        self.confirmed.remove(from);
        self.moved.remove(to);
        self.moved.insert(from.clone(), to.clone());
        self.dirty = true;
        self.note(DirectoryNote::Rekeyed { from: from.clone(), to: to.clone() });
    }

    /// 步驟 1 認到誰：這段對話記在誰名下
    fn session_owner(&self, s: &SessionId) -> Option<PartnerId> {
        self.sessions.get(s).map(|(p, _)| p.clone())
    }

    fn worker_owner(&self, o: &Observation) -> Option<PartnerId> {
        let key = (o.engine.clone(), o.worker_id.clone()?);
        self.workers.get(&key).cloned()
    }

    /// 這一位記著的程序是不是 `p`
    fn runs(&self, id: &PartnerId, p: ProcRef) -> bool {
        self.rows.get(id).and_then(|r| r.partner.process).is_some_and(|q| same_proc_ref(q, p, PROC_TOLERANCE_MS))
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
            (!taken.contains(k)).then(|| (gap, k.to_string(), k.clone()))
        });
        hits.min_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1))).map(|hit| hit.2)
    }

    /// 這筆觀察能不能依步驟 1～4 認到 `id`
    fn recognizes(&self, o: &Observation, id: &PartnerId) -> bool {
        o.session.as_ref().and_then(|s| self.session_owner(s)).as_ref() == Some(id)
            || o.process.is_some_and(|p| self.runs(id, p))
            || self.rows.get(id).is_some_and(|r| terminal_hits(r, o))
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
            let heir = entry.1.clone();
            let hit = round.open().filter(|&i| key_hits(&entry.0, &obs[i])).min_by_key(|&i| self.rank(&obs[i], &heir));
            match hit {
                // 這個視窗原本是另一位的話只改綁它的鍵，兩位不合併
                Some(i) if !round.taken.contains(&heir) && !self.others_know(obs, round, i, &heir) => {
                    round.bind(i, heir, BY_SUCCESSOR);
                }
                _ => self.successors.push(entry),
            }
        }
    }

    fn session_claims(&self, obs: &[Observation], round: &Round) -> Vec<(usize, PartnerId)> {
        round.open().filter_map(|i| Some((i, self.session_owner(obs[i].session.as_ref()?)?))).collect()
    }

    /// 步驟 1。原程序保留：某一位記著的程序本輪還在時，別的觀察不能只憑對話拿走它，
    /// 除非那個程序的觀察在這一步贏得另一位。一直套到結果不再變
    fn step_session(&mut self, obs: &[Observation], round: &mut Round) {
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
    pub(super) fn knows(&self, id: &PartnerId) -> bool {
        self.rows.contains_key(id) || self.sessions.values().any(|(p, _)| p == id) || self.workers.values().any(|p| p == id)
    }

    /// 發一個沒用過的新代號
    fn mint(&self, taken: &HashSet<PartnerId>) -> PartnerId {
        loop {
            let id = PartnerId::random();
            if !taken.contains(&id) && !self.knows(&id) {
                return id;
            }
        }
    }
}
