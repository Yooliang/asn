//! 夥伴目錄：認人的唯一出口。呼叫端一律拿 [`PartnerId`] 問它；名字只在 `resolve.rs` 的入口換代號。
//!
//! 接線現況：收發橋（`bridge/core/identity.rs`）的每個 `Core` 各建一份自己的目錄、建立時領一次世代，之後每輪把整份名單交給 `ingest`。
//! 世代作廢（`invalidate_generation`）正式程式沒有呼叫，只有測試在用；實際的防護是 `BridgeLock`（同一個工作目錄同一時間只有一個橋）
//! 加上停橋時直接 abort（寫檔是同步程式碼，abort 只在 await 點生效，不會寫到一半）。要不要把世代作廢接到停橋流程另案決定。
//!
//! 正式編號由後台發（`partner_claim`，#2903）：這台電腦新發的只是暫時編號，只在本機（待編號，見 `claim.rs`），不上報；
//! 向後台要到正式編號才整列換過去、才開始上報。舊版自己發、後台收下過的編號照用，也沒有新舊代號對照表。
//! 觀察的寫入口在 `bind.rs`，存檔的讀寫在 `store.rs`，世代的領取與作廢在本檔：
//!
//! ```text
//! fn ingest(&self, token: &DirectoryToken, gen: u64, obs: Vec<Observation>, now: u64) -> Option<Vec<PartnerId>>
//! ```
//!
//! - 權杖只有 `bridge::core` 建得出來，所以只有它寫得進來。
//! - 沿用世代號（`gen`），一輪整份換上；世代過期、或這一世代的存檔還沒讀成（見 `store.rs`）回 `None`
//!   （不是空清單），什麼都不改、不發代號。
//! - 回傳依輸入順序：第 i 個代號就是第 i 筆觀察綁到的那一位。
//! - 要守住下面 [`State`] 的規則。
//! - 鎖順序一律「存檔鎖 → 狀態鎖」；持狀態鎖時不得去拿存檔鎖。
use super::id::{DisplayName, PartnerId, RawName, SessionId};
use super::record::{Engine, Partner, ProcRef, TermId};
use std::collections::HashMap;
use std::sync::{Arc, RwLock, RwLockReadGuard};

/// 比程序建立時間的容許差（毫秒）：Linux 讀到的只準到秒
pub(super) const PROC_TOLERANCE_MS: u64 = if cfg!(target_os = "linux") { 2_000 } else { 0 };

/// 同一個程序＝程序編號相同，而且建立時間相同（差距在容許值內）
pub(super) fn same_proc_ref(a: ProcRef, b: ProcRef, tolerance_ms: u64) -> bool {
    a.0 == b.0 && a.1.abs_diff(b.1) <= tolerance_ms
}

/// 離線的列與對話最久留多久（毫秒，180 天，不短於後台）
pub const KEEP_MS: u64 = 180 * 24 * 3_600_000;
/// 對話紀錄與離線列各最多幾筆
pub const MAX_SESSIONS: usize = 5000;
/// 同一位最多留幾段對話
pub(super) const PER_PARTNER: usize = 50;

/// 目錄裡的一列
pub(super) struct Row {
    pub(super) partner: Partner,
    pub(super) raw: RawName,
}

#[derive(Default)]
pub(super) struct State {
    /// 鍵與 `partner.id` 相同
    pub(super) rows: HashMap<PartnerId, Row>,
    /// 目前世代：只有帶著它的寫入算數
    #[cfg(desktop)]
    pub(super) generation: u64,
    /// 本機認得的「對話編號 →（代號, 最後看到）」：一位可以有很多段
    #[cfg(desktop)]
    pub(super) sessions: HashMap<SessionId, (PartnerId, u64)>,
    /// 引擎自己的穩定鍵（引擎, worker_id）→ 代號
    #[cfg(desktop)]
    pub(super) workers: HashMap<(super::record::Engine, String), PartnerId>,
    /// 後台收下過的那幾位
    #[cfg(desktop)]
    pub(super) confirmed: std::collections::HashSet<PartnerId>,
    /// 還沒用掉的接替宣告：（認哪個視窗, 接哪一位, 期限）
    #[cfg(desktop)]
    pub(super) successors: Vec<(super::bind::SuccessorKey, PartnerId, u64)>,
    /// 待編號：本機新發的暫時編號 → 要號鍵（見 `claim.rs`）。不在裡面的列都是舊號（存檔讀進來、後台收下過）
    #[cfg(desktop)]
    pub(super) claims: HashMap<PartnerId, String>,
    /// 這一世代存檔讀寫到哪裡；`None`＝還沒讀
    #[cfg(desktop)]
    pub(super) disk: Option<super::store::Disk>,
    /// 還沒被取走的事件
    #[cfg(desktop)]
    pub(super) notes: std::collections::VecDeque<super::bind::DirectoryNote>,
    /// 要存的內容變了
    #[cfg(desktop)]
    pub(super) dirty: bool,
}

