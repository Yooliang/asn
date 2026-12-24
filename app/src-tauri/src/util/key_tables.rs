//! 以「字串編號」為鍵的表與集合的型別名（信件編號、告警類別、請求編號、對話編號…）。只是給型別一個講得出用途的名字，行為與原本的 `HashSet<String>`／`HashMap<String, V>`／`BTreeMap<String, V>` 完全相同。
//!
//! 這裡的鍵是信件編號（寄件匣的 client_id、回覆對象的信件編號）、系統告警的類別代號、請求編號、對話編號或授權類別，不是夥伴名，也不拿來認人。
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// 信件編號的集合（寄件匣的 client_id、待處理信件的編號等）。
pub type MailIdSet = HashSet<String>;

/// 以信件編號為鍵的表（例如「已放棄的回覆對象 → 原因」）。
pub type MailIdMap<V> = BTreeMap<String, V>;

/// 以信件編號為鍵的雜湊表（例如轉交中的信 → 目標）。
pub type MailIdTable<V> = HashMap<String, V>;

/// 系統告警類別代號（告警檔裡的 key）的集合。
pub type AlertKeySet = HashSet<String>;

/// 以系統告警類別代號為鍵的表（去重狀態、告警項目）。
pub type AlertKeyMap<V> = BTreeMap<String, V>;

/// 請求編號的集合（開視窗請求、授權詢問這類「一件事一個編號」的流水號）。
pub type RequestIdSet = HashSet<String>;

/// HTTP 標頭表（標頭名轉小寫 → 值）。只有測試用的假 HTTP 伺服器會用到。
#[cfg(test)]
pub type HttpHeaders = HashMap<String, String>;

/// 以請求編號為鍵的表（例如授權詢問編號 → 詢問內容）。
pub type RequestIdTable<V> = HashMap<String, V>;

/// 夥伴代號（字串形式）的集合：「同一位夥伴一次一件」「換班等前任」這類以代號為鍵的互斥記錄。
pub type PartnerIdSet = HashSet<String>;

/// 以對話編號（Claude 的 sessionId、ACP 的 sid）為鍵的雜湊表。
pub type SessionIdTable<V> = HashMap<String, V>;

/// 以終端編號（對照表裡每一列的編號）為鍵的表（排序過）。
pub type TermIdMap<V> = BTreeMap<String, V>;

/// 以終端編號為鍵的雜湊表。
pub type TermIdTable<V> = HashMap<String, V>;

/// 終端編號的集合（排序過）。
pub type TermIdKeys = BTreeSet<String>;

/// 終端編號的雜湊集合。
pub type TermIdSet = HashSet<String>;

/// Antigravity 工具步驟編號（step_index）的集合：同一步驟只在第一次出現時記錄。
pub type StepIdSet = HashSet<String>;

/// Codex 對話編號（thread id）的集合。
pub type ThreadIdSet = HashSet<String>;

/// 以 Codex 對話編號為鍵的表；只有測試用的假 app-server 會用到。
#[cfg(test)]
pub type ThreadIdTable<V> = HashMap<String, V>;

/// 網址查詢參數（參數名 → 已解碼的值）；只有測試用的假伺服器會用到。
#[cfg(test)]
pub type QueryParams = HashMap<String, String>;

/// 以原始碼檔的相對路徑為鍵的表；只有掃原始碼的守門測試會用到。
#[cfg(test)]
pub type SourcePathMap<V> = BTreeMap<String, V>;

/// 工具授權類別（讀取、寫入、執行…）的集合。
pub type GrantCategorySet = HashSet<String>;

/// 環境變數名（大寫）的集合。
pub type EnvNames = HashSet<String>;

/// 去重用的路徑鍵（路徑正規化後的字串）的集合。
pub type PathKeySet = HashSet<String>;

/// 以終端服務連線檔（socket 路徑）為鍵的表（同一個連線檔共用一份排隊與冷卻狀態）。
pub type MuxSocketMap<V> = BTreeMap<String, V>;

/// 以 Linux 發行版代號為鍵的表（內建 WezTerm 版本資料每個發行版一筆）。
pub type DistroTable<V> = BTreeMap<String, V>;

pub type ProfileTable<P> = HashMap<String, P>;

pub type RoomIdTable<V> = HashMap<String, V>;

pub type SeatIdTable<V> = HashMap<String, V>;
