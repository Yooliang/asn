use super::*;
use crate::bridge::compact::{quota_with_reason, Ctx, Quota, Win};
use crate::bridge::engines::pi;
use crate::partner::record::Presence;

const COUNTS_EXT: u64 = 7;

fn quota_of(provider: &str, minimax: &[Value], deepseek: Option<bool>, now_ms: u64) -> Quota {
    match provider {
        "deepseek" => return Quota::PaidByUse { usable: deepseek != Some(false) },
        "openrouter" => return Quota::PaidByUse { usable: true },
        _ => {}
    }
    match minimax {
        [only] if provider == "minimax" || provider.starts_with("minimax-") => {
            let mut view = json!({ "read_at": only["windows"][0]["read_at"], "windows": only["windows"] });
            view["status"] = json!("ok");
            quota_with_reason(&view, None, None, now_ms as i64).0
        }
        _ => Quota::Unknown,
    }
}

impl PartnerOps {
    pub(super) fn pi_wins(&self) -> Vec<Win> {
        let Some(directory) = self.directory.lock().unwrap().clone() else { return vec![] };
        let (dir, now) = (pi::windows_dir(&self.env.pi_home()), self.env.now_ms());
        let (minimax, deepseek) = (self.env.minimax_quota(now as i64), self.env.deepseek_usable(now as i64));
        let win = |p: Partner| {
            let shown = p.display.to_string();
            let window = self.pi_window_of(&p).filter(|w| !(self.protect)(&shown, w.pid) && !matches!(w.status.as_deref(), Some("quota" | "login-required")))?;
            let sid = window.session_id?;
            let record = pi::read_record(&dir.join(format!("{sid}.json"))).filter(|v| v["ext"].as_u64().unwrap_or(0) >= COUNTS_EXT && pi::in_a_window(v))?;
            let number = |k: &str| record[k].as_u64().unwrap_or(0);
            let quota = quota_of(record["provider"].as_str().unwrap_or_default(), &minimax, deepseek, now);
            let compacted = number("lastCompactAt");
            let context = window.context_pct.map(|pct| Ctx { pct, at: window.updated_at }).or((compacted > 0).then_some(Ctx { pct: 0, at: compacted }));
            Some(Win { count: number("compactions") as u32, custom_config: false, context, last_compact_ms: compacted, own_quota: Some(quota), sid, name: shown })
        };
        directory.list().into_iter().filter(|p| p.engine.0 == "pi" && !matches!(p.presence, Presence::Offline { .. })).filter_map(win).collect()
    }
}
