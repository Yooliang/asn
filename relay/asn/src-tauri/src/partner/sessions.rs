//! 「對話編號 → 夥伴編號」的持久保存（#2479 步驟 0，地基）。
//!
//! 夥伴編號由後台 partner_sync 判斷（同一段對話就是同一位夥伴）。電腦端原本只把回來的結果放在記憶體
//! （`Core.partners`，以視窗名為鍵），重開 ASN 就沒了，也不認得改名。這裡另存一份以「對話編號」為鍵的對照，
//! 名字只是顯示用途、不進這張表。這一張只多存一份可靠的對照，既有以名字為鍵的行為完全不動；
//! 後面各步驟把別的表換成編號時才讀它。
//!
//! 規則：
//! - 檔案 `partner-sessions.json` 在橋工作目錄，格式 `{"version":1,"sessions":{"<對話編號>":{"partner_id":"p_…","seen":毫秒}}}`。
//! - **只有 [`PartnerStore::write_save`] 寫檔**（走 `settings::atomic::write`；[`PartnerStore::save_if_dirty`] 與目錄存檔都經它）；
//!   後台的資料只從 [`PartnerStore::record`] 進來，而 record 只由 partner_sync 成功回應之後呼叫。
//! - 壞檔、版本不認得、單筆格式不對：一律當作沒有（單筆壞只略過那一筆），原因由 [`LoadNote`] 交給呼叫端記 log，
//!   不猜、不影響信件送達。版本不認得（較新的版本寫的）時這次不覆寫那個檔，免得降版再升版時資料被洗掉。
//! - 檔案在但暫時讀不到（被占用、權限）不是壞檔：這一輪只用記憶體、不寫檔，之後每次 partner_sync 再讀（[`PartnerStore::retry_load`]），讀到了才併入。
//! - 清理：一筆的「最後看到」超過 [`KEEP_MS`]（180 天，不短於後台）移除；同一位最多 50 段、整份最多 [`MAX_SESSIONS`] 筆
//!   （超過就移掉最久沒看到的）。和後台「回報中保留最近 50 段」不完全相同：本機是每段保留 180 天。
//!   載入與每次 record 都會清。後台改判（同一段對話換了夥伴編號）時以後台最新的為準。
//! - 「最後看到」每次 partner_sync 都在記憶體更新，但只有新增、內容變了、或距上次寫檔滿 [`REFRESH_SAVE_MS`] 才寫檔。
//!
//! 原 `bridge::partner_store`；本檔取代先前「併入 `partner/store.rs`」的做法。
use crate::bridge::roster::{valid_partner_id, valid_session_id, Window};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

/// 檔名（在橋工作目錄）
pub const PARTNER_SESSIONS_FILE: &str = "partner-sessions.json";
const VERSION: u64 = 1;
/// 一筆最久留多久（毫秒）：對話消失這麼久之後才移除
pub const KEEP_MS: u64 = 180 * 24 * 3_600_000;
/// 最多留幾筆
pub const MAX_SESSIONS: usize = 5000;
/// 同一位最多留幾段（本機的對話對應也照這個數）
pub(super) const PER_PARTNER: usize = 50;
/// 內容沒變時，「最後看到」至少隔這麼久才寫回檔案一次
pub const REFRESH_SAVE_MS: u64 = 3_600_000;

/// 載入時發生的事（給呼叫端寫 log；沒有就是 None）
#[derive(Debug, PartialEq, Eq)]
pub enum LoadNote {
    /// 壞檔（不是合法的 JSON 或結構不對），當作沒有
    Bad,
    /// 版本不認得（較新版寫的），當作沒有，且這次不覆寫
    UnknownVersion(u64),
    /// 檔案在，但這一刻讀不到（被占用、權限等暫時的錯）：這一輪只用記憶體、不覆寫檔，下一輪再讀（不是壞檔）
    Unreadable(String),
    /// 有幾筆格式不對被略過
    SkippedEntries(usize),
}

