//! 待編號（#2903）：目錄第 5 步新發的代號只是「暫時編號」，正式編號由後台發（`partner_claim`）。
//!
//! - 這裡放待編號的登記簿（`State::claims`：暫時編號 → 要號鍵）與它的讀取、換號。寫入口 `claimed` 在 `bind.rs`（要先比世代）。
//! - 只有「新發的、而且有可認的鍵」的視窗登記；存檔讀進來的列、後台收下過的列都是舊號，不登記，照舊上報。
//! - 要號鍵是隨機 32 個小寫十六進位字元，登記後隨存檔一起落盤；同一把鍵向後台重送，回的是同一個編號。
//! - 待編號的視窗不上報（橋端 `is_fleeting` 把它算進去）；換成後台給的編號之後才開始上報。
use super::directory::{PartnerDirectory, State};
use super::id::PartnerId;

#[cfg(test)]
mod tests;

/// 要號鍵的長度（十六進位字元數）
const KEY_LEN: usize = 32;

/// 要號鍵格式：32 個小寫十六進位字元（存檔讀進來、送後台之前都用這一份判斷）
pub fn valid_claim_key(s: &str) -> bool {
    s.len() == KEY_LEN && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// 一把新的隨機要號鍵
fn new_claim_key() -> String {
    let mut raw = [0u8; KEY_LEN / 2];
    getrandom::fill(&mut raw).expect("系統亂數不可用");
    crate::hex_lower::hex_of(&raw)
}

/// `claimed` 的結果
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Claimed {
    /// 暫時編號已換成後台給的編號
    Done,
    /// 這個暫時編號已經不在待編號裡（視窗不見被清掉、已經換過）：什麼都沒改
    Gone,
    /// 後台給的編號已被目錄裡別一列用掉：什麼都沒改，維持待編號
    Taken,
    /// 世代過期、或存檔還沒讀成：什麼都沒改
    NotReady,
}

impl State {
    /// 這個代號是新發的而且有鍵：登記成待編號，產一把要號鍵（要存檔）
    pub(super) fn register_claim(&mut self, id: &PartnerId) {
        self.claims.insert(id.clone(), new_claim_key());
        self.dirty = true;
    }

    /// 後台給了 `real`：暫時編號 `temp` 整列換成它。`real` 已被別列用掉就不換
    pub(super) fn settle_claim(&mut self, temp: &PartnerId, real: &PartnerId) -> Claimed {
        if !self.claims.contains_key(temp) || !self.rows.contains_key(temp) {
            return Claimed::Gone;
        }
        if real != temp && self.knows(real) {
            return Claimed::Taken;
        }
        // 換號時 `rekey` 會一併拿掉 `temp` 的登記；`real == temp` 時它不動，登記自己拿
        if self.claims.remove(temp).is_some() {
            self.dirty = true;
        }
        self.rekey(temp, real);
        Claimed::Done
    }
}

#[cfg(test)]
impl PartnerDirectory {
    /// 測試用：模擬後台已經替待編號的視窗都發了編號（編號取要號鍵前 20 字，和 `claim_it` 的假後台一樣），換號走正式的 `claimed`。
    /// 回（暫時編號, 正式編號）
    pub fn test_settle_claims(&self, token: &crate::bridge::core::DirectoryToken, gen: u64) -> Vec<(PartnerId, PartnerId)> {
        let mut done = Vec::new();
        for (temp, key) in self.pending_claims(usize::MAX) {
            let Ok(real) = format!("p_{}", &key[..20]).parse::<PartnerId>() else { continue };
            if self.claimed(token, gen, &temp, &real) == Claimed::Done {
                done.push((temp, real));
            }
        }
        done
    }
}

impl PartnerDirectory {
    /// 這個代號現在是不是待編號
    pub fn is_pending(&self, id: &PartnerId) -> bool {
        self.read().claims.contains_key(id)
    }

    /// 還有沒有存檔還沒寫成的變動（要號之前要先落盤，沒落盤就不送）
    pub fn has_unsaved(&self) -> bool {
        self.read().dirty
    }

    /// 待編號的（暫時編號, 要號鍵），依代號排、最多 `limit` 筆；只列目錄裡還有那一列、而且視窗現在在的
    /// （已經關掉的不向後台要，免得後台多一位不存在的夥伴；它下次回來被認回同一列再要）
    pub fn pending_claims(&self, limit: usize) -> Vec<(PartnerId, String)> {
        let state = self.read();
        let here = |id: &PartnerId| state.rows.get(id).is_some_and(|r| !matches!(r.partner.presence, super::record::Presence::Offline { .. }));
        let mut all: Vec<(PartnerId, String)> = state.claims.iter().filter(|(id, _)| here(id)).map(|(id, key)| (id.clone(), key.clone())).collect();
        all.sort_by_key(|(id, _)| id.to_string());
        all.truncate(limit);
        all
    }
}
