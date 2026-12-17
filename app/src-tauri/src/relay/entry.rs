use crate::identity::{is_default_url, DEFAULT_URL, LEGACY_URL};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const PROBE_EVERY: Duration = Duration::from_secs(60);
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Verdict {
    Healthy,
    EntryBroken,
}

pub fn judge(status: Option<u16>, body: &str) -> Verdict {
    let Some(status) = status else { return Verdict::EntryBroken };
    let broken = match status {
        429 => cloudflare_error(body),
        500..=599 => !backend_json(body),
        _ => false,
    };
    if broken { Verdict::EntryBroken } else { Verdict::Healthy }
}

fn backend_json(body: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(body).ok().is_some_and(|v| v.get("error").is_some())
}

pub fn never_reached_backend(status: u16, body: &str) -> bool {
    status == 429 && cloudflare_error(body)
}

pub fn cloudflare_error(body: &str) -> bool {
    let t = body.trim().to_ascii_lowercase();
    t.strip_prefix("error code:").is_some_and(|n| {
        let n = n.trim();
        !n.is_empty() && n.chars().all(|c| c.is_ascii_digit())
    })
}

pub fn fallback_of(base: &str) -> Option<&'static str> {
    ENTRY.fallback_for(base)
}

pub struct Entry {
    primary: &'static str,
    fallback: &'static str,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    on_fallback: bool,
    probed: Option<Instant>,
}

impl Default for Entry {
    fn default() -> Self {
        Entry::new()
    }
}

impl Entry {
    pub const fn new() -> Entry {
        Entry::between(DEFAULT_URL, LEGACY_URL)
    }

    pub const fn between(primary: &'static str, fallback: &'static str) -> Entry {
        Entry { primary, fallback, state: Mutex::new(State { on_fallback: false, probed: None }) }
    }

    fn is_primary(&self, base: &str) -> bool {
        let b = base.trim().trim_end_matches('/');
        if self.primary == DEFAULT_URL { is_default_url(b) } else { b.eq_ignore_ascii_case(self.primary) }
    }

    pub fn fallback_for(&self, base: &str) -> Option<&'static str> {
        self.is_primary(base).then_some(self.fallback)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn on_fallback(&self) -> bool {
        self.lock().on_fallback
    }

    pub fn current(&self, base: &str) -> String {
        match self.fallback_for(base) {
            Some(f) if self.on_fallback() => f.to_string(),
            _ => base.to_string(),
        }
    }

    pub fn mark_broken(&self, base: &str, why: &str) -> bool {
        if self.fallback_for(base).is_none() {
            return false;
        }
        let mut s = self.lock();
        if !s.on_fallback {
            s.on_fallback = true;
            s.probed = Some(Instant::now());
            elog!("[ASN] 收發室入口壞了（{why}），改走後台原本的網址；每 {} 秒探一次入口，好了就換回", PROBE_EVERY.as_secs());
        }
        true
    }

    pub fn mark_primary_ok(&self) {
        let mut s = self.lock();
        if s.on_fallback {
            s.on_fallback = false;
            s.probed = None;
            elog!("[ASN] 收發室入口恢復，換回 {}", self.primary);
        }
    }

    pub fn probe_due(&self, now: Instant) -> bool {
        let mut s = self.lock();
        if !s.on_fallback || s.probed.is_some_and(|t| now.duration_since(t) < PROBE_EVERY) {
            return false;
        }
        s.probed = Some(now);
        true
    }

    pub fn swap_host(&self, url: &str) -> String {
        let Some((scheme, rest)) = url.split_once("://") else { return url.to_string() };
        let (authority, tail) = rest.split_at(rest.find(['/', '?', '#']).unwrap_or(rest.len()));
        let primary = host_of(self.primary);
        let host = authority.strip_suffix(":443").unwrap_or(authority);
        if !self.on_fallback() || !host.eq_ignore_ascii_case(primary) || !matches!(scheme, "https" | "wss" | "http" | "ws") {
            return url.to_string();
        }
        format!("{scheme}://{}{tail}", host_of(self.fallback))
    }

    pub async fn probe(&self, client: &reqwest::Client) {
        let res = client.get(format!("{}?action=whoami", self.primary)).timeout(PROBE_TIMEOUT).send().await;
        let verdict = match res {
            Ok(r) => {
                let status = r.status().as_u16();
                judge(Some(status), &r.text().await.unwrap_or_default())
            }
            Err(_) => judge(None, ""),
        };
        if verdict == Verdict::Healthy {
            self.mark_primary_ok();
        }
    }

    pub fn probe_if_due(&'static self, client: &reqwest::Client) {
        if !self.probe_due(Instant::now()) {
            return;
        }
        if let Ok(h) = tokio::runtime::Handle::try_current() {
            let c = client.clone();
            h.spawn(async move { self.probe(&c).await });
        }
    }
}

pub(super) fn host_of(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    rest.split(['/', '?', '#']).next().unwrap_or(rest)
}

static ENTRY: Entry = Entry::new();

pub fn global() -> &'static Entry {
    &ENTRY
}

pub fn current(base: &str) -> String {
    ENTRY.current(base)
}

pub fn swap_ws(url: &str) -> String {
    ENTRY.swap_host(url)
}

pub fn ws_failed(url: &str) {
    let primary = DEFAULT_URL.strip_prefix("https://").unwrap_or(DEFAULT_URL);
    let host = url.split_once("://").map_or("", |(_, r)| r.split(['/', '?', '#']).next().unwrap_or(""));
    if host.strip_suffix(":443").unwrap_or(host).eq_ignore_ascii_case(primary) {
        ENTRY.mark_broken(DEFAULT_URL, "門鈴連不上");
    }
}

pub fn entry_failed(url: &str, status: Option<u16>, body: &str) {
    if judge(status, body) == Verdict::EntryBroken && is_default_url(url.trim().trim_end_matches('/')) {
        ENTRY.mark_broken(DEFAULT_URL, "帳號動作");
    }
}
