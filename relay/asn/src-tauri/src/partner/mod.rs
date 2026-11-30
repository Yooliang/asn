//! 夥伴代號接口（#2479 設計稿第 3 節）：認人一律拿 [`id::PartnerId`] 問 [`directory::PartnerDirectory`]。
//!
//! 名字只准兩類入口，進來當場換成代號，之後只傳代號：
//! 1. 打字：`@名字`、who 查詢、開新夥伴、改名時的撞名檢查、手寫設定。
//! 2. 寄信位址：`asn-cli` 與夥伴寄信的收件人（同時也收代號）。
//!
//! 電腦版換代號的程式集中在 `resolve.rs` 這一處。群組用群組名稱查（群組不是夥伴），照舊。
//!
//! 這裡只有型別、接口與可獨立成立的邏輯，**還沒接線**：現有程式沒有任何地方呼叫它，行為不變。
// 還沒人呼叫：接上之後拿掉這一行
#![allow(dead_code)]

pub(crate) mod directory;
pub(crate) mod id;
pub(crate) mod record;
// 名字入口要問電腦版的同名判斷（`bridge::name_gate::same_name`）；手機沒有 `bridge`，不編
#[cfg(desktop)]
pub(crate) mod resolve;
pub(crate) mod store;

#[cfg(all(test, desktop))]
mod tests;
