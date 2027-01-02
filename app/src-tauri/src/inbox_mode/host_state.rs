use super::{inbox_dir, INBOX_FILE};
use crate::heartbeat;
use std::fs::File;
use std::io::Write;
use std::path::Path;

pub(crate) const HOST_FILE: &str = "host-state";
const PID: &str = "pid=";
const STARTED: &str = "started=";
const WRITE_EVERY_MS: u64 = 30_000;
const TELL_AFTER_MS: u64 = 180_000;
const STILL_HERE: std::time::Duration = crate::poll_pace::MAIL_FLOOR.saturating_mul(2);

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Bad {
    Login,
    Paused,
    Write,
    Other,
}

impl Bad {
    pub(crate) fn of(e: &str) -> Bad {
        if crate::relay::is_tenant_inactive(e) {
            Bad::Paused
        } else if crate::cli::http_status(e) == Some(401) {
            Bad::Login
        } else if e.contains(super::WRITE_FAILED) {
            Bad::Write
        } else {
            Bad::Other
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct HostState {
    pub ok_at: Option<u64>,
    pub bad: Option<Bad>,
    pub bad_since: Option<u64>,
    once: bool,
    pid: Option<u32>,
    started: Option<u64>,
    written: Option<u64>,
}

impl HostState {
    pub(crate) fn begin(dir: &Path) -> HostState {
        HostState::begin_as(dir, false)
    }

    pub(crate) fn begin_as(dir: &Path, once: bool) -> HostState {
        let s = HostState { ok_at: read(dir).and_then(|s| s.ok_at), once, pid: Some(std::process::id()), ..Default::default() };
        s.write(dir);
        s
    }

    pub(crate) fn note<T>(&mut self, dir: &Path, now: u64, res: &Result<T, String>) {
        let bad = res.as_ref().err().map(|e| Bad::of(e));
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
        let bad = match self.bad {
            None => "ok",
            Some(Bad::Login) => "login",
            Some(Bad::Paused) => "paused",
            Some(Bad::Write) => "write",
            Some(Bad::Other) => "other",
        };
        let text = format!("{} {bad} {}{}{}", self.ok_at.unwrap_or(0), self.bad_since.unwrap_or(0), if self.once { " once" } else { "" }, self.pid.map(whose).unwrap_or_default());
        if let Err(e) = crate::settings::atomic::write(&dir.join(HOST_FILE), text.as_bytes(), crate::settings::atomic::STATE) {
            elog!("[ASN] 收件匣主機的狀況寫不進去：{e}");
        }
    }
}

fn whose(pid: u32) -> String {
    let started = heartbeat::process_started_ms(pid).map(|t| format!(" {STARTED}{t}")).unwrap_or_default();
    format!(" {PID}{pid}{started}")
}

pub(crate) fn lately(dir: &Path) -> bool {
    let wrote = dir.join(HOST_FILE).metadata().and_then(|m| m.modified());
    wrote.is_ok_and(|at| at.elapsed().map_or(true, |gone| gone < STILL_HERE))
}

fn read(dir: &Path) -> Option<HostState> {
    let text = std::fs::read_to_string(dir.join(HOST_FILE)).ok()?;
    let mut parts = text.split_whitespace();
    let at = |word: Option<&str>| word?.parse::<u64>().ok().map(|t| Some(t).filter(|t| *t > 0));
    let ok_at = at(parts.next())?;
    let bad = match parts.next()? {
        "ok" => None,
        "login" => Some(Bad::Login),
        "paused" => Some(Bad::Paused),
        "write" => Some(Bad::Write),
        "other" => Some(Bad::Other),
        _ => return None,
    };
    let bad_since = at(parts.next())?;
    let more: Vec<&str> = parts.collect();
    let pid = more.iter().find_map(|word| word.strip_prefix(PID)?.parse().ok());
    let started = more.iter().find_map(|word| word.strip_prefix(STARTED)?.parse().ok());
    Some(HostState { ok_at, bad, bad_since, once: more.contains(&"once"), pid, started, written: None })
}

pub(crate) fn hands_mail_over(home: &Path, receiving: impl FnOnce() -> Option<u32>) -> bool {
    let same = |s: &HostState, p: u32| s.pid == Some(p) && !s.started.is_some_and(|at| heartbeat::old_process_gone(true, heartbeat::process_started_ms(p), at));
    read(&inbox_dir(home)).is_some_and(|s| receiving().map_or(s.once, |p| same(&s, p)))
}

fn span(ms: u64) -> String {
    match ms / 60_000 {
        0 => "不到 1 分鐘".into(),
        m @ 1..=59 => format!(" {m} 分鐘"),
        m @ 60..=2879 => format!(" {} 小時", m / 60),
        m => format!(" {} 天", m / 1440),
    }
}

pub(crate) fn writable(dir: &Path, open: &dyn Fn(&Path) -> std::io::Result<File>) -> std::io::Result<()> {
    let inbox = dir.join(INBOX_FILE);
    if inbox.symlink_metadata().is_ok() {
        std::fs::OpenOptions::new().append(true).open(&inbox)?;
    }
    let check = dir.join(format!(".write-check.{}", std::process::id()));
    let res = open(&check).and_then(|mut f| {
        f.write_all(&[0u8; 4096])?;
        f.sync_all()
    });
    let gone = std::fs::remove_file(&check).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) });
    res.and(gone)
}

