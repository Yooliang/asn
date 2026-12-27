use super::codex_manage::CODEX_ENGINE;
use super::*;
use crate::bridge::compact::{quota_with_reason, ts_ms, Ctx, Progress, Quota, Win};
use crate::bridge::engines::codex_state::last_count;
use crate::key_tables::SessionIdTable;
use crate::partner::record::Presence;

fn context_of(rollout: &Path) -> Option<Ctx> {
    last_count(rollout, |j| {
        let info = j.pointer("/payload/info")?;
        let used = info.pointer("/last_token_usage/total_tokens")?.as_u64()?;
        let limit = info.get("model_context_window")?.as_u64().filter(|n| *n > 0)?;
        Some(Ctx { pct: roster::usage_pct(used, limit)?, at: j.get("timestamp")?.as_str().and_then(ts_ms)? })
    })
}

fn quota_of(rollout: &Path, now_ms: u64) -> Quota {
    let view = last_count(rollout, |j| {
        let at = j.get("timestamp")?.as_str()?;
        let slot = |k: &str| {
            let w = j.pointer(&format!("/payload/rate_limits/{k}"))?;
            Some(json!({ "usedPercent": w.get("used_percent")?, "windowDurationMins": w.get("window_minutes"), "resetsAt": w.get("resets_at") }))
        };
        let windows = crate::codex_quota::windows_from_rate_limits(&json!({ "primary": slot("primary"), "secondary": slot("secondary") }), ts_ms(at)? as i64);
        let read_at = windows.first()?["read_at"].clone();
        let mut read = json!({ "read_at": read_at, "windows": windows });
        read["status"] = json!("ok");
        Some(read)
    });
    view.map_or(Quota::Unknown, |v| quota_with_reason(&v, None, None, now_ms as i64).0)
}

impl PartnerOps {
    pub(super) fn codex_wins(&self, progress: &mut SessionIdTable<Progress>) -> Vec<Win> {
        if !self.env.codex_manage() {
            return vec![];
        }
        let Some(directory) = self.directory.lock().unwrap().clone() else { return vec![] };
        let desk = self.env.codex_desk();
        let mut wins = vec![];
        for p in directory.list().into_iter().filter(|p| p.engine.0 == CODEX_ENGINE && !matches!(p.presence, Presence::Offline { .. })) {
            let Some(sid) = p.session.as_ref().map(|s| s.to_string()).filter(|s| roster::valid_sid(s)) else { continue };
            let shown = p.display.to_string();
            let Some(since) = desk.opened_ms(&sid).filter(|_| !(self.protect)(&shown, 0)) else { continue };
            if !progress.contains_key(&sid) {
                let Some(rollout) = desk.look(&sid).ok().flatten().and_then(|l| l.rollout) else { continue };
                progress.insert(sid.clone(), Progress::new(rollout));
            }
            let Some(seen) = progress.get_mut(&sid) else { continue };
            match seen.advance(since) {
                Ok(count) => wins.push(Win { count, custom_config: false, context: context_of(&seen.path), last_compact_ms: seen.last_ms, own_quota: Some(quota_of(&seen.path, self.env.now_ms())), sid, name: shown }),
                Err(e) => self.log.line(&format!("compact: cannot read the codex conversation file, session={}: {}", clean(&sid, 80), clean(&e.to_string(), 80))),
            }
        }
        wins
    }
}
