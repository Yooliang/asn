//! 夥伴目錄：認人的唯一出口。呼叫端一律拿 [`PartnerId`] 問它；名字只在 `resolve.rs` 的入口換代號。
//!
//! 還沒接線：建目錄要拿 `bridge::core` 的權杖（`DirectoryToken`），正式程式還沒有任何地方建它。
//!
//! 觀察的寫入口在 `bind.rs`，世代的領取與作廢在本檔，讀寫存檔在 `store.rs`（領了世代要先 `load` 才收寫入）：
//!
//! ```text
//! fn ingest(&self, token: &DirectoryToken, gen: u64, obs: Vec<Observation>, now: u64) -> Option<Vec<PartnerId>>
//! ```
//!
//! - 權杖只有 `bridge::core` 建得出來，所以只有它寫得進來。
//! - 沿用世代號（`gen`），一輪整份換上；世代過期、或本世代還沒 `load`，回 `None`（不是空清單），什麼都不改。
//! - 回傳依輸入順序：第 i 個代號就是第 i 筆觀察綁到的那一位。
//! - 要守住下面 [`State`] 的規則。
//! - 後台的判定從另一個寫入口進來：`bind/verdict.rs` 的 `apply_backend`（同樣要權杖、比世代）。
//! - 鎖順序一律「存檔鎖 → 狀態鎖」；持狀態鎖時不得去拿存檔鎖。
use super::id::{PartnerId, RawName, SessionId};
use super::record::{Partner, ProcRef, TermId};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, RwLock, RwLockReadGuard};

/// 比程序建立時間的容許差（毫秒）：Linux 讀到的只準到秒
pub(super) const PROC_TOLERANCE_MS: u64 = if cfg!(target_os = "linux") { 2_000 } else { 0 };

/// 同一個程序＝程序編號相同，而且建立時間相同（差距在容許值內）
pub(super) fn same_proc_ref(a: ProcRef, b: ProcRef, tolerance_ms: u64) -> bool {
    a.0 == b.0 && a.1.abs_diff(b.1) <= tolerance_ms
}

/// 目錄裡的一列
pub(super) struct Row {
    pub(super) partner: Partner,
    pub(super) raw: RawName,
}

/// 兩個存檔這一世代讀得怎樣；預設是不完整
#[cfg(desktop)]
#[derive(Default)]
pub(super) struct LoadState {
    /// 兩個存檔都完整讀到
    pub(super) complete: bool,
    /// 目錄檔原本不存在
    pub(super) directory_file_missing: bool,
}

#[derive(Default)]
pub(super) struct State {
    /// 鍵一律是正名代號（與 `partner.id` 相同）：寫入口記別名時要把舊鍵那一列搬到新鍵
    pub(super) rows: HashMap<PartnerId, Row>,
    /// 舊代號 → 新代號（暫時代號升級、後台改判）。只經 [`State::set_alias`]（新判定）與
    /// [`State::load_alias`]（讀檔）寫，永遠不成環
    aliases: HashMap<PartnerId, PartnerId>,
    /// 目前世代：只有帶著它的寫入算數
    #[cfg(desktop)]
    pub(super) generation: u64,
    /// 後台記得的「對話編號 → 夥伴編號」
    #[cfg(desktop)]
    pub(super) store: super::sessions::PartnerStore,
    /// 本機認得的「對話編號 →（代號, 最後看到）」：一位可以有很多段
    #[cfg(desktop)]
    pub(super) sessions: HashMap<SessionId, (PartnerId, u64)>,
    /// 引擎自己的穩定鍵（引擎, worker_id）→ 代號
    #[cfg(desktop)]
    pub(super) workers: HashMap<(super::record::Engine, String), PartnerId>,
    /// 還沒用掉的接替宣告：（認哪個視窗, 接哪一位, 期限）
    #[cfg(desktop)]
    pub(super) successors: Vec<(super::bind::SuccessorKey, PartnerId, u64)>,
    /// 發代號當下就確定是新的那幾位
    #[cfg(desktop)]
    pub(super) confirmed_new: std::collections::HashSet<PartnerId>,
    /// 載入狀態
    #[cfg(desktop)]
    pub(super) loaded: LoadState,
    /// 還沒被取走的事件
    #[cfg(desktop)]
    pub(super) notes: std::collections::VecDeque<super::bind::DirectoryNote>,
    /// 要存的內容變了
    #[cfg(desktop)]
    pub(super) dirty: bool,
    /// 兩個存檔讀寫到哪裡；`None`＝本世代還沒 `load`，這段期間不收觀察與判定、不寫檔
    #[cfg(desktop)]
    pub(super) disk: Option<super::store::Disk>,
    /// [`State::set_alias`] 判定過的目標（含指向自己）：讀檔不放回它的出邊；暫時代號在這裡面就不再讓給存檔
    pub(super) settled: HashSet<PartnerId>,
}

