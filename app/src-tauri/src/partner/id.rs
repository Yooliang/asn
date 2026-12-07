//! 夥伴的代號與名字型別。
//!
//! - [`PartnerId`] 是唯一鍵：`p_` 後面接 20 個小寫十六進位字元。正式編號由後台發（`partner_claim`，#2903）。
//!   這台電腦的目錄新發的（[`PartnerId::random`]）只是暫時編號，只在本機、不上報；向後台要到正式編號之後才換過去。
//!   舊版自己發、後台收下過的編號照用。其他地方只能經 wire 解析（`parse`、`Deserialize`）取得。
//! - [`DisplayName`] 拿來顯示：刻意不實作 `Eq`／`Hash`／`Ord`／`Borrow<str>`／`Deref`，型別本身當不了鍵、也不能直接比。
//!   經 `to_string` 取出字串再比是做得到的（設計允許），型別不擋那一步。
//! - [`RawName`] 是 Claude 視窗現名：建構子只有 `partner` 模組能用，只在「送進視窗、`-n` 參數」的邊界取得。
//! - [`SourceName`] 是來源讀到的現名原文：只進不出，誰都能放進來，只有 `partner` 模組讀得到。
//! - [`Address`] 是寄信位址原文（信上的收件人、寄件人那一串字）：同樣只進不出，要換成代號只准經 `resolve.rs` 的位址入口。
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::fmt;
use std::str::FromStr;
use std::sync::Arc;

/// 夥伴代號（唯一鍵）
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct PartnerId(Arc<str>);

impl PartnerId {
    /// 一個亂數代號：只有目錄發新代號時用（撞號由呼叫端檢查）
    pub(super) fn random() -> Self {
        let mut raw = [0u8; 10];
        getrandom::fill(&mut raw).expect("系統亂數不可用");
        PartnerId(Arc::from(format!("p_{}", crate::hex_lower::hex_of(&raw))))
    }
}

/// 格式規則只有既有的 `relay::valid_partner_id` 那一份
impl FromStr for PartnerId {
    type Err = ();
    fn from_str(s: &str) -> Result<Self, ()> {
        if crate::relay::valid_partner_id(s) { Ok(PartnerId(Arc::from(s))) } else { Err(()) }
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
    /// 任何地方都能把一段字當顯示名（例如 `Window::display`）；型別本身沒有 `Eq`／`Hash`，所以放出建構不會讓它變成鍵
    pub(crate) fn new(text: &str) -> Self {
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

/// 來源讀到的現名原文（[`super::record::Observation`] 用）：只進不出。
/// 刻意只有 `Clone`：不能顯示、序列化、比對或當鍵
#[derive(Clone)]
pub struct SourceName(String);

impl From<String> for SourceName {
    fn from(text: String) -> Self {
        SourceName(text)
    }
}

impl SourceName {
    /// 只給目錄拿去做顯示名與現名
    pub(super) fn text(&self) -> &str {
        &self.0
    }
}

/// 寄信位址原文（信上的收件人、寄件人那一串字）：只進不出。
/// 刻意只有 `Clone`：不能顯示、序列化、比對或當鍵；要找到是哪一位只准經名字入口（`resolve.rs`）
#[derive(Clone)]
pub struct Address(String);

impl From<String> for Address {
    fn from(text: String) -> Self {
        Address(text)
    }
}

impl Address {
    /// 只給名字入口（`resolve.rs`）解析
    pub(super) fn text(&self) -> &str {
        &self.0
    }
}
