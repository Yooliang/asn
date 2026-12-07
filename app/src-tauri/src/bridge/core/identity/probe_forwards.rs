//! 測試用（#2903）：扣信通知的轉交紀錄有兩份（`recent_forwards` 最近轉交、`held_open` 卡住中），換號時兩份都要搬。
//! 這裡讓兩份各有一筆收件夥伴是某個代號的紀錄、再逐份回報有沒有。
use super::*;

impl Core {
    /// 兩份轉交紀錄各記一筆，收件夥伴是 `id`
    pub(in crate::bridge) fn test_seed_forwards(&mut self, id: &PartnerId) {
        self.recent_forwards.push(held_notice::Forwarded::probe(id));
        self.held_open.push(held_notice::Forwarded::probe(id));
    }

    /// [最近轉交, 卡住中] 兩份各自有沒有收件夥伴是 `id` 的紀錄
    pub(in crate::bridge) fn test_forwards_of(&self, id: &PartnerId) -> [bool; 2] {
        [self.recent_forwards.iter().any(|f| f.is_to(id)), self.held_open.iter().any(|f| f.is_to(id))]
    }
}
