//! 夥伴的代號與名字型別。
//!
//! - [`PartnerId`] 是唯一鍵：`p_`（後台給的夥伴編號）或 `t_`（目錄發的暫時代號），後面接 20 個小寫十六進位字元。
//!   只由目錄與 wire 解析（`parse`、`Deserialize`）產生。
//! - [`DisplayName`] 只拿來顯示：刻意不實作 `Eq`／`Hash`／`Ord`／`Borrow<str>`／`Deref`，拿它當鍵或比對會編譯不過。
//! - [`RawName`] 是 Claude 視窗現名：建構子只有 `partner` 模組能用，只在「送進視窗、`-n` 參數」的邊界取得。
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::fmt;
use std::str::FromStr;
use std::sync::Arc;

/// 夥伴代號（唯一鍵）
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct PartnerId(Arc<str>);

/// `p_` 的格式問既有的 `relay::valid_partner_id`；`t_` 後面的規則相同
impl FromStr for PartnerId {
    type Err = ();
    fn from_str(s: &str) -> Result<Self, ()> {
        let temporary = |rest: &str| rest.len() == 20 && rest.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
        let ok = crate::relay::valid_partner_id(s) || s.strip_prefix("t_").is_some_and(temporary);
        if ok { Ok(PartnerId(Arc::from(s))) } else { Err(()) }
    }
}

impl fmt::Display for PartnerId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl Serialize for PartnerId {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for PartnerId {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let text = String::deserialize(d)?;
        text.parse::<PartnerId>().map_err(|()| serde::de::Error::custom("夥伴代號格式不對"))
    }
}

/// 對話編號（引擎產生）：只當本機認人的佐證與接回對話的參數，不是身分。
/// 這裡只擋空字串；完整格式檢查目前在 `bridge::roster::valid_session_id`（手機不編那支），併持久化時收成一份。
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct SessionId(Arc<str>);

impl FromStr for SessionId {
    type Err = ();
    fn from_str(s: &str) -> Result<Self, ()> {
        if s.is_empty() { Err(()) } else { Ok(SessionId(Arc::from(s))) }
    }
}

impl fmt::Display for SessionId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// 顯示名
#[derive(Clone)]
pub struct DisplayName(Arc<str>);

impl DisplayName {
    pub(super) fn new(text: &str) -> Self {
        DisplayName(Arc::from(text))
    }
    /// 只給名字入口（`resolve.rs`）比對
    pub(super) fn text(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for DisplayName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl Serialize for DisplayName {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0)
    }
}

/// Claude 視窗現名
#[derive(Clone)]
pub struct RawName(String);

impl RawName {
    pub(super) fn new(text: &str) -> Self {
        RawName(text.to_string())
    }
    /// 只給名字入口（`resolve.rs`）比對
    pub(super) fn text(&self) -> &str {
        &self.0
    }
}

/// 送進視窗、組 `-n` 參數時用
impl fmt::Display for RawName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
