//! 夥伴目錄：認人的唯一出口。呼叫端一律拿 [`PartnerId`] 問它；名字只在 `resolve.rs` 的入口換代號。
//!
//! 目前只有查詢，沒有資料來源（還沒接線），所以正式程式建出來的目錄是空的。
//!
//! 寫入口 `ingest(gen, obs) -> Vec<Window>`（只准 `bridge::core` 呼叫、沿用世代號、一輪整份換上）**刻意還沒宣告**：
//! 回傳的視窗要先帶 `PartnerId`，代號綁定順序與別名寫入也還沒做；先放一支回空清單的空殼，誤呼叫會看起來成功。
//! 接上時要守住下面 [`State`] 的規則。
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
    /// 鍵一律是正名代號（與 `partner.id` 相同）：寫別名時要把舊鍵那一列搬到新鍵
    pub(super) rows: HashMap<PartnerId, Row>,
    /// 舊代號 → 新代號（暫時代號升級、後台改判）
    pub(super) aliases: HashMap<PartnerId, PartnerId>,
}

impl State {
    /// 沿著別名走到底；最多走「別名筆數」步，就算資料繞成圈也會停
    fn canon(&self, id: &PartnerId) -> PartnerId {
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

/// 共用把手：複製出來的都指向同一份目錄
#[derive(Clone, Default)]
pub struct PartnerDirectory {
    pub(super) state: Arc<RwLock<State>>,
}

impl PartnerDirectory {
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
