//! 共用的名字對照表（#2498 H4a）：`Core`、`PartnerOps`、`Manager`（本機視窗清單）、工作管理員、讀畫面監看拿同一份。
//!
//! 「只有橋能寫」由型別保證，不靠字串比對：對外只有 [`SharedNames::read`]；`write` 只開放給 `bridge::core`
//! （實際只有 `core/names.rs` 的 `replace_name_map` 用），別處根本拿不到可寫的把手，換個變數名字、`mem::swap` 都繞不過去。
//! 測試要塞對照用 `test_write`（只在測試建置存在）。
use crate::bridge::name_map::NameMap;
use std::sync::{Arc, RwLock, RwLockReadGuard, RwLockWriteGuard};

#[derive(Clone, Debug, Default)]
pub struct SharedNames(Arc<RwLock<NameMap>>);

impl SharedNames {
    /// 讀（鎖壞了照樣讀：對照表只是名字的副本，寧可讀到舊的也不要讓畫面讀不到）
    pub fn read(&self) -> RwLockReadGuard<'_, NameMap> {
        self.0.read().unwrap_or_else(|e| e.into_inner())
    }

    /// 寫：只有 `bridge::core` 看得到
    pub(in crate::bridge::core) fn write(&self) -> RwLockWriteGuard<'_, NameMap> {
        self.0.write().unwrap_or_else(|e| e.into_inner())
    }

    /// 測試用：是不是同一份（不是內容相同）
    #[cfg(test)]
    pub fn same_table(&self, other: &SharedNames) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    /// 測試用：直接寫（正式建置沒有這個方法）
    #[cfg(test)]
    pub(crate) fn test_write(&self) -> RwLockWriteGuard<'_, NameMap> {
        self.0.write().unwrap_or_else(|e| e.into_inner())
    }
}
