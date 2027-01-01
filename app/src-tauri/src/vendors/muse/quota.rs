use crate::bridge::core::BridgeLog;
use crate::claude_accounts::normalize_email;
use crate::inbox_mode::report::{change, Left, LONGEST_MS};
use crate::quota_readers::readers::run_with_timeout;
use crate::quota_readers::{Failure, Gate};
use crate::timeutil::{civil_from_days, days_from_civil};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_MS: i64 = 86_400_000;
const MINUTE_MS: i64 = 60_000;
const TIMEOUT: Duration = Duration::from_secs(15);
const LOOK_EVERY: Duration = Duration::from_secs(60);

pub fn start(engine: &str, inbox: &Path, node: &str, log: Arc<BridgeLog>) -> Option<crate::rt::JoinHandle<()>> {
    let muse = Muse::here(engine, inbox, node, crate::envc::get)?;
    Some(crate::rt::spawn(async move { muse.keep_reading(|line| log.line(&line)).await }))
}

struct Muse {
    program: PathBuf,
    inbox: PathBuf,
    email: Option<String>,
    own_email: String,
}

fn zone_minutes(zone: &str) -> Option<i64> {
    match zone.trim_end_matches(['.', ')']) {
        "CST" => Some(480),
        "UTC" | "GMT" => Some(0),
        other => {
            let shift = other.strip_prefix("UTC").or(other.strip_prefix("GMT"))?;
            shift.parse::<i64>().ok().filter(|h| (-12..=14).contains(h)).map(|h| h * 60)
        }
    }
}

fn resets_at(text: &str, now_ms: i64) -> Option<u64> {
    let words: Vec<&str> = text.split_once("resets ")?.1.split_whitespace().take(6).collect();
    let [month, day, "at", clock, half, zone] = words[..] else { return None };
    let month = MONTHS.iter().position(|m| *m == month)? as i64 + 1;
    let (day, (hour, minute)) = (day.trim_end_matches(',').parse::<i64>().ok()?, clock.split_once(':')?);
    let (hour, minute) = (hour.parse::<i64>().ok().filter(|h| (1..=12).contains(h))?, minute.parse::<i64>().ok().filter(|m| (0..60).contains(m))?);
    let hour = hour % 12 + match half { "AM" => 0, "PM" => 12, _ => return None };
    let (this_year, shift) = (civil_from_days(now_ms.div_euclid(DAY_MS)).0, zone_minutes(zone)?);
    (this_year - 1..=this_year + 1).find_map(|year| {
        let days = days_from_civil(year, month, day);
        let at = days * DAY_MS + (hour * 60 + minute - shift) * MINUTE_MS;
        (civil_from_days(days) == (year, month, day) && at > now_ms - DAY_MS && at - now_ms <= LONGEST_MS as i64).then_some(at as u64)
    })
}

fn parse_muse(text: &str, now_ms: i64) -> Option<Left> {
    let weekly = |said: &str| said.lines().next()?.split_once('%').filter(|(_, rest)| rest.contains("weekly limit"))?.0.trim().parse::<u32>().ok();
    let (used, text) = text.split("Usage:").skip(1).find_map(|said| Some((weekly(said)?, said)))?;
    Some(Left { span: "weekly".into(), left_pct: 100 - used.min(100) as u8, read_at: now_ms as u64, resets_at: resets_at(text, now_ms) })
}

impl Muse {
    fn here(engine: &str, inbox: &Path, node: &str, set: impl Fn(&str) -> Option<String>) -> Option<Muse> {
        let program = set("ASN_SUBSCRIPTION_STATUS_CMD").filter(|p| !p.trim().is_empty()).unwrap_or_else(|| "subscription-status".into());
        let email = set("ASN_ACCOUNT_EMAIL").as_deref().and_then(normalize_email);
        engine.eq_ignore_ascii_case("muse").then(|| Muse { program: program.trim().into(), inbox: inbox.to_path_buf(), email, own_email: format!("muse@{node}.asn.local").to_lowercase() })
    }

    async fn read(&self, now_ms: i64) -> Result<(), Failure> {
        let ran = run_with_timeout(self.program.as_os_str(), &["status"], &[("JARVIS_USER_TIMEZONE", "Asia/Taipei")], TIMEOUT).await.map_err(|cut| cut.failure)?;
        if !ran.status.success() {
            return Err(Failure::Other(format!("exit code {}", ran.status.code().unwrap_or(-1))));
        }
        let said = String::from_utf8_lossy(&ran.stdout).into_owned();
        let plan = if said.contains("does not have a subscription") { "free" } else { "paid" };
        let left = parse_muse(&said, now_ms).ok_or_else(|| Failure::Other("no weekly usage in the answer".into()))?;
        let (inbox, email, own_email) = (self.inbox.clone(), self.email.clone(), self.own_email.clone());
        let saved = tokio::task::spawn_blocking(move || {
            change(&inbox, |said| {
                said.owned_by("muse".into(), email, own_email);
                said.account.iter_mut().for_each(|who| who.plan = plan.into());
                said.left(vec![left], now_ms as u64);
            })
        });
        saved.await.map_err(|e| e.to_string()).flatten().map_err(Failure::Other)
    }

    async fn keep_reading(&self, log: impl Fn(String) + Sync) {
        let mut seat = Default::default();
        loop {
            self.tick(&mut seat, crate::heartbeat::now_ms() as i64, &log).await;
            tokio::time::sleep(LOOK_EVERY).await;
        }
    }

    async fn tick(&self, (gate, told): &mut (Gate, String), now_ms: i64, log: &(impl Fn(String) + Sync)) {
        if !gate.due(now_ms, None) {
            return;
        }
        match self.read(now_ms).await {
            Ok(()) => {
                gate.success(now_ms);
                if !std::mem::take(told).is_empty() {
                    log("quota reader Muse: reading again".into());
                }
            }
            Err(f) => {
                gate.failure(&f, now_ms, None);
                if *told != f.text() {
                    *told = f.text();
                    log(format!("quota reader Muse: {} {told}", self.program.display()));
                }
            }
        }
    }
}

#[path = "quota_tests.rs"]
#[cfg(test)]
mod tests;
