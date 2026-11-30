//! 目錄的持久化：目前只有檔名與外層型別，**不讀寫任何檔**。
//!
//! 以對話編號為鍵的 `partner-sessions.json` 沿用、格式不變，現在仍由 `bridge::partner_store` 讀寫，之後併進這裡。
//! 鍵一律是代號；舊的、以名字為鍵的檔不搬資料。
use super::id::PartnerId;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// 目錄檔檔名（在橋工作目錄）
pub const PARTNER_DIRECTORY_FILE: &str = "partner-directory.json";

/// 目錄檔的外層；每位夥伴要存哪些欄位，接上寫檔時才定。
/// 接上讀檔時，別名要逐筆經 `State::load_alias` 放進目錄：沒成環的鏈怎麼排結果都一樣，會繞成環的那一筆不放。
/// 不用 `State::set_alias`：它是給新判定的，會拿掉目標的出邊
#[derive(Default, Serialize, Deserialize)]
#[serde(from = "RawDirectoryFile")]
pub(super) struct DirectoryFile {
    pub(super) version: u32,
    /// 舊代號 → 新代號
    pub(super) aliases: HashMap<PartnerId, PartnerId>,
    /// 讀檔時略過幾筆壞別名（不寫進檔）：接上讀檔時照 `partner_store` 記一行 log
    #[serde(skip_serializing)]
    pub(super) skipped: usize,
}

/// 讀檔用的原樣：別名一筆一筆認，壞一筆不連累整份
#[derive(Deserialize)]
struct RawDirectoryFile {
    version: u32,
    aliases: HashMap<String, serde_json::Value>,
}

impl From<RawDirectoryFile> for DirectoryFile {
    fn from(raw: RawDirectoryFile) -> Self {
        let total = raw.aliases.len();
        let aliases: HashMap<PartnerId, PartnerId> = raw
            .aliases
            .into_iter()
            .filter_map(|(old, new)| Some((old.parse::<PartnerId>().ok()?, new.as_str()?.parse::<PartnerId>().ok()?)))
            .collect();
        DirectoryFile { version: raw.version, skipped: total - aliases.len(), aliases }
    }
}
