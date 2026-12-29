use crate::i18n::text;
use crate::timeutil::{civil_from_days, parse_ts_ms};
use serde::Serialize;
use serde_json::Value;
use std::cmp::Ordering;

#[path = "quota_widget/when.rs"]
pub(crate) mod when;
#[path = "quota_widget/kept.rs"]
pub(crate) mod kept;
#[cfg(any(target_os = "android", test))]
#[path = "quota_widget/phone.rs"]
pub(crate) mod phone;
use when::{day_name, reset_when};

pub(crate) const FIVE_HOUR_STALE_MS: i64 = 30 * 60_000;
pub(crate) const STALE_MS: i64 = 6 * 3_600_000;
const FIVE_GONE_MS: i64 = 60 * 60_000;
const WARN_BELOW: u8 = 30;
const LOW_BELOW: u8 = 10;
#[cfg(desktop)]
pub(crate) const DESK_ROWS: usize = 8;
const DAY_MINUTES: u32 = 24 * 60;
const VENDORS: [(&str, &str); 7] = [("claude", "Claude"), ("codex", "Codex"), ("gemini", "Gemini"), ("grok", "Grok"), ("minimax", "MiniMax"), ("muse", "Muse"), ("deepseek", "DeepSeek")];

#[derive(Clone, Copy)]
pub(crate) struct Ask<'a> {
    pub now: i64,
    pub offset_min: i64,
    pub lang: &'a str,
    pub max_rows: usize,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub(crate) struct Cell {
    pub pct: Option<u8>,
    pub text: String,
    pub level: &'static str,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub(crate) struct Word {
    pub text: String,
    pub level: &'static str,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub(crate) struct Ring {
    pub cell: Cell,
    pub lines: Vec<String>,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub(crate) struct Row {
    pub key: String,
    pub vendor: String,
    pub vendor_name: String,
    pub name: String,
    pub first: bool,
    pub five: Option<Cell>,
    pub week: Option<Cell>,
    pub reset: String,
    pub word: Option<Word>,
    pub ring: Ring,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub(crate) struct Brief {
    pub key: String,
    pub vendor: String,
    pub vendor_name: String,
    pub name: String,
    pub cell: Cell,
    pub reset: String,
    pub reset_line: String,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub(crate) struct Foot {
    pub strong: String,
    pub text: String,
}

#[derive(Serialize, Debug, PartialEq, Clone, Default)]
pub(crate) struct View {
    pub read_at: Option<i64>,
    pub rows: Vec<Row>,
    pub all: Vec<Row>,
    pub briefs: Vec<Brief>,
    pub more: String,
    pub foot: Vec<Foot>,
}

#[derive(Clone, Debug)]
struct Win {
    minutes: u32,
    pct: u8,
    reset: Option<i64>,
    read: i64,
    node: String,
}

impl Win {
    fn five(&self) -> bool {
        self.minutes == 300
    }
    fn over(&self, now: i64) -> bool {
        self.reset.is_some_and(|t| t <= now)
    }
    fn old(&self, now: i64) -> bool {
        now - self.read > if self.five() { FIVE_HOUR_STALE_MS } else { STALE_MS }
    }
    fn pct(&self, now: i64) -> Option<u8> {
        (!self.over(now) && (self.pct == 0 && self.reset.is_some() || !self.old(now))).then_some(self.pct)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Rank {
    Weekly,
    Shorter,
    NoReset,
    Used,
    Relogin,
    Unread,
}

struct Account {
    vendor: String,
    account: String,
    short: String,
    five: Option<Win>,
    week: Option<Win>,
    read: Option<i64>,
    rank: Rank,
    when: i64,
}

fn minutes_of(window: &str) -> u32 {
    match window {
        "five_hour" => 300,
        "weekly" => 7 * DAY_MINUTES,
        other => other.strip_prefix('w').and_then(|n| n.parse().ok()).unwrap_or(7 * DAY_MINUTES),
    }
}

fn time_of(v: Option<&Value>) -> Option<i64> {
    v.and_then(Value::as_str).and_then(parse_ts_ms)
}

fn windows_of(entry: &Value) -> Vec<Win> {
    let list = entry["windows"].as_array().map(Vec::as_slice).unwrap_or_default();
    let all: Vec<Win> = list
        .iter()
        .filter_map(|w| {
            let pct = w["left_pct"].as_f64().filter(|p| (0.0..=100.0).contains(p))?;
            Some(Win { minutes: minutes_of(w["name"].as_str().unwrap_or_default()), pct: pct.round() as u8, reset: time_of(w.get("resets_at")), read: time_of(w.get("read_at"))?, node: w["read_node"].as_str().unwrap_or_default().to_string() })
        })
        .collect();
    let claude = entry["vendor"].as_str() == Some("claude");
    let ultra = entry["plan"].as_str().is_some_and(|p| p.to_ascii_lowercase().contains("ultra"));
    let gone = |w: &Win| claude && w.five() && (ultra || all.iter().any(|o| o.minutes == 7 * DAY_MINUTES && o.node == w.node && o.read - w.read > FIVE_GONE_MS));
    all.iter().filter(|w| !gone(w)).cloned().collect()
}

fn pick(wins: &[Win], best: u32, now: i64, fits: impl Fn(u32) -> bool) -> Option<Win> {
    let used = wins.iter().filter(|w| fits(w.minutes) && w.pct == 0 && w.reset.is_some() && !w.over(now)).max_by_key(|w| w.reset);
    used.or_else(|| wins.iter().find(|w| w.minutes == best)).or_else(|| wins.iter().filter(|w| fits(w.minutes)).min_by_key(|w| w.minutes)).cloned()
}

fn login_lost(entry: &Value) -> bool {
    entry["nodes"].as_array().is_some_and(|nodes| nodes.iter().any(|n| n["login_failed"] == true))
}

fn account_of(entry: &Value, now: i64) -> Option<Account> {
    let text_of = |key: &str| entry[key].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let (vendor, account) = (text_of("vendor")?.to_lowercase(), text_of("account")?);
    let wins = windows_of(entry);
    let (five, week) = (pick(&wins, 300, now, |m| m < DAY_MINUTES), pick(&wins, 7 * DAY_MINUTES, now, |m| m >= DAY_MINUTES));
    let shown: Vec<&Win> = five.iter().chain(week.iter()).collect();
    let back = shown.iter().filter(|w| w.pct == 0 && !w.over(now)).map(|w| w.reset.unwrap_or(i64::MAX)).max();
    let coming = |w: &Option<Win>| w.as_ref().and_then(|w| w.reset).filter(|t| *t > now);
    let (rank, when) = if login_lost(entry) {
        (Rank::Relogin, 0)
    } else if shown.is_empty() || shown.iter().all(|w| w.pct(now).is_none() && !w.over(now)) {
        (Rank::Unread, 0)
    } else if let Some(t) = back {
        (Rank::Used, t)
    } else if let Some(t) = coming(&week) {
        (Rank::Weekly, t)
    } else if let Some(t) = coming(&five).filter(|_| week.is_none()) {
        (Rank::Shorter, t)
    } else {
        (Rank::NoReset, 0)
    };
    let read = shown.iter().map(|w| w.read).max();
    Some(Account { short: account.split('@').next().unwrap_or(&account).to_string(), vendor, account, five, week, read, rank, when })
}

fn vendor_rank(vendor: &str) -> usize {
    VENDORS.iter().position(|(key, _)| *key == vendor).unwrap_or(VENDORS.len())
}

fn vendor_name(vendor: &str) -> String {
    VENDORS.iter().find(|(key, _)| *key == vendor).map_or_else(|| vendor.to_string(), |(_, name)| name.to_string())
}

fn soonest(a: &Account, b: &Account) -> Ordering {
    (a.rank, a.when, vendor_rank(&a.vendor), &a.account).cmp(&(b.rank, b.when, vendor_rank(&b.vendor), &b.account))
}

fn accounts_of(roster: &Value, now: i64) -> Vec<Account> {
    let mut list: Vec<Account> = roster["accounts"].as_array().map(Vec::as_slice).unwrap_or_default().iter().filter_map(|e| account_of(e, now)).collect();
    let twins: Vec<bool> = list.iter().map(|a| list.iter().filter(|b| b.vendor == a.vendor && b.short == a.short).count() > 1).collect();
    for (a, twin) in list.iter_mut().zip(twins) {
        if twin {
            a.short = a.account.clone();
        }
    }
    list.sort_by(soonest);
    list
}

fn by_vendor(list: &[Account]) -> Vec<&Account> {
    let mut seen: Vec<&str> = Vec::new();
    for a in list {
        if !seen.contains(&a.vendor.as_str()) {
            seen.push(&a.vendor);
        }
    }
    seen.iter().flat_map(|v| list.iter().filter(move |a| a.vendor == *v)).collect()
}

fn level(pct: u8) -> &'static str {
    match pct {
        p if p < LOW_BELOW => "low",
        p if p < WARN_BELOW => "mid",
        _ => "ok",
    }
}

fn cell_of(pct: Option<u8>, ask: &Ask) -> Cell {
    match pct {
        Some(0) => Cell { pct: Some(0), text: text(ask.lang, "widget.used_up", &[]), level: "low" },
        Some(p) => Cell { pct: Some(p), text: format!("{p}%"), level: level(p) },
        None => Cell { pct: None, text: "—".into(), level: "none" },
    }
}

fn window_label(w: &Win, ask: &Ask) -> String {
    if w.minutes < DAY_MINUTES { text(ask.lang, "widget.five", &[]) } else { text(ask.lang, "widget.week", &[]) }
}

fn ring_of(a: &Account, word: &Option<Word>, ask: &Ask) -> Ring {
    if let Some(w) = word.as_ref().filter(|_| matches!(a.rank, Rank::Relogin | Rank::Unread)) {
        return Ring { cell: cell_of(None, ask), lines: vec![w.text.clone()] };
    }
    let live: Vec<(&Win, u8)> = a.five.iter().chain(a.week.iter()).filter_map(|w| w.pct(ask.now).map(|p| (w, p))).collect();
    let Some((least, pct)) = live.iter().min_by_key(|(_, p)| *p).copied() else {
        return Ring { cell: cell_of(None, ask), lines: vec![text(ask.lang, "widget.waiting", &[])] };
    };
    let mut lines = vec![reset_when(least.reset, ask)];
    if pct < LOW_BELOW {
        let window = window_label(least, ask);
        lines.insert(0, if pct == 0 { text(ask.lang, "widget.window_used", &[("window", &window)]) } else { text(ask.lang, "widget.window_low", &[("window", &window)]) });
    } else if let Some((other, p)) = live.iter().find(|(w, _)| w.minutes != least.minutes) {
        lines.push(text(ask.lang, "widget.window_left", &[("window", &window_label(other, ask)), ("pct", &p.to_string())]));
    }
    lines.retain(|l| !l.is_empty());
    Ring { cell: cell_of(Some(pct), ask), lines }
}

fn row_of(a: &Account, first: bool, ask: &Ask) -> Row {
    let word = match a.rank {
        Rank::Relogin => Some(Word { text: text(ask.lang, "widget.relogin", &[]), level: "low" }),
        Rank::Unread => Some(Word { text: text(ask.lang, "widget.unread", &[]), level: "none" }),
        _ => None,
    };
    let cell = |w: &Option<Win>| w.as_ref().filter(|_| word.is_none()).map(|w| cell_of(w.pct(ask.now), ask));
    let ring = ring_of(a, &word, ask);
    Row { key: key_of(a), vendor: a.vendor.clone(), vendor_name: vendor_name(&a.vendor), name: a.short.clone(), first, five: cell(&a.five), week: cell(&a.week), reset: day_of(a, ask), word, ring }
}

fn key_of(a: &Account) -> String {
    format!("{}|{}", a.vendor, a.account)
}

fn long_window(a: &Account) -> Option<&Win> {
    a.week.as_ref().or(a.five.as_ref())
}

fn day_of(a: &Account, ask: &Ask) -> String {
    if matches!(a.rank, Rank::Relogin | Rank::Unread) {
        return String::new();
    }
    long_window(a).and_then(|w| w.reset).filter(|t| *t > ask.now).map(|t| day_name(t, ask)).unwrap_or_default()
}

fn brief_of(a: &Account, ask: &Ask) -> Brief {
    let usable = !matches!(a.rank, Rank::Relogin | Rank::Unread);
    let pct = if a.rank == Rank::Used { Some(0) } else { long_window(a).and_then(|w| w.pct(ask.now)) };
    let reset = if a.rank == Rank::Used { Some(a.when).filter(|t| *t < i64::MAX).map(|t| day_name(t, ask)).unwrap_or_default() } else { day_of(a, ask) };
    let reset_line = match (a.rank, reset.is_empty()) {
        (Rank::Relogin, _) => text(ask.lang, "widget.relogin", &[]),
        (Rank::Unread, _) => text(ask.lang, "widget.unread", &[]),
        (_, true) => String::new(),
        _ => text(ask.lang, "widget.reset_day", &[("day", &reset)]),
    };
    Brief { key: key_of(a), vendor: a.vendor.clone(), vendor_name: vendor_name(&a.vendor), name: a.short.clone(), cell: cell_of(pct.filter(|_| usable), ask), reset, reset_line }
}

fn briefs_of(list: &[Account], ask: &Ask) -> Vec<Brief> {
    let mut keys: Vec<&str> = list.iter().map(|a| a.vendor.as_str()).collect();
    keys.sort_by_key(|v| (vendor_rank(v), *v));
    keys.dedup();
    keys.iter().filter_map(|v| list.iter().find(|a| a.vendor == *v)).map(|a| brief_of(a, ask)).collect()
}

fn least_live(a: &Account, now: i64) -> Option<(&Win, u8)> {
    a.five.iter().chain(a.week.iter()).filter_map(|w| w.pct(now).map(|p| (w, p))).min_by_key(|(_, p)| *p)
}

fn foot_of(list: &[Account], ask: &Ask) -> Vec<Foot> {
    let who = |a: &Account| format!("{} {}", vendor_name(&a.vendor), a.short);
    let ready = |a: &&Account| !matches!(a.rank, Rank::Relogin | Rank::Unread);
    if let Some((a, w)) = list.iter().filter(ready).find_map(|a| least_live(a, ask.now).filter(|(_, p)| *p > 0 && *p < LOW_BELOW).map(|(w, _)| (a, w))) {
        let mut out = vec![Foot { strong: text(ask.lang, "widget.foot_low", &[("who", &who(a))]), text: Some(reset_when(w.reset, ask)).filter(|t| !t.is_empty()).map(|when| text(ask.lang, "widget.foot_when", &[("when", &when)])).unwrap_or_default() }];
        let spare = list.iter().filter(ready).filter(|b| b.vendor == a.vendor && b.account != a.account).filter_map(|b| least_live(b, ask.now).map(|(_, p)| (b, p))).max_by_key(|(_, p)| *p).filter(|(_, p)| *p >= LOW_BELOW);
        if let Some((b, p)) = spare {
            out.push(Foot { strong: String::new(), text: text(ask.lang, "widget.foot_spare", &[("name", &b.short), ("pct", &p.to_string())]) });
        }
        return out;
    }
    if let Some(a) = list.iter().find(|a| a.rank == Rank::Relogin) {
        return vec![Foot { strong: String::new(), text: text(ask.lang, "widget.foot_relogin", &[("who", &who(a)), ("vendor", &vendor_name(&a.vendor))]) }];
    }
    let shown = || list.iter().filter(ready).flat_map(|a| a.five.iter().chain(a.week.iter()).map(move |w| (a, w)));
    if let Some((a, w)) = shown().find(|(_, w)| w.over(ask.now)) {
        return vec![Foot { strong: String::new(), text: text(ask.lang, "widget.foot_reset", &[("who", &who(a)), ("window", &window_label(w, ask))]) }];
    }
    if shown().any(|(_, w)| w.old(ask.now)) {
        return vec![Foot { strong: String::new(), text: text(ask.lang, "widget.foot_old", &[]) }];
    }
    Vec::new()
}

fn more_of(hidden: &[Account], ask: &Ask) -> String {
    if hidden.is_empty() {
        return String::new();
    }
    let (count, lost) = (hidden.len().to_string(), hidden.iter().filter(|a| a.rank == Rank::Relogin).count());
    if lost == 0 {
        return text(ask.lang, "widget.more", &[("count", &count)]);
    }
    text(ask.lang, "widget.more_relogin", &[("count", &count), ("lost", &lost.to_string())])
}

pub(crate) fn view(roster: &Value, ask: &Ask) -> View {
    let list = accounts_of(roster, ask.now);
    let fits = list.len() <= ask.max_rows;
    let grouped = by_vendor(&list);
    let all: Vec<Row> = grouped.iter().enumerate().map(|(i, a)| row_of(a, i == 0 || grouped[i - 1].vendor != a.vendor, ask)).collect();
    let rows = if fits { all.clone() } else { list.iter().take(ask.max_rows).map(|a| row_of(a, true, ask)).collect() };
    let hidden = if fits { &[][..] } else { &list[ask.max_rows..] };
    View { read_at: list.iter().filter_map(|a| a.read).max(), rows, all, briefs: briefs_of(&list, ask), more: more_of(hidden, ask), foot: foot_of(&list, ask) }
}

pub(crate) fn clock(ms: i64, offset_min: i64) -> (i64, i64, i64, i64, i64, usize) {
    let secs = ms.div_euclid(1000) + offset_min * 60;
    let days = secs.div_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    let rest = secs.rem_euclid(86_400);
    (y, m, d, rest / 3600, rest % 3600 / 60, (days + 4).rem_euclid(7) as usize)
}

#[cfg(test)]
#[path = "quota_widget/tests.rs"]
mod tests;
