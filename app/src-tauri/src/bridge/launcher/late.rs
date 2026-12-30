use super::*;

const LATE_POLL_MS: u64 = 15_000;
pub(super) const LATE_WATCH_MS: u64 = 24 * HOUR_MS;

pub(super) const LATE_SENT: &str = "晚按確認後開好了，第一句話已經補送";
pub(super) const LATE_SPOKE: &str = "晚按確認後開好了；你已經在視窗裡說過話，第一句話就不再送";

pub(super) struct LateTicket {
    pub(super) l: Value,
    pub(super) name: String,
    pub(super) used: Option<String>,
    pub(super) session: String,
    pub(super) until: u64,
}

pub(super) fn system_late_window(session: &str) -> Option<bool> {
    let files = crate::launch::stuck_resume::live_claude_sessions(crate::heartbeat::now_ms())?;
    if !files.iter().any(|f| f.sid.as_deref() == Some(session)) {
        return None;
    }
    Some(crate::launch::resume::has_transcript(crate::claude_dirs::session_dirs().sibling("projects"), session, None))
}

fn first_message(l: &Value) -> Option<String> {
    l.get("first_message").and_then(Value::as_str).map(str::trim).filter(|m| !m.is_empty()).map(String::from)
}

impl Launcher {
    pub(super) async fn wait_for_window(&self, l: Value, hint: &str, used: Option<String>, session: Option<String>) -> Option<LateTicket> {
        let s = |k: &str| l.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let name = s("name");
        let t0 = std::time::Instant::now();
        let mut watch = stuck::Watch::default();
        let kept = session.map(|sid| (self.keep_late(&l, used.as_deref(), &sid), sid));
        while t0.elapsed().as_millis() < self.late_ms as u128 {
            tokio::time::sleep(std::time::Duration::from_millis(self.poll_ms)).await;
            if self.is_cancelled(&s("id")) { return None; }
            if (self.names)().map(|n| n.iter().any(|x| *x == name)).unwrap_or(false) {
                crate::launch::window_launch::forget(&name);
                self.report_used(&l, "ok", &format!("{name} 已開啟"), used.as_deref()).await;
                self.note_reopened(&l);
                if kept.is_some() { self.forget_late(&s("id")); }
                self.hand_over(&l, Launched { id: s("id"), requested_by: s("requested_by"), name, first_message: first_message(&l), partner_id: None });
                return None;
            }
            if t0.elapsed().as_millis() >= self.confirm_ms as u128 {
                self.watch_unconfirmed(&l, &name, hint, used.as_deref(), &mut watch, t0.elapsed().as_millis()).await;
            }
        }
        self.record(&l, "gave-up", &format!("{} 分鐘內都沒出現在名單上", self.late_ms / 60_000));
        self.report_gave_up(&l, &name, used.as_deref(), &watch, kept.is_some()).await;
        kept.map(|(until, session)| LateTicket { l, name, used, session, until })
    }

    fn hand_over(&self, l: &Value, launched: Launched) {
        if let Err(e) = self.tx.send(launched) {
            self.record(l, "hand-over-failed", &format!("開好了但收發橋已在關閉，第一句話沒交出去：{e}"));
        }
    }

    pub(super) async fn watch_late(&self, t: LateTicket) {
        let gap = self.late_ms.min(LATE_POLL_MS);
        let id = t.l.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        while now_ms() < t.until {
            tokio::time::sleep(std::time::Duration::from_millis(gap)).await;
            if self.is_cancelled(&id) { return; }
            let (env, sid) = (self.env.clone(), t.session.clone());
            if let Ok(Some(spoke)) = tokio::task::spawn_blocking(move || env.late_window(&sid)).await {
                return self.late_joined(t, spoke).await;
            }
        }
        self.forget_late(&id);
        self.record(&t.l, "late-over", &format!("{} 小時內都沒有按確認", LATE_WATCH_MS / HOUR_MS));
    }

    async fn late_joined(&self, t: LateTicket, spoke: bool) {
        let s = |k: &str| t.l.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let first = first_message(&t.l).filter(|_| !spoke);
        let detail = match (first_message(&t.l).is_some(), spoke) {
            (false, _) => format!("{} 已開啟", t.name),
            (true, false) => format!("{} 已開啟；{LATE_SENT}", t.name),
            (true, true) => format!("{} 已開啟；{LATE_SPOKE}", t.name),
        };
        if crate::launch::window_launch::lookup(&t.name).as_deref() == Some(s("id").as_str()) {
            crate::launch::window_launch::forget(&t.name);
        }
        self.record(&t.l, "late-joined", if spoke { "spoke" } else { "fresh" });
        self.report_used(&t.l, "ok", &detail, t.used.as_deref()).await;
        self.note_reopened(&t.l);
        self.forget_late(&s("id"));
        self.hand_over(&t.l, Launched { id: s("id"), requested_by: s("requested_by"), name: t.name, first_message: first, partner_id: fresh::reserved_id(&t.l).map(|p| p.to_string()) });
    }
}
