//! 目錄的第二個寫入口：套用後台的判定（#2479 C1c），以及送同步之前要問的兩個查詢。不讀寫任何檔。
//!
//! 一筆判定是（送去的代號, 後台給的代號）。整批照套用前的狀態算完，再一次套上；不比名字。
//! 掛在 `bind` 底下是因為要走同一支比世代、記事件、記別名。
use super::{DirectoryNote, SuccessorKey, PROC_TOLERANCE_MS};
use crate::bridge::core::DirectoryToken;
use crate::partner::directory::{same_proc_ref, PartnerDirectory, Row, State};
use crate::partner::id::{PartnerId, SessionId};
use crate::partner::record::{Engine, Partner, Presence};

/// 送後台同步之前，這一位要怎麼宣告
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Declared {
    /// 有接替宣告在等這個視窗：這一輪先不送
    Hold,
    /// 後台給過代號：宣告這個代號
    Known(PartnerId),
    /// 確定是新的一位：後台不得照名字認
    New,
    /// 不知道：交給後台判
    Unknown,
}

/// 一筆採用的判定要做什麼（照套用前的狀態算好）
struct Move {
    from: PartnerId,
    to: PartnerId,
    /// 整位併過去：記全域別名。否則只改綁這個視窗
    merge: bool,
    /// 要改記到 `to` 名下的目前對話
    session: Option<SessionId>,
}

/// 這一列的終端或程序是不是宣告要認的那個
fn row_hits(key: &SuccessorKey, p: &Partner) -> bool {
    match key {
        SuccessorKey::Terminal(t) => p.terminal.as_ref() == Some(t),
        SuccessorKey::Process(q) => p.process.is_some_and(|r| same_proc_ref(r, *q, PROC_TOLERANCE_MS)),
    }
}

impl PartnerDirectory {
    /// 套用後台的判定（整批；空批次也算同步成功一次）。
    /// 回傳第 i 個＝第 i 筆套完後那個視窗的代號（不採用的回原代號）；世代過期、或本世代還沒 `load` 回 None
    pub fn apply_backend(&self, _token: &DirectoryToken, gen: u64, verdicts: &[(PartnerId, PartnerId)], now: u64) -> Option<Vec<PartnerId>> {
        let mut state = self.current(gen)?;
        state.disk.as_ref()?;
        Some(state.judge(verdicts, now))
    }

    /// 這一位要怎麼向後台宣告。純讀，不寫目錄；`now` 只用來判接替期限
    pub fn declared(&self, id: &PartnerId, now: u64) -> Declared {
        let state = self.read();
        let id = state.canon(id);
        let waiting = state.rows.get(&id).is_some_and(|row| state.successors.iter().any(|(key, _, until)| now < *until && row_hits(key, &row.partner)));
        if waiting {
            Declared::Hold
        } else if !id.is_temporary() {
            Declared::Known(id)
        } else if state.confirmed_new.contains(&id) {
            Declared::New
        } else {
            Declared::Unknown
        }
    }

    /// 後台是不是認得過這段對話；沒辦法判斷回 None
    pub fn backend_knew(&self, s: &SessionId) -> Option<bool> {
        self.read().store.backend_knew(&s.to_string())
    }
}

impl State {
    fn judge(&mut self, verdicts: &[(PartnerId, PartnerId)], now: u64) -> Vec<PartnerId> {
        // 後台回過話了：之後「沒記著這段對話」才算數
        self.store.mark_synced();
        // 每一筆指的是哪一列（正名）；同一列的兩筆算同一個來源
        let from: Vec<PartnerId> = verdicts.iter().map(|(h, _)| self.canon(h)).collect();
        let accepted = self.accept(verdicts, &from);
        let moves: Vec<Move> = accepted
            .iter()
            .map(|&i| {
                let incoming = accepted.iter().any(|&j| from[j] != from[i] && verdicts[j].1 == from[i]);
                self.plan(from[i].clone(), verdicts[i].1.clone(), incoming)
            })
            .collect();
        let mut result: Vec<PartnerId> = Vec::new();
        for (i, (sent, given)) in verdicts.iter().enumerate() {
            if accepted.contains(&i) {
                result.push(given.clone());
                continue;
            }
            result.push(sent.clone());
            let note = DirectoryNote::VerdictIgnored(sent.clone(), given.clone());
            // 後台每輪都可能給同一筆：還沒被取走就不重複記
            if !self.notes.contains(&note) {
                self.note(note);
            }
        }
        self.carry_out(moves, now);
        result
    }

    /// 這個代號現在有在線或待確認的列
    fn on_screen(&self, id: &PartnerId) -> bool {
        self.rows.get(id).is_some_and(|r| !matches!(r.partner.presence, Presence::Offline { .. }))
    }

