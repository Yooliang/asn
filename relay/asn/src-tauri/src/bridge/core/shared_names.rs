//! 共用的名字對照表（#2498 H4a）：`Core`、`PartnerOps`、`Manager`（本機視窗清單）、工作管理員、讀畫面監看拿同一份。
//!
//! 「只有橋能寫」由型別保證，不靠字串比對：對外只有 [`SharedNames::read`]；寫入把手 `write_for` 只開放給 `bridge::core`
//! （實際只有 `core/names.rs` 的 `replace_name_map` 用），別處根本拿不到可寫的把手，換個變數名字、`mem::swap` 都繞不過去。
//! 測試要塞對照用 `test_write`（只在測試建置存在）。
//!
//! 世代號（#2498 H4b）：橋重啟時舊的 `Core` 可能在新橋換上之後又寫一次舊的對照。每個 `Core` 換上這份表時
//! `claim` 一個新世代，寫入要帶自己的世代，不是目前世代的寫入直接丟掉（比對與寫入在同一把寫鎖裡，不會被插隊）。
use crate::bridge::name_map::NameMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, RwLock, RwLockReadGuard, RwLockWriteGuard};

#[derive(Clone, Debug, Default)]
pub struct SharedNames {
    map: Arc<RwLock<NameMap>>,
    generation: Arc<AtomicU64>,
    /// 本機視窗清單目前是不是因為快照過期而退回直接讀（只用來讓 log 在轉換的那一刻記一次，#2498 H4c）
    fallback: Arc<AtomicBool>,
}

impl SharedNames {
    /// 記下本機視窗清單現在是否退回直接讀；回傳跟上一次不同（剛退回或剛恢復）。不碰對照表
    pub(crate) fn mark_fallback(&self, fell_back: bool) -> bool {
        self.fallback.swap(fell_back, Ordering::SeqCst) != fell_back
    }

    /// 讀（鎖壞了照樣讀：對照表只是名字的副本，寧可讀到舊的也不要讓畫面讀不到）
    pub fn read(&self) -> RwLockReadGuard<'_, NameMap> {
        self.map.read().unwrap_or_else(|e| e.into_inner())
    }

    /// 領一個新世代（`Core` 換上這份表時呼叫）；之前領的世代從此寫不進來。
    /// 遞增在寫鎖裡做（和 `write_for`、`invalidate` 同一把）：正在寫的舊 `Core` 寫完才輪到遞增，不會出現「世代剛比對過、新世代才遞增」的空檔
    pub(in crate::bridge::core) fn claim(&self) -> u64 {
        let _g = self.map.write().unwrap_or_else(|e| e.into_inner());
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// `claim` 的遞增在寫鎖裡：正在寫的人（持著寫鎖）還沒寫完，新世代不會先冒出來。
    /// 若遞增搬到鎖外，新世代在舊寫入者持鎖時就生效，這支會紅
    #[test]
    fn h4b_claim_在寫鎖裡遞增_持著寫鎖時領不到新世代() {
        let s = SharedNames::default();
        let g0 = s.claim();
        let held = s.test_write();
        let s2 = s.clone();
        let t = std::thread::spawn(move || s2.claim());
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(s.generation.load(Ordering::SeqCst), g0, "寫鎖還被持著：claim 要等，世代不能先遞增");
        drop(held);
        assert_eq!(t.join().unwrap(), g0 + 1, "鎖放掉之後才領到新世代");
    }

    #[test]
    fn h4b_舊世代寫不進來_目前世代寫得進來() {
        let s = SharedNames::default();
        let old = s.claim();
        let new = s.claim();
        assert!(s.write_for(old).is_none(), "世代比目前舊：丟掉");
        assert!(s.write_for(new).is_some());
        s.invalidate();
        assert!(s.write_for(new).is_none(), "invalidate 之後所有領過的世代都寫不進來");
    }
}
