//! 夥伴視窗卡在確認框超過 5 分鐘的保底通知（#2256）：寄兩份。
//! 判斷在 launch/stuck_prompt.rs（背景讀畫面放進佇列），這裡只負責送：
//! - 給擁有者：後台 waiting_notice（kind=stuck_prompt，內文由後台寫「…卡在確認框超過 5 分鐘」，附擷取的那一段畫面，最多 600 字）。
//! - 給夥伴本人：寄一封給自己這台電腦、指定那個視窗的信，橋收到後照一般來信轉進視窗（和 partner_ops 的 tell 同一條路）。
//!   主代理不知道自己的子代理卡在確認框（確認框只顯示在終端上給人按），所以即使手機已經有權限確認，這份仍要寄。
//! 兩份各自記有沒有送成：一份失敗只重試那一份，隔一分鐘再試，過一小時放棄；失敗原因只進 log。
use super::super::login_alert::login_window_text;
use super::*;
use crate::launch::stuck_prompt::{StuckPrompt, PARTNER_SWITCH_TEXT, PARTNER_TEXT};

const RETRY_MS: u64 = 60_000;
/// 排了這麼久還沒送成就放棄（太晚的通知只會讓人困惑）
const GIVE_UP_MS: u64 = 3_600_000;
/// 等著送的最多幾筆
const TODO_MAX: usize = 50;

pub(super) struct StuckItem {
    p: StuckPrompt,
    at: u64,
    owner_done: bool,
    partner_done: bool,
}

impl Core {
    /// 背景讀畫面排進佇列的卡住視窗；沒有桌面或測試時為空
    fn stuck_prompts() -> Vec<StuckPrompt> {
        #[cfg(all(feature = "gui", not(test)))]
        {
            return crate::launch::stuck_prompt::take_pending();
        }
        #[allow(unreachable_code)]
        Vec::new()
    }

    pub async fn stuck_prompt_tick(&mut self, now: u64) {
        if self.cfg.respond.is_some() {
            return;
        }
        for p in Self::stuck_prompts() {
            self.stuck_prompt_enqueue(now, p);
        }
        if now < self.stuck_retry_at {
            return;
        }
        self.stuck_prompt_send(now).await;
    }

    pub(in crate::bridge) fn stuck_prompt_enqueue(&mut self, now: u64, p: StuckPrompt) {
        if self.stuck_todo.len() < TODO_MAX {
            self.stuck_todo.push(StuckItem { p, at: now, owner_done: false, partner_done: false });
        }
    }

    pub(in crate::bridge) async fn stuck_prompt_send(&mut self, now: u64) {
        let mut todo = std::mem::take(&mut self.stuck_todo);
        let mut failed = false;
        for item in todo.iter_mut() {
            if !item.owner_done {
                item.owner_done = self.stuck_notice_owner(&item.p).await;
                failed |= !item.owner_done;
            }
            if !item.partner_done {
                item.partner_done = self.stuck_notice_partner(&item.p).await;
                failed |= !item.partner_done;
            }
        }
        todo.retain(|i| {
            let done = i.owner_done && i.partner_done;
            if !done && now.saturating_sub(i.at) > GIVE_UP_MS {
                self.log.line(&format!("stuck-prompt window={}: 過了一小時還沒送成，不再通知", i.p.name));
                return false;
            }
            !done
        });
        if failed && !todo.is_empty() {
            self.stuck_retry_at = now + RETRY_MS;
        }
        self.stuck_todo = todo;
    }

    /// 給擁有者
    async fn stuck_notice_owner(&self, p: &StuckPrompt) -> bool {
        let mut body = json!({ "window": login_window_text(&DisplayName::new(&p.name)), "kind": "stuck_prompt", "detail": p.excerpt, "tool": Value::Null });
        if let Some(id) = &p.partner {
            body["partner_id"] = json!(id);
        }
        self.owner_waiting_notice("stuck-prompt owner", &p.name, body).await
    }

    /// 寄一則 waiting_notice 給擁有者（`tag`、`label` 只寫進紀錄）。回 true＝做完了：送成、後台查不到擁有者、
    /// 舊後台不認得這個種類（400／404）或拒絕（403），再試也一樣；false＝稍後再試
    pub(super) async fn owner_waiting_notice(&self, tag: &str, label: &str, body: Value) -> bool {
        match self.relay.waiting_notice(body).await {
            Ok((200, v)) => {
                let notify = v.get("notify").and_then(Value::as_str).unwrap_or("");
                self.log.line(&format!("{tag} window={label} notify={notify}"));
                if notify == "rate_limited" {
                    // 每節點每小時的共用名額用完：不算寄過，下一輪再試，直到放棄期限
                    self.log.line(&format!("{tag} window={label}: 被限頻（這個節點每小時的通知名額用完），稍後再試"));
                    return false;
                }
                matches!(notify, "sent" | "skipped")
            }
            Ok((403, _)) => {
                // 後台拒絕（不是舊後台不認得）：可能是這台電腦的金鑰失效或被擋，要查，所以和 400／404 分開寫
                self.log.line(&format!("{tag} window={label}: 後台回 403（被拒絕，請查這台電腦的金鑰與權限），只留本機紀錄"));
                true
            }
            Ok((status @ (400 | 404), _)) => {
                self.log.line(&format!("{tag} window={label}: 後台回 {status}（舊後台不認得這個種類），只留本機紀錄"));
                true
            }
            Ok((status, _)) => {
                self.log.line(&format!("{tag} window={label}: 後台回 {status}，稍後再試"));
                false
            }
            Err(e) => {
                self.log.line(&format!("{tag} failed window={label}: {e}"));
                false
            }
        }
    }

    async fn stuck_notice_partner(&self, p: &StuckPrompt) -> bool {
        let text = if p.switch_model { PARTNER_SWITCH_TEXT } else { PARTNER_TEXT };
        let body = json!({ "to_node": self.cfg.node, "to_agent": p.name, "body": text, "from_agent": self.cfg.mailbox_name, "expects_reply": false });
        match self.relay.api("send", Some(body)).await {
            Ok(_) => {
                self.log.line(&format!("stuck-prompt partner window={} sent", p.name));
                true
            }
            Err(e) => {
                self.log.line(&format!("stuck-prompt partner failed window={}: {e}", p.name));
                false
            }
        }
    }
}
