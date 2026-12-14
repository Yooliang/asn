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
    /// 發了一個新代號
    Minted(PartnerId),
    /// 一把鍵換到另一位身上；`by` 是接手那位在第幾步被認出來
    Switched { from: PartnerId, to: PartnerId, by: u8 },
    /// 一位換了代號（後台說這個編號併掉了，或屬於別台）
    Rekeyed { from: PartnerId, to: PartnerId },
    /// 超過每位的段數上限，丟掉這一位的幾段
    Dropped(PartnerId, usize),
    /// 兩筆觀察認到同一位，沒拿到的那一筆另發了代號
    Contested(PartnerId),
    /// 喚醒沒有列的離線夥伴前，記下「這段對話屬於這一位」（後台名冊指認的）
    Inherited(PartnerId),
    /// 上一項被拒絕：這段對話已經記在別位名下，或對話編號格式不對
    InheritRefused(PartnerId),
    /// 過期世代的寫入
    StaleWrite,
}

impl fmt::Display for DirectoryNote {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("partner directory: ")?;
        match self {
            DirectoryNote::Minted(id) => write!(f, "minted {id}"),
            DirectoryNote::Switched { from, to, by } => write!(f, "key moved {from} -> {to} (step {by})"),
            DirectoryNote::Rekeyed { from, to } => write!(f, "rekeyed {from} -> {to}"),
            DirectoryNote::Dropped(id, count) => write!(f, "dropped {count} old sessions of {id}"),
            DirectoryNote::Contested(id) => write!(f, "contested {id}"),
            DirectoryNote::Inherited(id) => write!(f, "inherited a session for {id}"),
            DirectoryNote::InheritRefused(id) => write!(f, "inherit refused for {id}"),
            DirectoryNote::StaleWrite => f.write_str("stale write ignored"),
        }
    }
}
