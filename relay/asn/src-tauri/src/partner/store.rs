//! 目錄的持久化：目前只有檔名與外層型別，**不讀寫任何檔**。
//!
//! 以對話編號為鍵的 `partner-sessions.json` 沿用、格式不變，現在仍由 `bridge::partner_store` 讀寫，之後併進這裡。
//! 鍵一律是代號；舊的、以名字為鍵的檔不搬資料。
use super::id::PartnerId;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// 目錄檔檔名（在橋工作目錄）
pub const DIRECTORY_FILE: &str = "partner-directory.json";

/// 目錄檔的外層；每位夥伴要存哪些欄位，接上寫檔時才定
#[derive(Default, Serialize, Deserialize)]
pub(super) struct DirectoryFile {
    pub(super) version: u32,
    /// 舊代號 → 新代號
    pub(super) aliases: HashMap<PartnerId, PartnerId>,
}
