use super::halt::HALTED;
use super::*;
use crate::bridge::engines::acp_approvals::ROOM_FROM;
use crate::bridge::engines::acp_policy::out_of_balance;

pub(in crate::bridge) const RECEIVED: &str = "收到了，但";
const HALF_DONE_TAIL: &str = "這一輪可能做了一半，再寄一次之前先看一下。";

pub fn half_done(who: &str, what: &str) -> String {
    let tail = if what.contains("可能做了一半") { "" } else { HALF_DONE_TAIL };
    format!("{who} {RECEIVED}沒有做完：{what}{tail}")
}

pub(in crate::bridge::engines) fn stopped_midway(who: &str) -> String {
    half_done(who, "中途被停止。")
}

pub(in crate::bridge::engines) fn program_name(command: &str) -> &str {
    let file = command.rsplit(['\\', '/']).next().unwrap_or(command);
    [".exe", ".cmd", ".bat", ".ps1"].iter().find_map(|e| file.strip_suffix(e)).unwrap_or(file)
}

impl Worker {
    fn refused(&self, e: &WorkerError) -> Option<crate::vendor_adapter::Refused> {
        let cfg = &self.i.cfg;
        let vendor = crate::vendor_adapter::by_program(program_name(&cfg.command)).filter(|_| e.code == "quota")?;
        vendor.refused(&cfg.name, &e.message, now_ms() as i64)
    }

    pub(super) fn explain(&self, e: &WorkerError) -> String {
        let cfg = &self.i.cfg;
        let name = &cfg.name;
        if let Some(r) = self.refused(e) {
            return r.told;
        }
        let how = match cfg.roster_engine.as_str() {
            _ if cfg.protocol == "agy-stream" => crate::i18n::text("zh-Hant", "worker.sign_in_agy", &[]),
            "minimax" => crate::i18n::text("zh-Hant", "worker.sign_in_minimax", &[]),
            "muse-code" => crate::i18n::text("zh-Hant", "worker.sign_in_muse", &[]),
            _ => format!("請在那台電腦登入 {}", program_name(&cfg.command)),
        };
        let half = |what: String| half_done(name, &what);
        let safe = redact(&e.message);
        let clip = |n: usize| safe.chars().take(n).collect::<String>();
        match e.code {
            "auth" if e.service_down => crate::i18n::text("zh-Hant", "pi.renew_cut_off_who", &[("name", name)]),
            "auth" => format!("{name} 需要登入：帳號登入失效或還沒登入。{how}，好了再寄一次。"),
            "quota" if out_of_balance(&e.message) => crate::i18n::text("zh-Hant", "quota.balance_spent_who", &[("name", &name.to_string())]),
            "quota" => format!("{name} 的額度用完了（或被限流），請稍後再試。"),
            "timeout" => half(format!("太久沒有動靜（超過 {} 分鐘），已中止。", (cfg.turn_timeout_ms as f64 / 60000.0).round() as u64)),
            "turn-too-long" => half(format!("超過整輪上限（{} 分鐘），已中止。事情太長的話，請拆小一點再寄。", (cfg.turn_max_ms as f64 / 60000.0).round() as u64)),
            "violation" => half(format!("想做不被允許的事：{}（{}），已立刻中止；若是寫檔，檔案可能已經被寫入。", redact(&e.summary.clone().unwrap_or_default()), redact(&e.message))),
            "stopped" | HALTED => stopped_midway(name),
            "crash" => {
                if e.spawn_failed {
                    format!("{name} 起不來：{}", clip(200))
                } else {
                    half(format!("它的程式中途結束了。（錯誤：{}）", clip(200)))
                }
            }
            "agent" if cfg.protocol == "agy-stream" && !e.had_steps => format!("{name} {RECEIVED}這一輪出錯，沒有動手做：{}", clip(200)),
            _ => half(format!("這一輪出錯：{}。", clip(200))),
        }
    }

    pub(super) fn see_login_back(&self) {
        let lost_at = {
            let s = self.st.lock().unwrap();
            s.login_lost_at.filter(|_| s.health == Health::LoginRequired)
        };
        let back = |at| self.i.cfg.roster_engine == "grok" && crate::grok_accounts::logged_in_since(&self.i.real_home, at);
        if lost_at.is_some_and(back) {
            self.set_health(Health::Ok, "");
        }
    }

    pub(super) fn apply_failure(&self, e: WorkerError, job: Option<&Job>) -> WorkerError {
        if self.refused(&e).is_some_and(|r| !r.spent) {
            return e;
        }
        let short: String = redact(&e.message).chars().take(120).collect();
        match e.code {
            "auth" if e.needs_login() => {
                self.set_health(Health::LoginRequired, &short);
                self.st.lock().unwrap().login_lost_at = Some(std::time::SystemTime::now());
            }
            "quota" => self.set_health(Health::Quota, &short),
            "crash" if e.spawn_failed => self.set_health(Health::Unavailable, &short),
            _ => {}
        }
        if e.needs_login() || e.code == "quota" {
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
            if steady_ms().saturating_sub(s.owner_notice_at.get(kind).copied().unwrap_or(0)) < OWNER_NOTICE_COOLDOWN_MS {
                return;
            }
            s.owner_notice_at.insert(kind, steady_ms());
        }
        for t in &explicit {
            self.send_notice(t, format!("［背景夥伴狀態］{text}"));
        }
    }
}

fn room_of(text: &str) -> String {
    let old = || text.strip_prefix("[群組 ").and_then(|t| t.split_once(']')).map(|(name, _)| name.to_string());
    crate::bridge::mail::frame::read(text).and_then(|f| f.room).or_else(old).unwrap_or_default()
}

pub(super) fn requester_for(job: Option<&Job>, asked: &Target) -> String {
    if let Some(j) = job.filter(|j| j.room) {
        return format!("{ROOM_FROM}{}」", room_of(&j.text));
    }
    let Some(j) = job.filter(|j| !j.sender_node.is_empty()) else { return String::new() };
    let from = Target { node: j.sender_node.clone(), agent: Some(j.sender_agent.clone()).filter(|a| !a.is_empty()) };
    if from == *asked {
        return "你".into();
    }
    if j.sender_agent.is_empty() { j.sender_node.clone() } else { format!("{}/{}", j.sender_node, j.sender_agent) }
}
