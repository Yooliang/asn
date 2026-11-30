//! 寫入口收的接替宣告鍵，與它吐出來的事件。
use crate::partner::id::PartnerId;
use crate::partner::record::{ProcRef, TermId};
use std::fmt;

/// 接替宣告認哪個視窗
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SuccessorKey {
    Terminal(TermId),
    Process(ProcRef),
}

/// 目錄狀態改變的紀錄（由呼叫端印進橋 log）：只含代號、步驟、筆數，不含名字、對話編號、路徑
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DirectoryNote {
    /// 發了一個暫時代號
    Minted(PartnerId),
    /// 一把鍵換到另一位身上；`by` 是接手那位在第幾步被認出來
    Switched { from: PartnerId, to: PartnerId, by: u8 },
    /// 超過每位的段數上限，丟掉這一位的幾段
    Dropped(PartnerId, usize),
    Aliased { old: PartnerId, new: PartnerId },
    /// 兩筆觀察認到同一位，沒拿到的那一筆另發了代號
    Contested(PartnerId),
    /// 後台的判定沒有採用：（送去的代號, 後台給的代號）
    VerdictIgnored(PartnerId, PartnerId),
    /// 過期世代的寫入
    StaleWrite,
}

impl fmt::Display for DirectoryNote {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("partner directory: ")?;
        match self {
            DirectoryNote::Minted(id) => write!(f, "minted {id}"),
            DirectoryNote::Switched { from, to, by } => write!(f, "key moved {from} -> {to} (step {by})"),
            DirectoryNote::Dropped(id, count) => write!(f, "dropped {count} old sessions of {id}"),
            DirectoryNote::Aliased { old, new } => write!(f, "alias {old} -> {new}"),
            DirectoryNote::Contested(id) => write!(f, "contested {id}"),
            DirectoryNote::VerdictIgnored(from, to) => write!(f, "verdict ignored {from} -> {to}"),
            DirectoryNote::StaleWrite => f.write_str("stale write ignored"),
        }
    }
}