impl State {
    /// 唯讀看整張別名表
    #[cfg(desktop)]
    pub(super) fn aliases(&self) -> &HashMap<PartnerId, PartnerId> {
        &self.aliases
    }

    /// 只能刪：清理沒人用的別名（鍵是舊代號）。呼叫處只准 `bind.rs` 一處
    #[cfg(desktop)]
    pub(super) fn prune_aliases(&mut self, old: &[PartnerId]) {
        self.aliases.retain(|k, _| !old.contains(k));
    }

    /// 記一筆新判定 `old → new`，新判定一律走這一支：先拿掉目標的出邊（新判定說它現在是正名），再記上去，
    /// 所以環不會存在。舊、新相同就只做第一步。這裡只管別名表，列的搬移（見 `rows`）由寫入口做
    pub(super) fn set_alias(&mut self, old: &PartnerId, new: &PartnerId) {
        self.aliases.remove(new);
        self.settled.insert(new.clone());
        if old != new {
            self.aliases.insert(old.clone(), new.clone());
        }
    }

    /// 讀檔專用：檔裡每一筆都是已經定案的結果、讀出來的順序不固定，所以不拿掉任何出邊
    /// （`set_alias` 遇到 `b → c` 先放、`a → b` 後放會弄丟前一筆）。
    /// 記憶體比檔案新，這幾種不放：舊代號已經有出邊、被 `set_alias` 判定過（`settled`）、在 `rows` 有列，或會繞成環
    pub(super) fn load_alias(&mut self, old: &PartnerId, new: &PartnerId) {
        let taken = self.aliases.contains_key(old) || self.settled.contains(old) || self.rows.contains_key(old);
        if !taken && self.canon(new) != *old {
            self.aliases.insert(old.clone(), new.clone());
        }
    }

    /// 沿著別名走到底；最多走「別名筆數」步
    pub(super) fn canon(&self, id: &PartnerId) -> PartnerId {
        let mut current = id;
        for _ in 0..self.aliases.len() {
            match self.aliases.get(current) {
                Some(next) => current = next,
                None => break,
            }
        }
        current.clone()
    }

    pub(super) fn row(&self, id: &PartnerId) -> Option<&Row> {
        self.rows.get(&self.canon(id))
    }
}

/// 共用把手：複製出來的都指向同一份目錄。刻意沒有 `Default`：只能用 `new` 拿權杖建
#[derive(Clone)]
pub struct PartnerDirectory {
    pub(super) state: Arc<RwLock<State>>,
    /// 存檔鎖：換世代和寫檔、兩次寫檔之間不能交錯。放寬只給 `store.rs` 拿鎖，拿著它不代表可以改 [`State`]
    #[cfg(desktop)]
    pub(super) save_lock: Arc<std::sync::Mutex<()>>,
}

/// 世代：橋接手時領一個新的，停掉時作廢
#[cfg(desktop)]
impl PartnerDirectory {
    /// 領新世代（舊世代從此寫不進來）。後台記得的那一份與載入狀態歸零（要重新 `load`）；列、別名、對話、穩定鍵、
    /// 丟掉或改記過哪些對話留著
    pub fn claim_generation(&self, _token: &crate::bridge::core::DirectoryToken) -> u64 {
        let _save = self.save_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
        state.generation += 1;
        let overridden = std::mem::take(&mut state.store.overridden);
        state.store = Default::default();
        state.store.overridden = overridden;
        state.loaded = Default::default();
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
        self.read().row(id).map(|r| r.partner.clone())
    }

    /// 全部夥伴（依代號排，順序固定）
    pub fn list(&self) -> Vec<Partner> {
        let mut all: Vec<Partner> = self.read().rows.values().map(|r| r.partner.clone()).collect();
        all.sort_by_key(|p| p.id.to_string());
        all
    }

    /// 換成正名代號；沒有別名就原樣
    pub fn canon(&self, id: &PartnerId) -> PartnerId {
        self.read().canon(id)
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

    /// 送進視窗用的現名（離線的夥伴回最後一次看到的）
    pub fn wire_name(&self, id: &PartnerId) -> Option<RawName> {
        self.read().row(id).map(|r| r.raw.clone())
    }
}
