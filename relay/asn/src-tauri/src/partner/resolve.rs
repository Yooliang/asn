//! 名字入口：電腦版把「人或工具給的字」換成代號只在這一支，也只有這裡准比夥伴名字。
//! 入口只有兩類，換到代號之後一路只傳代號（括號是設計稿 2.9 的編號）：
//!
//! - 打字 → [`PartnerDirectory::resolve_typed`]：`@名字`（M1）、who 查詢（M4）、開新夥伴（M7）、
//!   改名與接進收發室時的撞名檢查（M8）、手寫設定（M11）。
//! - 寄信位址 → [`PartnerDirectory::resolve_address`]：`asn-cli` 寄信（M2）、夥伴的寄信工具（M3）、信件裡的指令指定的視窗（M10）、
//!   收發室 worker／hook／引擎登記檔回報的收件人（M12）。這一類同時也收代號。
//!
//! 群組用群組名稱查（M5、M6，群組不是夥伴），照舊、不經這裡；「沒指定收件人交給誰」（M9）改存代號，不是名字入口。
use super::directory::PartnerDirectory;
use super::id::PartnerId;
use super::record::Presence;
use crate::bridge::name_gate::same_name;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Resolve {
    One(PartnerId),
    NotFound,
    /// 兩位以上叫這個名字（依代號排）：不猜，交給呼叫端告訴使用者
    Ambiguous(Vec<PartnerId>),
}

impl PartnerDirectory {
    /// 打字入口：現名或顯示名對得上就算。不分在線與否
    pub fn resolve_typed(&self, input: &str) -> Resolve {
        verdict(self.named(input).into_iter().map(|(id, _)| id).collect())
    }

    /// 寄信位址入口。**只解本機收件**：回的是這台電腦目錄裡的夥伴；寄給別台的信由後台解析，不經這裡。
    /// `name` 是收件人的視窗名或代號（「節點/」那一段由呼叫端先拆掉）。
    ///
    /// 順序：信上的 `to_id` → `name` 本身就是代號 → 現在叫這個名字的夥伴。
    /// **有代號就以代號為準**：目錄不認得那個代號就是找不到，不退回用名字猜。
    /// 暫時代號（`t_`）不是收件地址：`to_id` 或 `name` 帶著它就是找不到。
    /// 用名字找時先看在線與待確認的，恰好一位就是它；一位都沒有才看離線的。同一層兩位以上回 `Ambiguous`。
    /// 找不到之後的轉寄規則在後台；解析出的夥伴仍要由呼叫端過既有的可轉交與白名單檢查。
    pub fn resolve_address(&self, to_id: Option<&PartnerId>, name: &str) -> Resolve {
        let typed_id = name.parse::<PartnerId>().ok();
        if to_id.is_some_and(PartnerId::is_temporary) || typed_id.as_ref().is_some_and(PartnerId::is_temporary) {
            return Resolve::NotFound;
        }
        let Some(id) = to_id.or(typed_id.as_ref()) else {
            let (live, offline): (Vec<_>, Vec<_>) = self.named(name).into_iter().partition(|(_, p)| !matches!(p, Presence::Offline { .. }));
            let pool = if live.is_empty() { offline } else { live };
            return verdict(pool.into_iter().map(|(id, _)| id).collect());
        };
        let hit = self.read().row(id).map(|r| r.partner.id.clone());
        hit.map_or(Resolve::NotFound, Resolve::One)
    }

    /// 現名或顯示名是這個字的每一位
    fn named(&self, input: &str) -> Vec<(PartnerId, Presence)> {
        let state = self.read();
        let hits = state.rows.values().filter(|r| same_name(r.raw.text(), input) || same_name(r.partner.display.text(), input));
        hits.map(|r| (r.partner.id.clone(), r.partner.presence)).collect()
    }
}

/// 對到幾位換成結果；多於一位依代號排
fn verdict(mut hits: Vec<PartnerId>) -> Resolve {
    hits.sort_by_key(|id| id.to_string());
    match hits.len() {
        0 => Resolve::NotFound,
        1 => Resolve::One(hits.remove(0)),
        _ => Resolve::Ambiguous(hits),
    }
}
