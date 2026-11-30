//! 夥伴目錄：認人的唯一出口。呼叫端一律拿 [`PartnerId`] 問它；名字只在 `resolve.rs` 的入口換代號。
//!
//! 目前只有查詢，沒有資料來源（還沒接線）。建目錄要拿 `bridge::core` 的權杖（`DirectoryToken`），正式程式還沒有任何地方建它。
//!
//! 寫入口 **刻意還沒宣告**：代號綁定順序還沒做，先放一支空殼會讓誤呼叫看起來成功。接上時的形狀固定如下：
//!
//! ```text
//! fn ingest(&self, token: &DirectoryToken, gen: u64, obs: Vec<Observation>) -> Vec<PartnerId>
//! ```
//!
//! - 權杖只有 `bridge::core` 建得出來，所以只有它寫得進來。
//! - 沿用世代號（`gen`），一輪整份換上。
//! - 回傳依輸入順序：第 i 個代號就是第 i 筆觀察綁到的那一位。
//! - 要守住下面 [`State`] 的規則。
use super::id::{PartnerId, RawName, SessionId};
use super::record::{Partner, ProcRef, TermId};
use std::collections::HashMap;
use std::sync::{Arc, RwLock, RwLockReadGuard};

/// 目錄裡的一列
pub(super) struct Row {
    pub(super) partner: Partner,
    pub(super) raw: RawName,
}

#[derive(Default)]
pub(super) struct State {
    /// 鍵一律是正名代號（與 `partner.id` 相同）：寫入口記別名時要把舊鍵那一列搬到新鍵
    pub(super) rows: HashMap<PartnerId, Row>,
    /// 舊代號 → 新代號（暫時代號升級、後台改判）。只經 [`State::set_alias`]（新判定）與
    /// [`State::load_alias`]（讀檔）寫，永遠不成環
    aliases: HashMap<PartnerId, PartnerId>,
}

impl State {
    /// 記一筆新判定 `old → new`，新判定一律走這一支：先拿掉目標的出邊（新判定說它現在是正名），再記上去，
    /// 所以環不會存在。舊、新相同就只做第一步。這裡只管別名表，列的搬移（見 `rows`）由之後的寫入口做
    pub(super) fn set_alias(&mut self, old: &PartnerId, new: &PartnerId) {
        self.aliases.remove(new);
        if old != new {
            self.aliases.insert(old.clone(), new.clone());
        }
    }

    /// 讀檔專用：檔裡每一筆都是已經定案的結果、讀出來的順序不固定，所以不拿掉任何出邊
    /// （`set_alias` 遇到 `b → c` 先放、`a → b` 後放會弄丟前一筆）；會繞成環的那一筆不放。
    /// 前提：從沒有別名的目錄開始放、舊代號不重複
    pub(super) fn load_alias(&mut self, old: &PartnerId, new: &PartnerId) {
        if self.canon(new) != *old {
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
}

impl PartnerDirectory {
    /// 建一份空目錄：要拿得出權杖，也就是只有 `bridge::core` 建得出來
    #[cfg(desktop)]
    pub fn new(_token: &crate::bridge::core::DirectoryToken) -> Self {
        PartnerDirectory { state: Arc::default() }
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
        self.only(|x| x.process == Some(p))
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