/// [`PartnerStore::retry_load`] 的結果：讀成了和仍讀不到要分得開（兩種都可能沒有要記的事）
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Reread {
    /// 讀成了、併進記憶體了（本來就不用重讀也算）；帶這次要記的事
    Done(Option<LoadNote>),
    /// 仍讀不到：維持原狀、不重複回報，下次再試
    StillUnreadable,
}

/// 呼叫端只記 log 時用：仍讀不到沒有新的事要記
impl From<Reread> for Option<LoadNote> {
    fn from(result: Reread) -> Self {
        match result {
            Reread::Done(note) => note,
            Reread::StillUnreadable => None,
        }
    }
}

#[derive(Debug, Default)]
pub struct PartnerStore {
    /// 對話編號 → （夥伴編號, 最後看到的時間）
    map: BTreeMap<String, (String, u64)>,
    dirty: bool,
    saved_at: u64,
    /// 檔案是較新版本寫的：只用記憶體，不覆寫
    locked: bool,
    /// 寫檔失敗只回報第一次，免得每輪洗 log
    save_warned: bool,
    /// 載入時讀不到、壞檔、版本不認得或有略過的筆：這份存檔「沒有」某段對話不能當成後台沒認得過
    unreadable: bool,
    /// 這次啟動以來 partner_sync 成功過（只放記憶體、不存檔）：在這之前存檔可能是空的或缺新視窗，「沒有」不代表後台沒認得過
    synced: bool,
    /// 載入時遇到暫時讀不到：檔案裡可能有好資料，在重讀成功之前不寫檔（寫了就把它洗掉）
    read_failed: bool,
    /// 被改記成別位、或被本機丟掉過的對話：之後就算不在表裡，也不能回答「後台沒認得過」。
    /// 對話檔不存它；目錄換世代時留著，並由目錄檔存讀（所以放寬給 `partner` 底下用）
    pub(super) overridden: BTreeSet<String>,
}

impl PartnerStore {
    /// 讀檔。沒有檔案是正常的（不回 note）；其餘不能用的情況回 note，內容一律當作沒有
    pub fn load(file: &Path, now: u64) -> (PartnerStore, Option<LoadNote>) {
        let (mut s, note) = Self::load_inner(file, now);
        // 讀不到、壞檔、版本不認得、有幾筆被略過：「裡面沒有」不代表後台沒認得過（#2544），不能拿來判斷
        s.unreadable = note.is_some();
        s.read_failed = matches!(note, Some(LoadNote::Unreadable(_)));
        (s, note)
    }

    /// 上一次是暫時讀不到時，再讀一次：讀得到就把檔裡的併進來（記憶體裡後台剛回的優先），回這次重讀的 note；
    /// 沒有這個狀況就什麼都不做（回 [`Reread::Done`]、沒有 note）。仍然讀不到就維持原狀、回 [`Reread::StillUnreadable`]
    pub fn retry_load(&mut self, file: &Path, now: u64) -> Reread {
        if !self.read_failed {
            return Reread::Done(None);
        }
        let (disk, note) = Self::load_inner(file, now);
        if matches!(note, Some(LoadNote::Unreadable(_))) {
            return Reread::StillUnreadable;
        }
        for (sid, (pid, seen)) in disk.map {
            self.map.entry(sid).or_insert((pid, seen));
        }
        self.read_failed = false;
        self.locked = self.locked || disk.locked;
        self.unreadable = note.is_some();
        self.dirty = true;
        self.prune(now);
        Reread::Done(note)
    }

