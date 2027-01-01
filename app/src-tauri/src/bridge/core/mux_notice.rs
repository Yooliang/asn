use super::*;
use crate::launch::mux_watch;

const RETRY_MS: u64 = 60_000;
/// 事故過了這麼久還沒通知成功就放棄（太晚的通知只會讓人困惑）
const GIVE_UP_MS: u64 = 600_000;

/// 接回結果的通知做完後過了這麼久還沒送成就放棄
const RESUME_GIVE_UP_MS: u64 = 3_600_000;

/// 「監看看不到終端服務」的通知過了這麼久還沒送成就放棄
const BLIND_GIVE_UP_MS: u64 = 3_600_000;

/// 後台收的夥伴名字長度上限（Edge 以 UTF-16 單位算）
const NAME_MAX_UNITS: usize = 64;
const NAME_EMPTY: &str = "未命名夥伴";

/// 接回結果通知用的名字：去頭尾空白；空的寫「未命名夥伴」；超過 64 個字就截短、結尾加「…」
fn tidy_name(shown: &DisplayName) -> String {
    let text = shown.to_string();
    let t = text.trim();
    if t.is_empty() {
        return NAME_EMPTY.to_string();
    }
    if t.encode_utf16().count() <= NAME_MAX_UNITS {
        return t.to_string();
    }
    crate::text_clip::clip_utf16(t, NAME_MAX_UNITS - 1) + "…"
}

impl Core {
    /// 監看連續看不到終端服務（launch/mux_watch 排了通知檔）：請後台寄一則通知給本人（同一台 24 小時一次由後台擋）。
    /// 舊後台（404）、參數不合（400）、節點停用（403）只記 log 不重試；寄送失敗隔一分鐘再試，過一小時放棄
    pub async fn mux_blind_tick(&mut self, now: u64) {
        if self.cfg.respond.is_some() || now < self.mux_blind_retry_at {
            return;
        }
        let dir = self.cfg.work_dir.clone();
        let Some(at) = mux_watch::read_blind(&dir) else { return };
        if crate::heartbeat::now_ms().saturating_sub(at) > BLIND_GIVE_UP_MS {
            self.log.line("mux-blind: 過了一小時，不再通知");
            mux_watch::clear_blind(&dir);
            return;
        }
        match self.relay.api_status("mux_blind_notice", json!({})).await {
            Ok((200, v)) => {
                let notify = v.get("notify").and_then(Value::as_str).unwrap_or("");
                self.log.line(&format!("mux-blind notify={notify}"));
                match notify {
                    "sent" | "skipped" | "rate_limited" => mux_watch::clear_blind(&dir),
                    _ => self.mux_blind_retry_at = now + RETRY_MS,
                }
            }
            Ok((status @ (400 | 403 | 404), _)) => {
                self.log.line(&format!("mux-blind: 後台回 {status}，只留本機紀錄"));
                mux_watch::clear_blind(&dir);
            }
            Ok((status, _)) => {
                self.mux_blind_retry_at = now + RETRY_MS;
                self.log.line(&format!("mux-blind: 後台回 {status}，稍後再試"));
            }
            Err(e) => {
                self.mux_blind_retry_at = now + RETRY_MS;
                self.log.line(&format!("mux-blind failed: {e}"));
            }
        }
    }

    /// 讀共用終端服務監看的名單（至多每 5 秒一次）：中斷後還沒接回來的、和最近還看得到的夥伴代號
    fn refresh_mux_pending(&mut self, now: u64) {
        if now.saturating_sub(self.mux_pending_at) < 5_000 {
            return;
        }
        self.mux_pending_at = now;
        let file = self.cfg.work_dir.join(mux_watch::STATE_FILE);
        let wall = crate::heartbeat::now_ms();
        let (lost, recent) = mux_watch::pending_split(&file, wall);
        self.mux_lost = lost.iter().map(|m| m.id.clone()).collect();
        self.mux_pending = lost.into_iter().chain(recent).map(|m| m.id).collect();
        // 確定自己結束的：忘掉它（不再等它接回），寄給它的信馬上退回「找不到」
        // 同一位又開起來、已經在名單上的不算（監看下一輪也會拿掉）
        let ended: Vec<mux_watch::Member> = mux_watch::exited_members(&file, wall).into_iter().filter(|m| self.window(Some(&m.id)).is_none()).collect();
        self.mux_exited = ended.iter().map(|m| m.id.clone()).collect();
        for m in ended {
            if self.known.contains(&m.id) {
                self.log.line(&format!("window {} exited on its own: forgotten, mail to it is bounced", m.label));
                self.known.forget(&m.id);
            }
            self.seen_run.remove(&m.id);
            self.missing.remove(&m.id);
        }
    }

