use super::super::login_alert::{LoginWin, LOGIN_FILE};
use super::*;

const RETRY_MS: u64 = 60_000;

impl Core {
    fn login_windows() -> Vec<String> {
        #[cfg(all(term_host, not(test)))]
        {
            let login = crate::launch::claude_screen::status_code(crate::launch::claude_screen::ClaudeScreenKind::Login);
            return crate::launch::term::partner_notices().into_iter().filter(|n| n.code == login).map(|n| n.name).collect();
        }
        #[allow(unreachable_code)]
        Vec::new()
    }

    pub async fn login_notice_tick(&mut self, now: u64) {
        if self.cfg.respond.is_some() || now < self.login_retry_at {
            return;
        }
        let mut wins = self.login_wins(&Self::login_windows());
        let engines = self.engines.clone();
        wins.extend(self.pi_logins.see(now, &self.roster, |sid| engines.as_ref()?.failed_provider("pi", sid)));
        wins.extend(self.shared_logins.see(now, &self.roster));
        self.login_notice_send(now, &wins).await;
    }

    /// 視窗名配上對話編號（名單上這個名字只有一扇、而且有對話編號才配；同名兩扇不猜，退回名字）
    pub(in crate::bridge) fn login_wins(&self, names: &[String]) -> Vec<LoginWin> {
        names
            .iter()
            .map(|n| {
                let shown = n.as_str();
                let matched = self.partners_at(None, shown);
                let mut same = matched.iter().filter_map(|id| self.window(Some(id))).filter(|w| w.engine == "claude");
                let sid = match (same.next(), same.next()) {
                    (Some(w), None) => w.session_id.as_deref(),
                    _ => None,
                };
                LoginWin::new(shown, sid).of(matched.first().cloned())
            })
            .collect()
    }

    pub(in crate::bridge) async fn login_notice_send(&mut self, now: u64, wins: &[LoginWin]) {
        for win in self.login_alerts.due(now, wins) {
            let name = win.name.clone();
            match self.relay.waiting_notice_ok(win.body()).await {
                Ok(v) => {
                    let notify = v.get("notify").and_then(Value::as_str).unwrap_or("");
                    self.log.line(&format!("login-alert window={name} notify={notify}"));
                    match notify {
                        // 後台查不到擁有者：再試也寄不到，這次停住到此為止
                        "sent" | "skipped" => {
                            self.login_alerts.mark_sent(&win, now);
                            if let Err(e) = self.login_alerts.save(&self.cfg.work_dir.join(LOGIN_FILE)) {
                                self.log.line(&format!("login-alert: save failed: {e}"));
                            }
                        }
                        _ => {
                            self.login_retry_at = now + RETRY_MS;
                            return;
                        }
                    }
                }
                Err(e) => {
                    self.login_retry_at = now + RETRY_MS;
                    self.log.line(&format!("login-alert failed window={name}: {e}"));
                    return;
                }
            }
        }
    }
}