#[cfg(desktop)]
impl State {
    /// 這段對話記在哪幾位名下（對話對應與各列記的對話都算），依代號排、不重複
    pub(super) fn holders_of(&self, session: &SessionId) -> Vec<PartnerId> {
        let mut holders: Vec<PartnerId> = self.sessions.get(session).map(|(owner, _)| owner.clone()).into_iter().collect();
        holders.extend(self.rows.values().filter(|r| r.partner.session.as_ref() == Some(session)).map(|r| r.partner.id.clone()));
        holders.sort_by_key(|id| id.to_string());
        holders.dedup();
        holders
    }
}

/// 共用把手：複製出來的都指向同一份目錄。刻意沒有 `Default`：只能用 `new` 拿權杖建
#[derive(Clone)]
pub struct PartnerDirectory {
    pub(super) state: Arc<RwLock<State>>,
    /// 存檔鎖：換世代和寫檔不能交錯
    #[cfg(desktop)]
    pub(super) save_lock: Arc<std::sync::Mutex<()>>,
}

/// 世代：每個 `Core` 建目錄時領一次；停橋時作廢的 `invalidate_generation` 目前正式程式沒有呼叫（見檔頭）
#[cfg(desktop)]
impl PartnerDirectory {
    /// 領新世代（舊世代從此寫不進來）。存檔要重讀一次才發得出代號；列、對話、穩定鍵留著
    pub fn claim_generation(&self, _token: &crate::bridge::core::DirectoryToken) -> u64 {
        let _save = self.save_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
        state.generation += 1;
        state.disk = None;
        state.generation
    }

    /// 橋停了：只認目前的世代。世代作廢、在線與待確認的列轉離線、沒用掉的接替宣告清掉
    pub fn invalidate_generation(&self, token: &crate::bridge::core::DirectoryToken, gen: u64, now: u64) {
        use super::record::Presence;
        let _save = self.save_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
        if state.generation != gen {
            drop(state);
            // 過期的世代永遠過期：交給寫入口記那一筆事件（它什麼都不改）
            let _ = self.ingest(token, gen, Vec::new(), now);
            return;
        }
        let state = &mut *state;
        state.generation += 1;
        for row in state.rows.values_mut() {
            if !matches!(row.partner.presence, Presence::Offline { .. }) {
                row.partner.presence = Presence::Offline { last_seen: now };
                state.dirty = true;
            }
        }
        state.successors.clear();
    }
}

impl PartnerDirectory {
    /// 建一份空目錄：要拿得出權杖，也就是只有 `bridge::core` 建得出來
    #[cfg(desktop)]
    pub fn new(_token: &crate::bridge::core::DirectoryToken) -> Self {
        PartnerDirectory { state: Arc::default(), save_lock: Arc::default() }
    }

