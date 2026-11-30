//! 一位夥伴的紀錄、一個來源的一筆觀察、以代號為鍵的表。
use super::directory::PartnerDirectory;
use super::id::{DisplayName, PartnerId, SessionId};
use std::collections::HashMap;

/// 引擎名（值同 `bridge::roster::Window` 的 `engine`：claude、codex、acp、agy……）
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Engine(pub String);

/// 一個程序：（程序編號, 建立時間）。只當認人的佐證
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

/// 一個來源讀到的一個視窗（目錄寫入口 `ingest` 的輸入，寫入口尚未接線）。
/// `name` 是來源給的現名原文，只交給目錄做顯示名與現名，不拿來當鍵或比對
#[derive(Clone)]
pub struct Observation {
    pub name: String,
    pub engine: Engine,
    pub presence: Presence,
    pub session: Option<SessionId>,
    pub process: Option<ProcRef>,
    pub terminal: Option<TermId>,
}

/// 以代號為鍵的表：每次存取都先問目錄換成正名，別名成立前存的資料用新代號照樣拿得到。
///
/// 同一位底下同時有兩個舊鍵、又沒有正名鍵時，取到哪一筆是固定的，但不代表新舊；要合併內容由用表的人決定。
pub struct PartnerMap<V> {
    directory: PartnerDirectory,
    rows: HashMap<PartnerId, V>,
}

impl<V> PartnerMap<V> {
    pub fn new(directory: &PartnerDirectory) -> Self {
        PartnerMap { directory: directory.clone(), rows: HashMap::new() }
    }

    /// 這位夥伴的資料現在放在哪個鍵：正名鍵優先，其次是會換到同一個正名的舊鍵
    fn key_of(&self, id: &PartnerId) -> Option<PartnerId> {
        let want = self.directory.canon(id);
        if self.rows.contains_key(&want) {
            return Some(want);
        }
        self.rows.keys().filter(|k| self.directory.canon(k) == want).min_by_key(|k| k.to_string()).cloned()
    }

    pub fn get(&self, id: &PartnerId) -> Option<&V> {
        let key = self.key_of(id)?;
        self.rows.get(&key)
    }

    pub fn get_mut(&mut self, id: &PartnerId) -> Option<&mut V> {
        let key = self.key_of(id)?;
        self.rows.get_mut(&key)
    }

    /// 存在正名鍵底下，回傳原本那一筆
    pub fn insert(&mut self, id: &PartnerId, value: V) -> Option<V> {
        let old = self.remove(id);
        self.rows.insert(self.directory.canon(id), value);
        old
    }

    /// 這位夥伴的每一個鍵都拿掉（免得刪完又冒出舊鍵的資料），回傳原本 [`Self::get`] 看得到的那一筆
    pub fn remove(&mut self, id: &PartnerId) -> Option<V> {
        let key = self.key_of(id)?;
        let seen = self.rows.remove(&key);
        while let Some(other) = self.key_of(id) {
            self.rows.remove(&other);
        }
        seen
    }
}
