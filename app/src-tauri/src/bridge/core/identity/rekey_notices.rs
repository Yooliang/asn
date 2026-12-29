//! 編號換了（向後台要到正式編號、後台併號）時，記在代號上的「提醒」跟著搬到新編號（#2903）：
//! 登入失效、等你回答（兩份都是「有對話編號就用對話編號當鍵，沒有才用代號」，所以只有沒有對話編號的視窗會受影響）、
//! 群組的寄送失敗冷卻、扣信通知的轉交紀錄。其餘以代號當鍵的表由 `move_to_new_ids` 與 `rekey_told` 搬。
//! 沒搬的後果：換號之後同一件事被當成新的又講一次，或舊號的冷卻留著、新號的失敗被當成第一次。
use super::*;

impl Core {
    /// 這一個代號換成另一個：提醒的記錄跟著換
    pub(super) fn rekey_reminders(&mut self, from: &PartnerId, to: &PartnerId) {
        self.login_alerts.rekey(from, to);
        self.wait_alerts.rekey(from, to);
        self.room_fail_notices = std::mem::take(&mut self.room_fail_notices).into_iter().map(|(k, v)| (k.rekeyed(from, to), v)).collect();
        self.recent_forwards.iter_mut().chain(self.held_open.iter_mut()).for_each(|f| f.rekey(from, to));
        for (at, _) in self.told_only.values_mut().filter(|(at, _)| at.as_ref() == Some(from)) {
            *at = Some(to.clone());
        }
    }

    pub(super) fn rekey_records(&self, changed: &[(PartnerId, PartnerId)]) {
        for (from, to) in changed {
            if let Err(e) = self.corr.rekey(from, to, self.now) {
                self.log.line(&format!("corr log not moved to the new partner id yet: {e}"));
            }
        }
        let Some(dir) = self.cfg.data_dir.clone().filter(|_| !changed.is_empty()) else { return };
        crate::bridge::usage_totals::owe_rekey(&dir, changed);
        let log = self.log.clone();
        tokio::task::spawn_blocking(move || {
            if let Err(e) = crate::bridge::usage_totals::settle_rekey(&dir) {
                log.line(&format!("usage totals not moved to the new partner id yet: {e}"));
            }
        });
    }
}

#[cfg(test)]
impl Core {
    /// 測試用：替這個代號記下四種提醒（登入失效與等你回答已通知過、群組寄送失敗在冷卻中、一封扣住的轉交），視窗都沒有對話編號
    pub(in crate::bridge) fn test_seed_reminders(&mut self, id: &PartnerId) {
        let now = self.now;
        self.login_alerts.mark_sent(&crate::bridge::login_alert::LoginWin::new("甲", None).of(Some(id.clone())), now);
        self.wait_alerts.mark_sent(&crate::bridge::wait_alert::Waiting { name: "甲".into(), partner: Some(id.clone()), session_id: None, waiting_for: None, since: 1 }, now);
        self.room_fail_notices.insert(fail_notice::NoticeKey::of("room-1", "", Some(id), ""), (now, 0));
        self.held_open.push(held_notice::Forwarded::probe(id));
    }

    /// 測試用：四種提醒現在各自算不算「屬於」這個代號（登入、等待＝再問一次不會重通知；群組冷卻＝鍵還在；轉交紀錄＝收件夥伴是它）
    pub(in crate::bridge) fn test_reminders_of(&mut self, id: &PartnerId) -> [bool; 4] {
        let now = self.now + 1;
        let login = self.login_alerts.due(now, &[crate::bridge::login_alert::LoginWin::new("甲", None).of(Some(id.clone()))]).is_empty();
        let wait = self.wait_alerts.due(now + 200_000, &[crate::bridge::wait_alert::Waiting { name: "甲".into(), partner: Some(id.clone()), session_id: None, waiting_for: Some("input needed".into()), since: 1 }]).is_empty();
        let room = self.room_fail_notices.contains_key(&fail_notice::NoticeKey::of("room-1", "", Some(id), ""));
        let held = self.held_open.iter().any(|f| f.is_to(id));
        [login, wait, room, held]
    }
}