    /// 哪幾筆判定採用（回索引）。後台給的代號不先換正名
    fn accept(&self, verdicts: &[(PartnerId, PartnerId)], from: &[PartnerId]) -> Vec<usize> {
        let mut accepted: Vec<usize> = (0..verdicts.len())
            .filter(|&i| {
                let to = &verdicts[i].1;
                !to.is_temporary()
                    && self.on_screen(&from[i])
                    && from.iter().filter(|f| **f == from[i]).count() == 1
                    && verdicts.iter().filter(|v| v.1 == *to).count() == 1
            })
            .collect();
        // 目標正被一個在線、而且不會被移走的列拿著：不採用。剔掉一筆會讓別筆跟著不成立，算到不再變
        loop {
            let blocked = accepted.iter().position(|&i| {
                let to = &verdicts[i].1;
                from[i] != *to && self.on_screen(to) && !accepted.iter().any(|&j| from[j] == *to && verdicts[j].1 != *to)
            });
            let Some(at) = blocked else { break };
            accepted.remove(at);
        }
        accepted
    }

    /// 這一列一把鍵都沒有（對話、程序、終端、穩定鍵）
    fn keyless(&self, id: &PartnerId) -> bool {
        let bare = self.rows.get(id).is_some_and(|r| r.partner.session.is_none() && r.partner.process.is_none() && r.partner.terminal.is_none());
        bare && !self.workers.values().any(|w| self.canon(w) == *id)
    }

    /// 這一位除了 `current` 這段，本機或後台是不是還記著別段
    fn has_other_session(&self, id: &PartnerId, current: Option<&SessionId>) -> bool {
        let here = current.map(|s| s.to_string());
        let local = self.sessions.iter().any(|(s, (p, _))| Some(s) != current && self.canon(p) == *id);
        // 後台記的可能還是舊代號：走到同一個正名的每個代號都問
        let mut ids = self.aliases().keys().filter(|k| self.canon(k) == *id).chain(std::iter::once(id));
        local || ids.any(|k| self.store.sessions_of(&k.to_string()).iter().any(|s| Some(*s) != here.as_deref()))
    }

    /// 照套用前的狀態算一筆採用的判定。`incoming`：同一批有別的列要搬進 `from`
    fn plan(&self, from: PartnerId, to: PartnerId, incoming: bool) -> Move {
        let current = self.rows.get(&from).and_then(|r| r.partner.session.clone());
        // 暫時代號整位升級（沒有鍵的列每輪重發，記別名只會越積越多）。
        // 後台給過的代號：套完後沒有在線列是它、也沒有別段對話，才算整位併過去
        let whole = if from.is_temporary() { !self.keyless(&from) } else { !incoming && !self.has_other_session(&from, current.as_ref()) };
        let merge = from != to && whole;
        // 同一段對話開在兩個視窗時，只有記在這一位名下的那個能改它的歸屬
        let session = current.filter(|s| self.local(s).as_ref() == Some(&from));
        Move { from, to, merge, session }
    }

    /// 一次套上：來源列先全部拿出再放回，兩位互換才不會互相蓋掉
    fn carry_out(&mut self, moves: Vec<Move>, now: u64) {
        // 穩定鍵要改指誰，照套用前的別名算
        let rekeyed: Vec<((Engine, String), PartnerId)> = self
            .workers
            .iter()
            .filter_map(|(key, owner)| {
                let owner = self.canon(owner);
                let hit = moves.iter().find(|m| m.from == owner && m.to != owner)?;
                Some((key.clone(), hit.to.clone()))
            })
            .collect();
        let mut lifted: Vec<Row> = Vec::new();
        for m in moves.iter().filter(|m| m.from != m.to) {
            if let Some(mut row) = self.rows.remove(&m.from) {
                row.partner.id = m.to.clone();
                lifted.push(row);
                self.dirty = true;
            }
        }
        // 後台給的代號是別名來源＝後台認定它是獨立的一位：先拿掉它的出邊
        for m in &moves {
            if self.aliases().contains_key(&m.to) {
                self.set_alias(&m.to, &m.to);
                self.dirty = true;
            }
        }
        for m in moves.iter().filter(|m| m.merge) {
            self.alias(&m.from, &m.to);
        }
        // 目標原本的離線列被蓋過，它的對話對應照舊
        for row in lifted {
            self.rows.insert(row.partner.id.clone(), row);
        }
        self.workers.extend(rekeyed);
        for m in moves {
            let Some(session) = m.session else { continue };
            // 兩份一起改：後台記的那一份不改，下一輪又照對話綁回舊代號
            self.store.record(&session.to_string(), &m.to.to_string(), now);
            let before = self.sessions.insert(session, (m.to.clone(), now));
            if before.map(|(p, _)| p) != Some(m.to) {
                self.dirty = true;
            }
        }
    }
}