    fn load_inner(file: &Path, now: u64) -> (PartnerStore, Option<LoadNote>) {
        let mut s = PartnerStore { saved_at: now, ..Default::default() };
        let text = match std::fs::read_to_string(file) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return (s, None),
            // 內容不是合法文字＝壞檔；其餘（被占用、權限…）是暫時讀不到，不能當壞檔
            Err(e) if e.kind() == std::io::ErrorKind::InvalidData => return (s, Some(LoadNote::Bad)),
            Err(e) => return (s, Some(LoadNote::Unreadable(e.to_string()))),
        };
        let Ok(v) = serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) else { return (s, Some(LoadNote::Bad)) };
        let Some(ver) = v.get("version").and_then(Value::as_u64) else { return (s, Some(LoadNote::Bad)) };
        if ver != VERSION {
            s.locked = true;
            return (s, Some(LoadNote::UnknownVersion(ver)));
        }
        let Some(obj) = v.get("sessions").and_then(Value::as_object) else { return (s, Some(LoadNote::Bad)) };
        let mut skipped = 0;
        for (sid, e) in obj {
            let pid = e.get("partner_id").and_then(Value::as_str);
            let seen = e.get("seen").and_then(Value::as_u64);
            match (pid, seen) {
                (Some(p), Some(t)) if valid_session_id(sid) && valid_partner_id(p) => {
                    s.map.insert(sid.clone(), (p.to_string(), t));
                }
                _ => skipped += 1,
            }
        }
        let before = s.map.len();
        s.prune(now);
        if s.map.len() != before {
            s.dirty = true;
        }
        (s, (skipped > 0).then_some(LoadNote::SkippedEntries(skipped)))
    }

    /// 這段對話對應的夥伴編號
    pub fn get(&self, session_id: &str) -> Option<&str> {
        self.map.get(session_id).map(|(p, _)| p.as_str())
    }

    /// 記在這位名下的對話（唯讀）
    pub fn sessions_of(&self, partner_id: &str) -> Vec<&str> {
        self.map.iter().filter(|(_, (p, _))| p.as_str() == partner_id).map(|(s, _)| s.as_str()).collect()
    }

    /// partner_sync 成功了一次（即使這一輪沒有任何新對照）：之後 [`Self::backend_knew`] 才照存檔回答（#2544）
    pub fn mark_synced(&mut self) {
        self.synced = true;
    }

    /// 後台是不是認得過這段對話：存檔載入有問題（讀不到、壞檔、版本不認得、有略過的筆），
    /// 或這次啟動以來還沒有任何一次 partner_sync 成功時回 None（不猜），
    /// 否則 `Some(存檔裡有沒有這段對話的夥伴編號)`（#2544）；改記過或丟掉過的對話一律算認得過
    pub fn backend_knew(&self, session_id: &str) -> Option<bool> {
        if self.unreadable || !self.synced {
            return None;
        }
        Some(self.map.contains_key(session_id) || self.overridden.contains(session_id))
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.map.len()
    }

    /// 記一筆（partner_sync 成功回應之後）。格式不對的對話編號或夥伴編號不收。回傳這一筆的對照是否有新增或改變
    pub fn record(&mut self, session_id: &str, partner_id: &str, now: u64) -> bool {
        self.synced = true; // record 只在 partner_sync 成功回應之後呼叫
        self.record_local(session_id, partner_id, now)
    }

    /// 本機自己改記一筆：只動本機對話表，不算同步成功（[`Self::backend_knew`] 的前提不變）。
    /// 收的格式與回傳值同 [`Self::record`]
    pub fn record_local(&mut self, session_id: &str, partner_id: &str, now: u64) -> bool {
        if !valid_session_id(session_id) || !valid_partner_id(partner_id) {
            return false;
        }
        let changed = match self.map.get_mut(session_id) {
            Some(e) if e.0 == partner_id => {
                e.1 = now;
                false
            }
            Some(e) => {
                *e = (partner_id.to_string(), now);
                self.overridden.insert(session_id.to_string());
                true
            }
            None => {
                self.map.insert(session_id.to_string(), (partner_id.to_string(), now));
                true
            }
        };
        if changed {
            self.dirty = true;
        }
        self.prune(now);
        changed
    }

    /// 丟掉本機對話表裡這一段的推斷；不碰後台、不碰別段
    pub fn forget(&mut self, session_id: &str) {
        if self.map.remove(session_id).is_some() {
            self.overridden.insert(session_id.to_string());
            self.dirty = true;
        }
    }

    /// 清理：太久沒看到的移除；同一位超過段數上限、整份超過上限，都移掉最久沒看到的
    fn prune(&mut self, now: u64) {
        self.map.retain(|_, (_, seen)| now.saturating_sub(*seen) < KEEP_MS);
        let mut per: BTreeMap<&str, Vec<(u64, &str)>> = BTreeMap::new();
        for (sid, (pid, seen)) in &self.map {
            per.entry(pid.as_str()).or_default().push((*seen, sid.as_str()));
        }
        let extra: Vec<String> = per
            .into_values()
            .flat_map(|mut list| {
                list.sort_unstable();
                let over = list.len().saturating_sub(PER_PARTNER);
                list.into_iter().take(over).map(|(_, sid)| sid.to_string())
            })
            .collect();
        for sid in extra {
            self.map.remove(&sid);
            self.dirty = true;
        }
        while self.map.len() > MAX_SESSIONS {
            let oldest = self.map.iter().min_by_key(|(_, (_, s))| *s).map(|(k, _)| k.clone());
            match oldest {
                Some(k) => {
                    self.map.remove(&k);
                    self.dirty = true;
                }
                None => break,
            }
        }
    }

    /// 把存檔裡的夥伴編號放到視窗上（存檔有值就覆寫，後台改判時名單上的舊編號要跟著換；存檔沒有、或沒有對話編號的視窗不動）
    pub fn fill(&self, windows: &mut [Window]) {
        for w in windows.iter_mut() {
            if let Some(p) = w.session_id.as_deref().and_then(|s| self.get(s)) {
                w.partner_id = Some(p.to_string());
            }
        }
    }

    /// 組內容、寫檔、回填結果一次做完（三步見下面三支）。有變動、或距上次寫檔滿 [`REFRESH_SAVE_MS`] 才寫。
    /// 寫不進去只回第一次的錯誤文字（呼叫端記 log），記憶體照常用
    pub fn save_if_dirty(&mut self, file: &Path, now: u64) -> Option<String> {
        let body = self.take_save(now)?;
        let result = Self::write_save(file, &body);
        self.finish_save(result, now)
    }

    /// 該寫就回要寫的內容並清掉「有變動」（不碰檔）；回了內容，寫完一定要交給 [`Self::finish_save`]
    pub fn take_save(&mut self, now: u64) -> Option<String> {
        if self.locked || self.read_failed || (!self.dirty && (self.map.is_empty() || now.saturating_sub(self.saved_at) < REFRESH_SAVE_MS)) {
            return None;
        }
        let sessions: serde_json::Map<String, Value> = self.map.iter().map(|(k, (p, t))| (k.clone(), json!({ "partner_id": p, "seen": t }))).collect();
        self.dirty = false;
        Some(json!({ "version": VERSION, "sessions": sessions }).to_string())
    }

    /// 唯一寫檔的地方（不碰記憶體，呼叫時不必持有任何鎖住這一份的鎖）
    pub fn write_save(file: &Path, body: &str) -> std::io::Result<()> {
        crate::settings::atomic::write(file, body.as_bytes(), crate::settings::atomic::STATE)
    }

    /// 回填寫檔結果：成功記下時間；失敗把「有變動」放回去，錯誤文字只回第一次
    pub fn finish_save(&mut self, result: std::io::Result<()>, now: u64) -> Option<String> {
        match result {
            Ok(()) => {
                self.saved_at = now;
                self.save_warned = false;
                None
            }
            Err(e) => {
                self.dirty = true;
                if self.save_warned {
                    None
                } else {
                    self.save_warned = true;
                    Some(e.to_string())
                }
            }
        }
    }
}

/// 從這一輪名單與 partner_sync 的回應（視窗名 → 夥伴編號）算出「對話編號 → 夥伴編號」。
/// 同名出現兩次的視窗不收（後台那一批會整個跳過，名字對不到唯一一個視窗，不猜）
pub fn pairs_from(windows: &[Window], by_name: &BTreeMap<String, String>) -> Vec<(String, String)> {
    let mut count: BTreeMap<&str, usize> = BTreeMap::new();
    for w in windows {
        *count.entry(w.name.as_str()).or_default() += 1;
    }
    windows
        .iter()
        .filter(|w| count.get(w.name.as_str()) == Some(&1))
        .filter_map(|w| Some((w.session_id.clone()?, by_name.get(&w.name)?.clone())))
        .collect()
}

#[cfg(test)]
mod tests;
