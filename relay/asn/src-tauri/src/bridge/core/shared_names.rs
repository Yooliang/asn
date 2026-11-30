//! 共用的名字對照表（#2498 H4a）：`Core`、`PartnerOps`、`Manager`（本機視窗清單）、工作管理員、讀畫面監看拿同一份。
//!
//! 「只有橋能寫」由型別保證，不靠字串比對：對外只有 [`SharedNames::read`]；寫入把手 `write_for` 只開放給 `bridge::core`
//! （實際只有 `core/names.rs` 的 `replace_name_map` 用），別處根本拿不到可寫的把手，換個變數名字、`mem::swap` 都繞不過去。
//! 測試要塞對照用 `test_write`（只在測試建置存在）。
//!
//! 世代號（#2498 H4b）：橋重啟時舊的 `Core` 可能在新橋換上之後又寫一次舊的對照。每個 `Core` 換上這份表時
//! `claim` 一個新世代，寫入要帶自己的世代，不是目前世代的寫入直接丟掉（比對與寫入在同一把寫鎖裡，不會被插隊）。
use crate::bridge::name_map::NameMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock, RwLockReadGuard, RwLockWriteGuard};

#[derive(Clone, Debug, Default)]
pub struct SharedNames {
    map: Arc<RwLock<NameMap>>,
    generation: Arc<AtomicU64>,
}

impl SharedNames {
    /// 讀（鎖壞了照樣讀：對照表只是名字的副本，寧可讀到舊的也不要讓畫面讀不到）
    pub fn read(&self) -> RwLockReadGuard<'_, NameMap> {
        self.map.read().unwrap_or_else(|e| e.into_inner())
    }

    /// 領一個新世代（`Core` 換上這份表時呼叫）；之前領的世代從此寫不進來
    pub(in crate::bridge::core) fn claim(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// 寫：只有 `bridge::core` 看得到；`generation` 不是目前世代（舊橋）回 None，呼叫端丟掉這次寫入
    pub(in crate::bridge::core) fn write_for(&self, generation: u64) -> Option<RwLockWriteGuard<'_, NameMap>> {
        let g = self.map.write().unwrap_or_else(|e| e.into_inner());
        (self.generation.load(Ordering::SeqCst) == generation).then_some(g)
    }

    /// 橋真的停了（`Manager::stop`）：清空並讓還沒收乾淨的舊 `Core` 再也寫不進來，畫面不留舊對映。
    /// 重啟（收橋後馬上再起）不走這裡，表留著等新橋第一輪整份換掉
    pub(in crate::bridge) fn invalidate(&self) {
        let mut g = self.map.write().unwrap_or_else(|e| e.into_inner());
        self.generation.fetch_add(1, Ordering::SeqCst);
        g.replace(Vec::new());
    }

    /// 測試用：是不是同一份（不是內容相同）
    #[cfg(test)]
    pub fn same_table(&self, other: &SharedNames) -> bool {
        Arc::ptr_eq(&self.map, &other.map)
    }

    /// 測試用：直接寫（正式建置沒有這個方法；不看世代）
    #[cfg(test)]
    pub(crate) fn test_write(&self) -> RwLockWriteGuard<'_, NameMap> {
        self.map.write().unwrap_or_else(|e| e.into_inner())
    }
}
