//! 套用後台的回覆之前先核對代號（#2479）。
//! 後台回的併號（replaced）與不收（refused）會改掉目錄裡的代號，所以套用前先對照這一輪實際送出去的內容：
//! - `from` 必須是這一輪送給後台的代號之一；
//! - `to` 不能是名單上其他視窗現用的代號。
//! 對不上的那一筆略過，記一行 log（只寫代號）；其餘照常套用。
use super::*;
use crate::bridge::roster::PartnerAnswer;
use serde_json::Value;

/// 這一輪請求內容裡實際帶出去的代號
pub(in crate::bridge::core) fn sent_codes(body: &Value) -> HashSet<PartnerId> {
    body["windows"].as_array().into_iter().flatten().filter_map(|w| w["partner_id"].as_str()?.parse().ok()).collect()
}

impl Core {
    /// 核對後台的答覆：留下可以套用的，略過的記一行 log
    pub(in crate::bridge::core) fn vet_partner_answer(&mut self, answer: PartnerAnswer, sent: &HashSet<PartnerId>) -> PartnerAnswer {
        let in_use: HashSet<PartnerId> = self.roster.iter().filter_map(|w| w.partner_id.clone()).chain(self.identity.asn.clone()).collect();
        let mut skipped: Vec<String> = Vec::new();
        let mut skipped_to: Vec<PartnerId> = Vec::new();
        let mut replaced = Vec::new();
        for (from, to) in answer.replaced {
            if sent.contains(&from) && (from == to || !in_use.contains(&to)) {
                replaced.push((from, to));
            } else {
                skipped.push(format!("replaced {from} -> {to}"));
                skipped_to.push(to);
            }
        }
        let mut refused = Vec::new();
        for from in answer.refused {
            if sent.contains(&from) {
                refused.push(from);
            } else {
                skipped.push(format!("refused {from}"));
            }
        }
        // 略過的那一筆指定的新代號，不當成後台收下了我們的哪一位（那個代號這一輪若有送出去就照舊）
        let accepted = answer.accepted.into_iter().filter(|id| !skipped_to.contains(id) || sent.contains(id)).collect();
        self.note_skipped_answer(skipped);
        PartnerAnswer { accepted, replaced, refused }
    }

    /// 略過的內容和上一輪一樣就不再記（後台每輪回同一句時不洗版）；沒有略過的就清掉，下次再出現會再記
    fn note_skipped_answer(&mut self, skipped: Vec<String>) {
        let line = skipped.join(", ");
        if line == self.identity.skipped_told {
            return;
        }
        if !skipped.is_empty() {
            self.log.line(&format!("partner_sync answer entries skipped after code check: {line}"));
        }
        self.identity.skipped_told = line;
    }
}
