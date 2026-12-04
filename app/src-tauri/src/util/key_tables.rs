//! 以「字串編號」為鍵的表與集合的型別名（信件編號、告警類別）。只是給型別一個講得出用途的名字，行為與原本的 `HashSet<String>`／`BTreeMap<String, V>` 完全相同。
//!
//! 這裡的鍵是信件編號（寄件匣的 client_id、回覆對象的信件編號）或系統告警的類別代號，不是夥伴名，也不拿來認人。
use std::collections::{BTreeMap, HashSet};

/// 信件編號的集合（寄件匣的 client_id、待處理信件的編號等）。
pub type MailIdSet = HashSet<String>;

/// 以信件編號為鍵的表（例如「已放棄的回覆對象 → 原因」）。
pub type MailIdMap<V> = BTreeMap<String, V>;

/// 系統告警類別代號（告警檔裡的 key）的集合。
pub type AlertKeySet = HashSet<String>;

/// 以系統告警類別代號為鍵的表（去重狀態、告警項目）。
pub type AlertKeyMap<V> = BTreeMap<String, V>;
