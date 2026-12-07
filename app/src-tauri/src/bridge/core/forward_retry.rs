//! 轉交連換 3 輪還是被擋之後，信不丟（#2945 ①）。
//! 以前：停止換輪後信仍是「轉交中」，120 秒到了走一般逾時，寄件人收到「轉交逾時」、信被 ack、從信箱消失。
//! 現在：信改成「轉交失敗，待重試」，留在信箱（不 ack）；退避重試，每次換一輪新的收發室對話、照橋存的原文重送。
//! 重試用盡才 ack 並通知寄件人最終失敗。已經送出過的信（收到過 SENT、或 hook 寫過已套用紀錄）永遠不重試，免得對方收到兩份。
//! 狀態只放記憶體：橋重啟後這封信還在信箱（沒 ack），會被重新拉到、從頭走一遍流程（重試次數歸零；若又走到失敗，寄件人會再收到一次第一則通知）。
//! 只管個人信；群組訊息沒有信箱可留，照舊走一般逾時。
use super::*;

/// 第 1 次失敗後 1 分鐘重試、再 5 分鐘、之後每 10 分鐘；總共重試 6 次（領隊 2026-12-08 定）
pub const RETRY_DELAYS_MS: [u64; 6] = [60_000, 300_000, 600_000, 600_000, 600_000, 600_000];

// ---- 給寄件人的兩句（領隊 2026-12-08 定稿；要改字只改這一區）----
/// 第一次進入待重試時寄（每封信只寄一次）
const FIRST_NOTICE: &str = "你寄給「{收件人}」的信轉交失敗，對方還沒收到；ASN 會自動再試，不用重寄。";
/// 重試用盡時寄
const FINAL_NOTICE: &str = "你寄給「{收件人}」的信多次轉交失敗，對方沒有收到；需要的話請重寄或改用其他方式聯絡。";
const WHO: &str = "{收件人}";

pub fn first_notice_text(recipient: &str) -> String {
    FIRST_NOTICE.replace(WHO, recipient)
}