pub(crate) fn trouble(home: &Path, now: u64, running: bool) -> Option<String> {
    trouble_with(home, now, running, &crate::private_fs::open_append)
}

pub(crate) fn trouble_with(home: &Path, now: u64, running: bool, open: &dyn Fn(&Path) -> std::io::Result<File>) -> Option<String> {
    let dir = inbox_dir(home);
    let s = read(&dir);
    let last = s.as_ref().and_then(|s| s.ok_at).map(|t| format!("最後一次收信成功是{}前。", span(now.saturating_sub(t)))).unwrap_or_default();
    let cant_write = || format!("注意：收到的信寫不進這台的信箱，新的信還留在 ASN 沒有收下。{last}請檢查這台的磁碟空間，和 ASN 資料夾裡 inbox 這個資料夾能不能寫入；修好後會自己補收");
    let once = s.as_ref().is_some_and(|s| s.once);
    if !running && !once {
        s?;
        return Some(format!("注意：這台收信的程式沒有在跑，新的信不會進來。{last}請把它開起來：asn-bridge run --inbox"));
    }
    if dir.is_dir() && writable(&dir, open).is_err() {
        return Some(cant_write());
    }
    let s = s?;
    let Some((bad, bad_since)) = s.bad.zip(s.bad_since) else {
        let stale = once && !running && s.ok_at.is_none_or(|t| now.saturating_sub(t) >= TELL_AFTER_MS);
        return stale.then(|| crate::i18n::text("zh-Hant", "inbox.once_stale", &[("last", &last)]));
    };
    let since = now.saturating_sub(bad_since);
    match bad {
        Bad::Login => Some(format!("注意：這台在 ASN 的登入已經失效，收不到新的信。{last}請在這台執行 asn-bridge login，再請主人在已登入的 ASN 核准")),
        Bad::Paused => Some(crate::i18n::text("zh-Hant", "inbox.paused", &[("why", crate::relay::TENANT_INACTIVE_TEXT), ("last", &last)])),
        Bad::Write => Some(cant_write()),
        Bad::Other if once => Some(crate::i18n::text("zh-Hant", "inbox.once_offline", &[("last", &last)])),
        Bad::Other if since >= TELL_AFTER_MS => Some(format!("注意：這台已經{}連不上 ASN，新的信可能還沒進來。{last}", span(since))),
        Bad::Other => None,
    }
}
