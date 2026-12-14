//! 換帳號畫面自動選「繼續」（#2725 ②）的收發室這一端：問後台的帳號設定、把按完／按不完的通知寄給本人。
//! 判斷與交接在 launch/auto_continue.rs；按鍵在背景讀畫面那邊（launch/term/watch.rs），這裡不碰終端
use super::super::login_alert::login_window_text;
use super::*;
use crate::launch::auto_continue as auto;

const RETRY_MS: u64 = 60_000;
/// 排了這麼久還沒送成就放棄（太晚的通知只會讓人困惑）
const GIVE_UP_MS: u64 = 3_600_000;
/// 等著送的最多幾筆
const TODO_MAX: usize = 50;

#[derive(Default)]
pub(super) struct AutoNotices {
    todo: Vec<(auto::Notice, u64)>,
    retry_at: u64,
}

impl Core {
    pub async fn auto_continue_tick(&mut self, now: u64) {
        if self.cfg.respond.is_some() {
            return;
        }
        let (asks, refresh, notices) = Self::auto_pending();
        for ask in asks {
            let answer = self.account_flags().await;
            auto::push_answer(ask, answer);
        }
        if refresh {
            match self.account_flags().await {
                auto::Answer::Yes => auto::set_wanted(true),
                auto::Answer::No => auto::set_wanted(false),
                auto::Answer::Unknown => {}
            }
        }
        for notice in notices {
            self.auto_notice_enqueue(now, notice);
        }
        if now >= self.auto_notices.retry_at {
            self.auto_notice_send(now).await;
        }
    }

    /// 背景讀畫面排進佇列的事；沒有桌面或測試時為空
    fn auto_pending() -> (Vec<auto::Ask>, bool, Vec<auto::Notice>) {
        #[cfg(all(feature = "gui", not(test)))]
        {
            return (auto::take_asks(), auto::take_refresh(), auto::take_notices());
        }
        #[allow(unreachable_code)]
        (Vec::new(), false, Vec::new())
    }

    /// 問後台：換帳號畫面要不要自動選。問不到、舊後台不認得，都不是「開」
    pub(in crate::bridge) async fn account_flags(&self) -> auto::Answer {
        let res = self.relay.api("account_flags", None).await;
        if let Err(e) = &res {
            self.log.line(&format!("account-flags failed: {e}"));
        }
        auto::answer_of(&res)
    }

    pub(in crate::bridge) fn auto_notice_enqueue(&mut self, now: u64, notice: auto::Notice) {
        if self.auto_notices.todo.len() < TODO_MAX {
            self.auto_notices.todo.push((notice, now));
        }
    }

    pub(in crate::bridge) async fn auto_notice_send(&mut self, now: u64) {
        let mut failed = Vec::new();
        for (notice, at) in std::mem::take(&mut self.auto_notices.todo) {
            let kind = if notice.continued { "account_continued" } else { "account_stuck" };
            let mut body = json!({ "window": login_window_text(&DisplayName::new(&notice.label)), "kind": kind });
            if let Some(id) = &notice.partner_id {
                body["partner_id"] = json!(id);
            }
            if self.owner_waiting_notice("account-menu owner", &notice.label, body).await {
                continue;
            }
            if now.saturating_sub(at) > GIVE_UP_MS {
                self.log.line(&format!("account-menu owner window={}: 過了一小時還沒送成，不再通知", notice.label));
                continue;
            }
            failed.push((notice, at));
        }
        if !failed.is_empty() {
            self.auto_notices.retry_at = now + RETRY_MS;
        }
        self.auto_notices.todo = failed;
    }
}
