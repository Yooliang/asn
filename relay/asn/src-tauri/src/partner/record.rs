//! 一位夥伴的紀錄、一個來源的一筆觀察、以代號為鍵的表。
use super::directory::PartnerDirectory;
use super::id::{DisplayName, PartnerId, SessionId, SourceName};
use std::collections::hash_map::Entry;
use std::collections::HashMap;

/// 引擎名：值一律照抄 `bridge::roster::Window` 的 `engine`（claude、codex、acp、agy……），不另取叫法
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Engine(pub String);

/// 一個程序：（程序編號, 建立時間）。建立時間取自 `heartbeat::process_started_ms`（作業系統記的程序建立時間），
/// 單位是 Unix 毫秒（Linux 只準到秒）；查不到建立時間就沒有這一項。只當認人的佐證
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ProcRef(pub u32, pub u64);

/// ASN 終端面板編號（`wezterm-terms.json` 裡的 id）：只在本機有意義，不能當身分
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct TermId(pub String);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Presence {
    Online,
    /// 卡在第一次確認畫面
    AwaitingConfirm,
    /// `last_seen`：最後看到的時間（毫秒）
    Offline { last_seen: u64 },
}

/// 目錄給出去的一位夥伴（某一刻的複本）
#[derive(Clone)]
pub struct Partner {
    pub id: PartnerId,
    pub display: DisplayName,
    pub engine: Engine,
    pub presence: Presence,
    pub session: Option<SessionId>,
    pub process: Option<ProcRef>,
    pub terminal: Option<TermId>,
}

/// 一個來源讀到的一個視窗（目錄寫入口 `ingest` 的輸入，寫入口尚未接線）
#[derive(Clone)]
pub struct Observation {
    /// 來源給的現名原文：只交給目錄做顯示名與現名，不拿來當鍵或比對
    pub name: SourceName,
    pub engine: Engine,
    pub presence: Presence,
    pub session: Option<SessionId>,
    pub process: Option<ProcRef>,
    pub terminal: Option<TermId>,
    /// 引擎自己的穩定鍵（代號綁定順序第 4 步）：acp 工作者設定裡的 `worker_id`；沒有就是 None
    pub worker_id: Option<String>,
}

/// 以代號為鍵的表：每次存取都先問目錄換成正名，別名成立前存的資料用新代號照樣拿得到。
///
/// 一位算一筆：別名成立前分開存的兩筆併到同一位之後，查詢（`get`、`len`、`iter` 等）看到的是固定的一筆
/// （正名鍵優先，其次是代號最小的舊鍵；不代表新舊），另一筆還在。`insert`、`remove` 把這位原有的**每一筆**交回來
/// （查詢看得到的那一筆排第一），要不要合併內容由用表的人決定；`retain` 每一筆都會問到。
pub struct PartnerMap<V> {
    directory: PartnerDirectory,
    rows: HashMap<PartnerId, V>,
}

impl<V> PartnerMap<V> {
    pub fn new(directory: &PartnerDirectory) -> Self {
        PartnerMap { directory: directory.clone(), rows: HashMap::new() }
    }

    /// 回（正名, 這位現在放著資料的每一個鍵）；查詢看得到的那一個鍵排第一。整趟只拿一次讀鎖
    fn keys_of(&self, id: &PartnerId) -> (PartnerId, Vec<PartnerId>) {
        let state = self.directory.read();
        let want = state.canon(id);
        let mut keys: Vec<PartnerId> = self.rows.keys().filter(|k| state.canon(k) == want).cloned().collect();
        keys.sort_by_key(|k| (*k != want, k.to_string()));
        (want, keys)
    }

    /// 每位一列（正名, 查詢看得到的那一筆），依正名排。整趟只拿一次讀鎖
    fn people(&self) -> Vec<(PartnerId, &V)> {
        let state = self.directory.read();
        let mut all: Vec<(PartnerId, &PartnerId, &V)> = self.rows.iter().map(|(k, v)| (state.canon(k), k, v)).collect();
        all.sort_by_key(|(canon, key, _)| (canon.to_string(), *key != canon, key.to_string()));
        all.dedup_by(|a, b| a.0 == b.0);
        all.into_iter().map(|(canon, _, v)| (canon, v)).collect()
    }

    pub fn get(&self, id: &PartnerId) -> Option<&V> {
        let key = self.keys_of(id).1.into_iter().next()?;
        self.rows.get(&key)
    }

    pub fn get_mut(&mut self, id: &PartnerId) -> Option<&mut V> {
        let key = self.keys_of(id).1.into_iter().next()?;
        self.rows.get_mut(&key)
    }

    pub fn contains_key(&self, id: &PartnerId) -> bool {
        !self.keys_of(id).1.is_empty()
    }

    /// 幾位（不是幾筆）
    pub fn len(&self) -> usize {
        self.people().len()
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    /// 每位一次（正名, 資料），依正名排
    pub fn iter(&self) -> impl Iterator<Item = (PartnerId, &V)> {
        self.people().into_iter()
    }

    pub fn keys(&self) -> impl Iterator<Item = PartnerId> + '_ {
        self.people().into_iter().map(|(id, _)| id)
    }

    pub fn values(&self) -> impl Iterator<Item = &V> {
        self.people().into_iter().map(|(_, v)| v)
    }

    /// 這位的欄位（鍵是正名）：查詢看得到的那一筆還在舊鍵上就先搬到正名鍵。其他舊鍵的資料不動，
    /// 所以經它刪掉的只有這一筆；要整位刪掉用 [`Self::remove`]
    pub fn entry(&mut self, id: &PartnerId) -> Entry<'_, PartnerId, V> {
        let (want, keys) = self.keys_of(id);
        if let Some(value) = keys.first().filter(|k| **k != want).and_then(|k| self.rows.remove(k)) {
            self.rows.insert(want.clone(), value);
        }
        self.rows.entry(want)
    }

    /// 存在正名鍵底下。回傳這位原有的每一筆（查詢看得到的那一筆排第一），原本沒有就是空的
    pub fn insert(&mut self, id: &PartnerId, value: V) -> Vec<V> {
        let (want, keys) = self.keys_of(id);
        let old = self.take(&keys);
        self.rows.insert(want, value);
        old
    }

    /// 這位的每一個鍵都拿掉，整批交回來（查詢看得到的那一筆排第一）
    pub fn remove(&mut self, id: &PartnerId) -> Vec<V> {
        let (_, keys) = self.keys_of(id);
        self.take(&keys)
    }

    fn take(&mut self, keys: &[PartnerId]) -> Vec<V> {
        keys.iter().filter_map(|k| self.rows.remove(k)).collect()
    }

    /// 每一筆都問（鍵給正名；同一位有兩筆就問兩次），回 false 的那一筆拿掉。
    /// 呼叫 `keep` 時沒有持著目錄的鎖
    pub fn retain(&mut self, mut keep: impl FnMut(&PartnerId, &mut V) -> bool) {
        let state = self.directory.read();
        let canon: HashMap<PartnerId, PartnerId> = self.rows.keys().map(|k| (k.clone(), state.canon(k))).collect();
        drop(state);
        self.rows.retain(|k, v| keep(&canon[k], v));
    }
}
