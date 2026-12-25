//! 工作者的失敗處理：失敗原因轉成給寄件人的說明、記健康狀態、通知設定裡指定的人。
use super::*;

impl Worker {
    // ---- 失敗 → 狀態＋給寄件人的說明 ----
    pub(super) fn explain(&self, e: &WorkerError) -> String {
        let cfg = &self.i.cfg;
        let name = &cfg.name;
        let how = if cfg.protocol == "agy-stream" { "請在終端機執行 agy 完成 Google 瀏覽器登入".to_string() } else { format!("請在那台電腦登入 {}", crate::bridge::engines::rpc::command_name(&cfg.command)) };
        let safe = redact(&e.message);
        let clip = |n: usize| safe.chars().take(n).collect::<String>();
        match e.code {
            "auth" => format!("{name} 需要登入：帳號登入失效或還沒登入。{how}，好了再寄一次。"),
            "quota" => format!("{name} 的額度用完了（或被限流），請稍後再試。"),
            "timeout" => format!("{name} 處理這封信太久沒有動靜（超過 {} 分鐘），已中止這一輪。", (cfg.turn_timeout_ms as f64 / 60000.0).round() as u64),
            "turn-too-long" => format!("{name} 處理這封信超過整輪上限（{} 分鐘），已中止這一輪。事情太長的話，請拆小一點再寄。", (cfg.turn_max_ms as f64 / 60000.0).round() as u64),
            "violation" => format!("{name} 想做不被允許的事：{}（{}）。已立刻中止這一輪；若是寫檔，檔案可能已經被寫入。", redact(&e.summary.clone().unwrap_or_default()), redact(&e.message)),
            "stopped" => format!("{name} 工作者被停止，這封信沒有處理完。"),
            "crash" => {
                if e.spawn_failed {
                    format!("{name} 工作者起不來：{}", clip(200))
                } else {
                    format!("{name} 工作者中途結束了：{}", clip(200))
                }
            }
            _ => format!("{name} 這一輪出錯：{}", clip(200)),
        }
    }

    pub(super) fn apply_failure(&self, e: WorkerError, job: Option<&Job>) -> WorkerError {
        let short: String = redact(&e.message).chars().take(120).collect();
        match e.code {
            "auth" => self.set_health(Health::LoginRequired, &short),
            "quota" => self.set_health(Health::Quota, &short),
            "crash" if e.spawn_failed => self.set_health(Health::Unavailable, &short),
            _ => {}
        }
        if e.code == "auth" || e.code == "quota" {
            self.notice_owners(e.code, &self.explain(&e), job);
        }
        e
    }

    /// 登入／額度問題：除了回給寄件人，也通知設定裡指定的人（ask.notify 的非寄件人項目），每種狀態一小時最多一次
    pub(super) fn notice_owners(&self, kind: &'static str, text: &str, job: Option<&Job>) {
        let explicit: Vec<Target> = self
            .i
            .cfg
            .ask
            .notify
            .iter()
            .filter_map(|t| if let NotifyTo::Fixed(t) = t { Some(t.clone()) } else { None })
            .filter(|t| !job.map(|j| j.sender_node == t.node && t.agent.as_ref().map(|a| *a == j.sender_agent).unwrap_or(true)).unwrap_or(false))
            .collect();
        if explicit.is_empty() {
            return;
        }
        {
            let mut s = self.st.lock().unwrap();
            if now_ms().saturating_sub(s.owner_notice_at.get(kind).copied().unwrap_or(0)) < OWNER_NOTICE_COOLDOWN_MS {
                return;
            }
            s.owner_notice_at.insert(kind, now_ms());
        }
        for t in &explicit {
            self.send_notice(t, format!("［工作者狀態］{text}"));
        }
    }
}