    /// 鎖壞了照樣讀：寧可讀到舊的，也不要讓每個查詢跟著壞
    pub(super) fn read(&self) -> RwLockReadGuard<'_, State> {
        self.state.read().unwrap_or_else(|e| e.into_inner())
    }

    /// 目前視窗、顯示名、在線、終端一次拿齊
    pub fn get(&self, id: &PartnerId) -> Option<Partner> {
        self.read().rows.get(id).map(|r| r.partner.clone())
    }

    /// 全部夥伴（依代號排，順序固定）
    pub fn list(&self) -> Vec<Partner> {
        let mut all: Vec<Partner> = self.read().rows.values().map(|r| r.partner.clone()).collect();
        all.sort_by_key(|p| p.id.to_string());
        all
    }

    /// 這一位現在的程序編號：紀錄上的程序還在、建立時間也對得上才回（`started` 查某個程序現在的建立時間）。
    /// 不認識這一位、沒有程序紀錄、程序已經不在或編號換了別的程式用＝`None`
    pub fn live_pid(&self, id: &PartnerId, started: &dyn Fn(u32) -> Option<u64>) -> Option<u32> {
        let ProcRef(pid, at) = self.get(id)?.process?;
        same_proc_ref(ProcRef(pid, started(pid)?), ProcRef(pid, at), PROC_TOLERANCE_MS).then_some(pid)
    }

    // 給代號、回東西的唯讀查詢（#2479 S1a）：呼叫端拿著代號就不必再拿名字去找別的資料。
    // 不認識這一位、或這一位沒有那一項，一律是 `None`；每一項都只看那一位自己的列，同名的別位不會混進來。

    /// 這一位目前的對話編號
    pub fn session_of(&self, id: &PartnerId) -> Option<SessionId> {
        self.read().rows.get(id)?.partner.session.clone()
    }

    #[cfg(desktop)]
    pub fn latest_session_of(&self, id: &PartnerId) -> Option<SessionId> {
        self.read().sessions.iter().filter(|(_, (owner, _))| owner == id).max_by_key(|(_, (_, seen))| *seen).map(|(session, _)| session.clone())
    }

    pub fn terminal_of(&self, id: &PartnerId) -> Option<TermId> {
        self.read().rows.get(id)?.partner.terminal.clone()
    }

    /// 這一位的引擎
    pub fn engine_of(&self, id: &PartnerId) -> Option<Engine> {
        self.read().rows.get(id).map(|r| r.partner.engine.clone())
    }

    /// 這一位的顯示名（畫面與訊息用；型別上比不了、當不了鍵）
    pub fn display_of(&self, id: &PartnerId) -> Option<DisplayName> {
        self.read().rows.get(id).map(|r| r.partner.display.clone())
    }

    pub fn by_session(&self, s: &SessionId) -> Option<PartnerId> {
        self.only(|p| p.session.as_ref() == Some(s))
    }

    pub fn by_process(&self, p: ProcRef) -> Option<PartnerId> {
        self.only(|x| x.process.is_some_and(|q| same_proc_ref(q, p, PROC_TOLERANCE_MS)))
    }

    pub fn by_terminal(&self, t: TermId) -> Option<PartnerId> {
        self.only(|p| p.terminal.as_ref() == Some(&t))
    }

    /// 恰好一位符合才回；兩位以上不猜
    fn only(&self, hit: impl Fn(&Partner) -> bool) -> Option<PartnerId> {
        let state = self.read();
        let mut found = state.rows.values().filter(|r| hit(&r.partner)).map(|r| r.partner.id.clone());
        let first = found.next()?;
        if found.next().is_some() {
            return None;
        }
        Some(first)
    }

    /// 這段對話在目錄裡記在哪幾位名下：「對話 → 代號」對照表指的，以及各列記著的對話都算；依代號排、不重複。
    /// 喚醒沒有列的離線夥伴前用它確認這段對話沒有指向別位（#2706）；沒有任何記錄回空清單
    #[cfg(desktop)]
    pub fn session_holders(&self, session: &SessionId) -> Vec<PartnerId> {
        self.read().holders_of(session)
    }

    /// 後台收下過這一位（本次或以前）
    #[cfg(desktop)]
    pub fn confirmed(&self, id: &PartnerId) -> bool {
        self.read().confirmed.contains(id)
    }

    /// 這一位在 `engine` 引擎下記著的固定編號鍵（`worker_id`）。可能不只一把：別的工作者認回這一位之後，舊的那把還指著他
    #[cfg(desktop)]
    pub fn worker_ids(&self, id: &PartnerId, engine: &super::record::Engine) -> Vec<String> {
        self.read().workers.iter().filter(|((e, _), owner)| e == engine && *owner == id).map(|((_, w), _)| w.clone()).collect()
    }

    /// 現在有沒有在線的視窗一把可認的鍵都沒有（剛開不久，下一輪才認得出是哪一位，#2727），或還在待編號（還沒向後台要到正式編號，#2903）。
    /// 遠端操作帶來的代號目錄認不得時，用它分辨「剛開的視窗還沒對上號」與「真的不認得」；只看目錄的列，不比名字
    #[cfg(desktop)]
    pub fn has_unpaired_online(&self) -> bool {
        let state = self.read();
        let working: std::collections::HashSet<&PartnerId> = state.workers.values().collect();
        state.rows.values().any(|r| {
            let p = &r.partner;
            let keyless = p.session.is_none() && p.process.is_none() && p.terminal.is_none() && !working.contains(&p.id);
            matches!(p.presence, super::record::Presence::Online) && (keyless || state.claims.contains_key(&p.id))
        })
    }

    /// 送進視窗用的現名（離線的夥伴回最後一次看到的）
    pub fn wire_name(&self, id: &PartnerId) -> Option<RawName> {
        self.read().rows.get(id).map(|r| r.raw.clone())
    }

    #[cfg(desktop)]
    pub fn by_worker(&self, engine: &super::record::Engine, worker_id: &str) -> Option<PartnerId> {
        self.read().workers.get(&(engine.clone(), worker_id.to_string())).cloned()
    }
}
