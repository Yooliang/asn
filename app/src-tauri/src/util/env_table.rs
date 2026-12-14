//! 子程序的環境變數表（名字 → 值）的型別名。只是給型別一個講得出用途的名字，行為與原本的 `BTreeMap<String, String>`／`HashMap<String, String>` 完全相同。
//!
//! 環境變數名（`PATH`、`ASN_*`、`WEZTERM_*`…）不是夥伴名，這裡的鍵也不拿來認人。
use std::collections::{BTreeMap, HashMap};

/// 要交給子程序的環境（排序過的表，方便比對與測試）。
pub type EnvVars = BTreeMap<String, String>;

/// `child_env()` 這一類的環境表（無序，與原本的 `HashMap` 相同）。
pub type ChildEnv = HashMap<String, String>;
