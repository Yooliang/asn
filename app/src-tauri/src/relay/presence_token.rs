use serde_json::Value;
use std::time::{Duration, Instant};

pub(crate) const RENEW_AT_NUM: u32 = 2;
pub(crate) const RENEW_AT_DEN: u32 = 3;
pub(crate) const JITTER_PERCENT: u32 = 10;
pub(crate) const REFUSED_RETRY_BASE_SECS: u64 = 300;
pub(crate) const REFUSED_RETRY_MAX_SECS: u64 = 1800;
pub(crate) const MAX_EXPIRES_IN_SECS: u64 = 86_400;

pub(crate) struct PresenceCert {
    token: String,
    topic: String,
    expires_in: Duration,
}

impl PresenceCert {
    pub(crate) fn token(&self) -> &str {
        &self.token
    }

    pub(crate) fn topic(&self) -> &str {
        &self.topic
    }

    #[cfg(test)]
    pub(crate) fn expires_in(&self) -> Duration {
        self.expires_in
    }
}

fn text_of(body: &Value, key: &str, what: &str) -> Result<String, String> {
    match body.get(key) {
        None | Some(Value::Null) => Err(format!("後台的回應沒有{what}")),
        Some(Value::String(s)) if !s.trim().is_empty() => Ok(s.clone()),
        Some(_) => Err(format!("後台回的{what}不是有內容的文字")),
    }
}

pub(crate) fn parse_token(body: &Value) -> Result<(String, Duration), String> {
    let token = text_of(body, "token", "憑證")?;
    let secs = match body.get("expires_in") {
        None | Some(Value::Null) => return Err("後台的回應沒有有效期".to_string()),
        Some(v) => v.as_u64().filter(|n| *n > 0).ok_or_else(|| "後台回的有效期不是正整數秒".to_string())?,
    };
    if secs > MAX_EXPIRES_IN_SECS {
        return Err("後台回的有效期超過一天，不採用".to_string());
    }
    Ok((token, Duration::from_secs(secs)))
}

pub(crate) fn parse_reply(body: &Value) -> Result<PresenceCert, String> {
    let (token, expires_in) = parse_token(body)?;
    let topic = text_of(body, "topic", "頻道名")?;
    Ok(PresenceCert { token, topic, expires_in })
}

pub(crate) fn renew_delay(expires_in: Duration, r: u32) -> Duration {
    let base_ms = expires_in.as_millis() as u64 * RENEW_AT_NUM as u64 / RENEW_AT_DEN as u64;
    let span = JITTER_PERCENT * 2 + 1;
    let percent = (100 - JITTER_PERCENT + r % span) as u64;
    Duration::from_millis(base_ms * percent / 100)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum FailKind {
    Transient,
    Refused,
}

pub(crate) fn fail_kind_of_err(e: &str) -> FailKind {
    match e.split(" HTTP ").nth(1).and_then(|r| r.split_whitespace().next()) {
        Some("401" | "403" | "404") => FailKind::Refused,
        _ => FailKind::Transient,
    }
}

pub(crate) fn retry_delay(kind: FailKind, failures: u32) -> Duration {
    match kind {
        FailKind::Transient => crate::bell::bell_retry_delay(failures),
        FailKind::Refused => {
            let secs = REFUSED_RETRY_BASE_SECS.saturating_mul(1u64 << failures.saturating_sub(1).min(20));
            Duration::from_secs(secs.min(REFUSED_RETRY_MAX_SECS))
        }
    }
}

pub(crate) fn fail_reason(kind: FailKind) -> &'static str {
    match kind {
        FailKind::Transient => "後台暫時換不到忙閒憑證，稍後再試",
        FailKind::Refused => "後台沒有開放忙閒憑證，過一陣子再問",
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Step {
    Renew,
    Wait(Duration),
    Degrade,
}

struct Lease {
    cert: PresenceCert,
    expires_at: Instant,
}

#[derive(Default)]
pub(crate) struct Renewer {
    lease: Option<Lease>,
    next_try_at: Option<Instant>,
    failures: u32,
}

impl Renewer {
    pub(crate) fn accept(&mut self, cert: PresenceCert, now: Instant, r: u32) {
        let renew_at = now + renew_delay(cert.expires_in, r);
        let expires_at = now + cert.expires_in;
        self.lease = Some(Lease { cert, expires_at });
        self.next_try_at = Some(renew_at);
        self.failures = 0;
    }

    pub(crate) fn fail(&mut self, kind: FailKind, now: Instant) -> Duration {
        self.failures = self.failures.saturating_add(1);
        let delay = retry_delay(kind, self.failures);
        self.next_try_at = Some(now + delay);
        delay
    }

    pub(crate) fn current(&self) -> Option<&PresenceCert> {
        self.lease.as_ref().map(|l| &l.cert)
    }

    #[cfg(test)]
    pub(crate) fn failures(&self) -> u32 {
        self.failures
    }

    pub(crate) fn step(&mut self, now: Instant) -> Step {
        if let Some(l) = &self.lease {
            if now >= l.expires_at {
                self.lease = None;
                return Step::Degrade;
            }
        }
        let due = self.next_try_at.unwrap_or(now);
        if now >= due {
            return Step::Renew;
        }
        let wake = match &self.lease {
            Some(l) => due.min(l.expires_at),
            None => due,
        };
        Step::Wait(wake - now)
    }
}
