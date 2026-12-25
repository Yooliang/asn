use super::inbox_dir;
use serde::{Deserialize, Serialize};
use std::path::Path;

pub(crate) const HOST_FILE: &str = "host.json";
const WRITE_EVERY_MS: u64 = 30_000;
const TELL_AFTER_MS: u64 = 180_000;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Bad {
    Login,
    Other,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct HostState {
    pub pid: u32,
    pub started: Option<u64>,
    pub ok_at: Option<u64>,
    pub bad: Option<Bad>,
    pub bad_since: Option<u64>,
    #[serde(skip)]
    written: Option<u64>,
}

impl HostState {
    pub(crate) fn begin(dir: &Path, pid: u32, started: Option<u64>) -> HostState {
        let ok_at = read(dir).and_then(|s| s.ok_at);
        let s = HostState { pid, started, ok_at, ..Default::default() };
        s.write(dir);
        s
    }

    pub(crate) fn note<T>(&mut self, dir: &Path, now: u64, res: &Result<T, String>) {
        let bad = res.as_ref().err().map(|e| if crate::cli::http_status(e) == Some(401) { Bad::Login } else { Bad::Other });
        let turned = bad != self.bad;
        self.bad = bad;
        match bad {
            None => (self.ok_at, self.bad_since) = (Some(now), None),
            Some(_) => self.bad_since = self.bad_since.or(Some(now)),
        }
        if turned || self.written.is_none_or(|w| now.saturating_sub(w) >= WRITE_EVERY_MS) {
            self.written = Some(now);
            self.write(dir);
        }
    }

    fn write(&self, dir: &Path) {
        if let Ok(text) = serde_json::to_vec(self) {
            let _ = crate::settings::atomic::write(&dir.join(HOST_FILE), &text, crate::settings::atomic::STATE);
        }
    }
}

fn read(dir: &Path) -> Option<HostState> {
    serde_json::from_slice(&std::fs::read(dir.join(HOST_FILE)).ok()?).ok()
}

fn span(ms: u64) -> String {
    match ms / 60_000 {
        0 => "不到 1 分鐘".into(),
        m @ 1..=59 => format!("{m} 分鐘"),
        m @ 60..=2879 => format!("{} 小時", m / 60),
        m => format!("{} 天", m / 1440),
    }
}

pub(crate) fn trouble(relay_home: &Path, now: u64, same: impl Fn(u32, Option<u64>) -> bool) -> Option<String> {
    let s = read(&inbox_dir(relay_home))?;
    let last = s.ok_at.map(|t| format!("最後一次收信成功是 {}前。", span(now.saturating_sub(t)))).unwrap_or_default();
    if !same(s.pid, s.started) {
        return Some(format!("注意：這台收信的程式沒有在跑，新的信不會進來。{last}請把它開起來：asn-bridge run --inbox"));
    }
    let since = now.saturating_sub(s.bad_since?);
    match s.bad? {
        Bad::Login => Some(format!("注意：這台在 ASN 的登入已經失效，收不到新的信。{last}請在這台執行 asn-bridge login，再請主人在已登入的 ASN 核准")),
        Bad::Other if since >= TELL_AFTER_MS => Some(format!("注意：這台已經 {}連不上 ASN，新的信可能還沒進來。{last}", span(since))),
        Bad::Other => None,
    }
}