pub fn final_notice_text(recipient: &str) -> String {
    FINAL_NOTICE.replace(WHO, recipient)
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Phase {
    /// 等到這個時間（毫秒）再重試
    Waiting(u64),
    /// 這一次重試是這個時間送出去的；等不到結果就算這次也失敗
    InFlight(u64),
}

struct Entry {
    /// 已經重試幾次
    tries: usize,
    phase: Phase,
}

#[derive(Default)]
pub(in crate::bridge) struct RetryBook {
    items: crate::key_tables::MailIdTable<Entry>,
    /// 收到過 SENT 的編號：永遠不重試
    sent: crate::key_tables::MailIdSet,
}

impl Core {
    /// 測試用：這封信在待重試名單裡、已經重試幾次（不在名單裡＝None）
    #[cfg(test)]
    pub(in crate::bridge) fn retry_tries(&self, id: &str) -> Option<usize> {
        self.rotate.retry.items.get(id).map(|e| e.tries)
    }

    /// 這封信在待重試名單裡（逾時檢查不可以處理它）
    pub(super) fn retry_holds(&self, id: &str) -> bool {
        self.rotate.retry.items.contains_key(id)
    }

    /// 這封信在待重試名單裡、而且還沒到重試時間（換輪重送時先不送它）
    pub(super) fn retry_waiting(&self, id: &str) -> bool {
        matches!(self.rotate.retry.items.get(id), Some(Entry { phase: Phase::Waiting(_), .. }))
    }

    /// 收到 SENT：這封信已經送出去了，從待重試拿掉，之後永遠不重試
    pub(super) fn retry_note_sent(&mut self, id: &str) {
        self.rotate.retry.items.remove(id);
        if self.rotate.retry.sent.len() >= 1000 {
            self.rotate.retry.sent.clear(); // 只有重送時才用得到，爆量時整批丟掉
        }
        self.rotate.retry.sent.insert(id.to_string());
    }

    /// 信結束了（成功、失敗、被移除）：從待重試拿掉
    pub(super) fn retry_forget(&mut self, id: &str) {
        self.rotate.retry.items.remove(id);
    }

    /// 已經送出過：收到過 SENT，或 hook 已經寫了已套用紀錄（原文替換）
    fn retry_already_sent(&self, id: &str) -> bool {
        self.rotate.retry.sent.contains(id) || super::forward_gate::read_applied(&self.cfg.work_dir, id).is_some()
    }

    /// 停止換輪之後又連續被擋：重試中的那幾封算這次又失敗；還沒進待重試的轉交中個人信進來，寄件人收到第一則通知
    pub(super) async fn retry_on_stop(&mut self) {
        let now = self.now;
        let flying: Vec<String> = self.rotate.retry.items.iter().filter(|(_, e)| matches!(e.phase, Phase::InFlight(_))).map(|(id, _)| id.clone()).collect();
        for id in flying {
            self.retry_attempt_failed(&id, now);
        }
        let fresh: Vec<Pending> = self
            .pending
            .iter()
            .filter(|p| p.state == State::Forwarding && p.room.is_none() && !self.retry_holds(&p.id) && self.fwd_text.contains_key(p.id.as_str()) && !self.retry_already_sent(&p.id))
            .cloned()
            .collect();
        for p in fresh {
            self.rotate.retry.items.insert(p.id.clone(), Entry { tries: 0, phase: Phase::Waiting(now + RETRY_DELAYS_MS[0]) });
            self.log.line(&format!("forward-retry id={} to={}: still blocked after {} fresh conversations, kept in the mailbox and will retry (1/{} in {}s)", p.id, p.target, super::rotate::ROTATE_MAX_CHAIN, RETRY_DELAYS_MS.len(), RETRY_DELAYS_MS[0] / 1000));
            self.retry_tell_sender(&p, &first_notice_text(&p.target), "first").await;
        }
    }

    /// 這一次重試失敗：還有次數就排下一次，用盡就等 tick 收尾
    fn retry_attempt_failed(&mut self, id: &str, now: u64) {
        let Some(e) = self.rotate.retry.items.get_mut(id) else { return };
        if e.tries >= RETRY_DELAYS_MS.len() {
            e.phase = Phase::Waiting(now); // 用盡：下一個 tick 收尾
            return;
        }
        let gap = RETRY_DELAYS_MS[e.tries];
        e.phase = Phase::Waiting(now + gap);
        let tries = e.tries;
        self.log.line(&format!("forward-retry id={id}: attempt {tries}/{} failed, next retry in {}s", RETRY_DELAYS_MS.len(), gap / 1000));
    }

    /// 每個 tick：重試送出後等不到結果的算失敗；到了時間的重試（換一輪新對話、照原文重送）；用盡的收尾
    pub async fn forward_retry_tick(&mut self, now: u64) {
        if self.rotate.retry.items.is_empty() {
            return;
        }
        self.now = now;
        let timeout = self.cfg.forward_timeout_ms;
        let stale: Vec<String> = self.rotate.retry.items.iter().filter(|(_, e)| matches!(e.phase, Phase::InFlight(t) if now.saturating_sub(t) > timeout)).map(|(id, _)| id.clone()).collect();
        for id in stale {
            self.retry_attempt_failed(&id, now);
        }
        let mut due: Vec<String> = self.rotate.retry.items.iter().filter(|(_, e)| matches!(e.phase, Phase::Waiting(t) if now >= t)).map(|(id, _)| id.clone()).collect();
        due.sort();
        let mut launch = false;
        for id in due {
            let Some(tries) = self.rotate.retry.items.get(&id).map(|e| e.tries) else { continue };
            if self.retry_already_sent(&id) {
                self.retry_forget(&id); // 已經送出過：永遠不重試（正常會在收到 SENT 時就拿掉，這裡是保險）
                continue;
            }
            if tries >= RETRY_DELAYS_MS.len() || !self.fwd_text.contains_key(id.as_str()) {
                self.retry_give_up(&id).await;
                continue;
            }
            if let Some(e) = self.rotate.retry.items.get_mut(&id) {
                e.tries += 1;
                e.phase = Phase::InFlight(now);
            }
            self.log.line(&format!("forward-retry id={id}: attempt {}/{}: replacing the mailbox worker conversation and resending the original text", tries + 1, RETRY_DELAYS_MS.len()));
            launch = true;
        }
        if launch {
            // 換一輪新的對話：新的 worker 起來後 rotate_resend 照橋存的原文重送（等待中、還沒到時間的不送）
            self.rotate.mark_resend();
            self.sink.kill();
        }
    }

    /// 重試用盡（或原文已經不在）：這才 ack、移除，並通知寄件人最終失敗
    async fn retry_give_up(&mut self, id: &str) {
        self.rotate.retry.items.remove(id);
        let Some(i) = self.idx(id) else { return };
        let p = self.pending[i].clone();
        self.pending[i].state = State::Done;
        self.parser.forget(id);
        self.fwd_text.remove(id);
        self.write_inflight();
        // 收發室沒回報，但對方已經回了這封（或已寄信給原寄件人）＝其實有轉到：不寄通知
        if self.replied_directly(id) || self.sent_to_sender(&p) {
            self.log.line(&format!("forward-retry id={id}: gave up but {} already replied: no notice", p.target));
            self.ack_ids(&[id.to_string()]).await;
            self.remove(id);
            return;
        }
        self.count_forward_fail("mail-retry-exhausted", id, &DisplayName::new(&p.target));
        self.log.line(&format!("ERROR forward-retry id={id} to={}: all {} retries failed, acked and told the sender", p.target, RETRY_DELAYS_MS.len()));
        self.retry_tell_sender(&p, &final_notice_text(&p.target), "final").await;
        self.ack_ids(&[id.to_string()]).await;
        self.remove(id);
    }

    /// 寄一則給寄件人：收發室自己寄的通知（寄件人是系統通知、或這封信本身就是通知時不寄，同「轉交逾時」）
    async fn retry_tell_sender(&mut self, p: &Pending, text: &str, which: &str) {
        if Self::is_system_notice(&p.from_agent) || self.bounce_notices.contains(p.id.as_str()) {
            self.log.line(&format!("forward-retry id={}: {which} notice to the sender not sent: the mail is a notice itself", p.id));
        } else if !self.send_back(&Origin::of(p), text, None, None).await {
            self.log.line(&format!("forward-retry id={}: {which} notice to the sender could not be delivered", p.id));
        }
    }
}