    pub async fn mux_resume_notice_tick(&mut self, now: u64) {
        if self.cfg.respond.is_some() || now < self.mux_resume_notice_retry_at {
            return;
        }
        let dir = self.cfg.work_dir.clone();
        let Some(notice) = crate::launch::mux_round::read_resume_notice_full(&dir) else { return };
        let (count, resumed, failed, at) = (notice.count, notice.resumed, notice.failed.clone(), notice.at);
        if at > 0 && crate::heartbeat::now_ms().saturating_sub(at) > RESUME_GIVE_UP_MS {
            self.log.line(&format!("mux-resume-notice: 過了一小時，不再通知 count={count}"));
            crate::launch::mux_round::clear_resume_notice(&dir);
            return;
        }
        let failed: Vec<String> = failed.iter().map(|n| tidy_name(&DisplayName::new(n))).collect();
        let mut body = json!({ "count": count, "resumed": resumed, "failed": failed });
        if !notice.cause.is_empty() {
            let ok_names: Vec<String> = notice.resumed_names.iter().map(|n| tidy_name(&DisplayName::new(n))).collect();
            body["cause"] = json!(notice.cause);
            body["resumed_names"] = json!(ok_names);
            body["reasons"] = json!(notice.reasons);
            if at > 0 {
                body["at"] = json!(at);
            }
        }
        if !notice.renamed.is_empty() {
            body["renamed"] = json!(notice.renamed.iter().map(|n| tidy_name(&DisplayName::new(n))).collect::<Vec<String>>());
        }
        match self.relay.api_status("mux_resume_notice", body).await {
            Ok((200, v)) => {
                let notify = v.get("notify").and_then(Value::as_str).unwrap_or("");
                self.log.line(&format!("mux-resume-notice count={count} resumed={resumed} failed={} notify={notify}", failed.len()));
                match notify {
                    "sent" | "skipped" | "rate_limited" => crate::launch::mux_round::clear_resume_notice(&dir),
                    _ => self.mux_resume_notice_retry_at = now + RETRY_MS,
                }
            }
            Ok((status @ (400 | 403 | 404), _)) => {
                self.log.line(&format!("mux-resume-notice: 後台回 {status}，只留本機提示 count={count}"));
                crate::launch::mux_round::clear_resume_notice(&dir);
            }
            Ok((status, _)) => {
                self.mux_resume_notice_retry_at = now + RETRY_MS;
                self.log.line(&format!("mux-resume-notice: 後台回 {status}，稍後再試"));
            }
            Err(e) => {
                self.mux_resume_notice_retry_at = now + RETRY_MS;
                self.log.line(&format!("mux-resume-notice failed: {e}"));
            }
        }
    }

    pub async fn mux_notice_tick(&mut self, now: u64) {
        self.refresh_mux_pending(now);
        if self.cfg.respond.is_some() || now < self.mux_notice_retry_at {
            return;
        }
        let dir = self.cfg.work_dir.clone();
        let Some((count, resumed, at)) = mux_watch::read_notice(&dir) else { return };
        let wall = crate::heartbeat::now_ms();
        if at > 0 && wall.saturating_sub(at) > GIVE_UP_MS {
            self.log.line(&format!("mux-notice: 事故已過十分鐘，不再通知 count={count}"));
            mux_watch::clear_notice(&dir);
            return;
        }
        if self.send_mux_notice(json!({ "count": count, "resumed": resumed }), &format!("count={count} resumed={resumed}"), now).await {
            mux_watch::clear_notice(&dir);
        }
    }

    pub async fn crash_notice_tick(&mut self, now: u64) {
        if self.cfg.respond.is_some() || now < self.mux_notice_retry_at {
            return;
        }
        let dir = self.cfg.work_dir.clone();
        let Some(crashed) = mux_watch::read_crash_notice(&dir) else { return };
        let (count, resumed) = (crashed.names.len(), crashed.resumed);
        if crate::heartbeat::now_ms().saturating_sub(crashed.at) > GIVE_UP_MS {
            self.log.line(&format!("mux-notice: crash notice older than ten minutes, dropped count={count}"));
            return mux_watch::clear_crash_notice(&dir, &crashed);
        }
        let names: Vec<String> = crashed.names.iter().map(|n| tidy_name(&DisplayName::new(n))).collect();
        if self.send_mux_notice(json!({ "count": count, "resumed": resumed, "names": names }), &format!("count={count} resumed={resumed} crashed"), now).await {
            mux_watch::clear_crash_notice(&dir, &crashed);
        }
    }

    async fn send_mux_notice(&mut self, body: Value, said: &str, now: u64) -> bool {
        match self.relay.api_status("mux_down_notice", body).await {
            Ok((200, v)) => {
                let notify = v.get("notify").and_then(Value::as_str).unwrap_or("");
                self.log.line(&format!("mux-notice {said} notify={notify}"));
                if matches!(notify, "sent" | "skipped" | "rate_limited") {
                    return true;
                }
            }
            Ok((status @ (400 | 403 | 404), _)) => {
                self.log.line(&format!("mux-notice: 後台回 {status}，只留本機提示 {said}"));
                return true;
            }
            Ok((status, _)) => self.log.line(&format!("mux-notice: 後台回 {status}，稍後再試")),
            Err(e) => self.log.line(&format!("mux-notice failed: {e}")),
        }
        self.mux_notice_retry_at = now + RETRY_MS;
        false
    }
}
