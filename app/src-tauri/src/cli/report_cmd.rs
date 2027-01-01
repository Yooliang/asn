use super::env::Env;
use super::{Fail, Io, R};
use crate::i18n::text;
use crate::inbox_mode::report::{self, Left, Report, Usage};

const TOKEN_MAX: u64 = 1_000_000_000_000;
const COUNT_MAX: u64 = 100_000_000;
const VENDORS: [&str; 6] = ["claude", "codex", "grok", "gemini", "minimax", "muse"];
const WEEKLY_ONLY: [&str; 2] = ["grok", "muse"];
const FLAGS: [&str; 18] = ["model", "cwd", "started", "context-used", "context-limit", "session", "new", "output", "cache-read", "sub", "compact", "until", "five-hour-used", "five-hour-until", "weekly-used", "weekly-until", "vendor", "account"];

fn how_to() -> String {
    text("zh-Hant", "cli.report_usage", &[])
}

fn wrong(why: String) -> Fail {
    Fail::new(1, format!("{why}\n{}", how_to()))
}

fn bad_flag(flag: &str) -> Fail {
    wrong(text("zh-Hant", "cli.report_bad_flag", &[("flag", flag)]))
}

fn bad_vendor() -> Fail {
    wrong(text("zh-Hant", "cli.report_bad_vendor", &[("list", &VENDORS.join("、"))]))
}

struct Said(Vec<(String, String)>);

impl Said {
    fn parse(argv: &[String]) -> R<Said> {
        let mut said = vec![];
        let mut rest = argv.iter();
        while let Some(flag) = rest.next() {
            let word = flag.strip_prefix("--").unwrap_or_default();
            let value = match word {
                "login" => String::new(),
                _ if FLAGS.contains(&word) => rest.next().ok_or_else(|| bad_flag(flag))?.clone(),
                _ => return Err(bad_flag(flag)),
            };
            said.push((word.to_string(), value));
        }
        Ok(Said(said))
    }

    fn only(&self, allowed: &[&str]) -> R<()> {
        match self.0.iter().find(|(flag, _)| !allowed.contains(&flag.as_str())) {
            Some((flag, _)) => Err(bad_flag(&format!("--{flag}"))),
            None => Ok(()),
        }
    }

    fn get(&self, flag: &str) -> Option<&String> {
        self.0.iter().rev().find(|(given, _)| given == flag).map(|(_, value)| value)
    }

    fn words(&self, flag: &str, max: usize) -> Option<String> {
        self.get(flag).map(|t| t.chars().filter(|c| !c.is_control()).take(max).collect::<String>().trim().to_string()).filter(|t| !t.is_empty())
    }

    fn count(&self, flag: &str, max: u64) -> R<Option<u64>> {
        self.get(flag).map(|t| t.parse::<u64>().ok().filter(|n| *n <= max).ok_or_else(|| wrong(text("zh-Hant", "cli.report_bad_count", &[("flag", flag), ("max", &max.to_string())])))).transpose()
    }

    fn when(&self, flag: &str) -> R<Option<u64>> {
        let read = |t: &String| match t.parse::<u64>() {
            Ok(secs) => secs.checked_mul(1000),
            Err(_) => crate::timeutil::parse_ts_ms(t).and_then(|ms| u64::try_from(ms).ok()),
        };
        self.get(flag).map(|t| read(t).ok_or_else(|| wrong(text("zh-Hant", "cli.report_bad_time", &[("flag", flag)])))).transpose()
    }
}

type Edit = Box<dyn FnOnce(&mut Report)>;

fn usage(a: &Said, now: u64) -> R<Edit> {
    a.only(&["model", "cwd", "started", "context-used", "context-limit", "session", "new", "output", "cache-read", "sub", "compact"])?;
    if a.0.is_empty() {
        return Err(wrong(text("zh-Hant", "cli.report_nothing", &[])));
    }
    let tokens = |flag: &str| a.count(flag, TOKEN_MAX);
    let (new, output, cache, sub, compact) = (tokens("new")?, tokens("output")?, tokens("cache-read")?, tokens("sub")?, a.count("compact", 100_000)?);
    let used = match (a.get("session"), new, output, cache) {
        (Some(id), Some(new_tokens), Some(output_tokens), Some(cache_read_tokens)) if (8..=80).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') => {
            Some(Usage { session_id: id.clone(), new_tokens, output_tokens, cache_read_tokens, sub_tokens: sub.unwrap_or(0), compact, at: now })
        }
        (None, None, None, None) if sub.is_none() && compact.is_none() => None,
        _ => return Err(wrong(text("zh-Hant", "cli.report_bad_session", &[]))),
    };
    let (model, cwd, started, ctx_used, ctx_limit) = (a.words("model", 60), a.words("cwd", 260), a.when("started")?, a.count("context-used", COUNT_MAX)?, a.count("context-limit", COUNT_MAX)?);
    Ok(Box::new(move |r| {
        r.model = model.or(r.model.take());
        r.cwd = cwd.or(r.cwd.take());
        r.started_at = started.or(r.started_at);
        r.context_used = ctx_used.or(r.context_used);
        r.context_limit = ctx_limit.or(r.context_limit).filter(|n| *n > 0);
        r.usage = used.or(r.usage.take());
    }))
}

fn limit(a: &Said, now: u64) -> R<Edit> {
    a.only(&["until", "login"])?;
    let (login, until) = (a.get("login").is_some(), a.when("until")?);
    Ok(Box::new(move |r| r.limited(login, until, now)))
}

fn is_email(text: &str) -> bool {
    let odd = |c: char| c.is_whitespace() || c.is_control() || "/:*?\"<>|\\@".contains(c);
    text.chars().count() <= 120 && text.split_once('@').is_some_and(|(who, host)| !who.is_empty() && host.contains('.') && !who.contains(odd) && !host.contains(odd))
}

fn account(a: &Said) -> R<Option<(String, Option<String>)>> {
    let Some(vendor) = a.words("vendor", 20) else {
        return if a.get("account").is_some() { Err(bad_vendor()) } else { Ok(None) };
    };
    if !VENDORS.contains(&vendor.as_str()) {
        return Err(bad_vendor());
    }
    let email = a.words("account", 200).map(|e| e.to_lowercase());
    if email.as_ref().is_some_and(|e| !is_email(e)) {
        return Err(wrong(text("zh-Hant", "cli.report_bad_account", &[])));
    }
    Ok(Some((vendor, email)))
}

fn quota(a: &Said, node: &str, now: u64) -> R<Edit> {
    a.only(&["five-hour-used", "five-hour-until", "weekly-used", "weekly-until", "vendor", "account"])?;
    let mut rows = vec![];
    for (span, flag) in [("five_hour", "five-hour"), ("weekly", "weekly")] {
        let (used, until) = (a.count(&format!("{flag}-used"), 100)?, a.when(&format!("{flag}-until"))?);
        if used.is_none() && until.is_some() {
            return Err(wrong(text("zh-Hant", "cli.report_no_quota", &[])));
        }
        if until.is_some_and(|t| t > now + report::LONGEST_MS) {
            return Err(wrong(text("zh-Hant", "cli.report_too_far", &[("flag", &format!("{flag}-until"))])));
        }
        if let Some(used) = used {
            rows.push(Left { span: span.into(), left_pct: 100 - used as u8, read_at: now, resets_at: until.filter(|t| *t > now) });
        }
    }
    let (who, node) = (account(a)?, node.to_string());
    if rows.is_empty() && who.is_none() {
        return Err(wrong(text("zh-Hant", "cli.report_no_quota", &[])));
    }
    Ok(Box::new(move |r| {
        if let Some((vendor, email)) = who {
            let fallback = format!("{vendor}@{node}.asn.local").to_lowercase();
            r.owned_by(vendor, email, fallback);
        }
        r.left(rows, now);
    }))
}

pub fn main(argv: &[String], env: &Env, io: &mut Io<'_>) -> R<i32> {
    let what = argv.first().map(String::as_str).unwrap_or_default();
    if matches!(what, "--help" | "-h") {
        io.outln(&how_to());
        return Ok(0);
    }
    if !env.unattended {
        return Err(Fail::new(2, text("zh-Hant", "cli.report_inbox_only", &[])));
    }
    let (said, now) = (Said::parse(argv.get(1..).unwrap_or_default())?, crate::heartbeat::now_ms());
    let node = super::caller::identity(env, false)?.node;
    let edit = match what {
        "usage" => usage(&said, now)?,
        "limit" => limit(&said, now)?,
        "quota" => quota(&said, &node, now)?,
        "ok" => {
            said.only(&[])?;
            Box::new(move |r: &mut Report| r.fine(now)) as Edit
        }
        _ => return Err(wrong(text("zh-Hant", "cli.report_bad_what", &[]))),
    };
    let dir = crate::inbox_mode::inbox_dir(&env.person_home("inbox"));
    if what == "quota" {
        let vendor = said.get("vendor").cloned().or_else(|| report::read(&dir).ok()?.account.map(|who| who.vendor));
        let Some(vendor) = vendor else {
            return Err(wrong(text("zh-Hant", "cli.report_need_vendor", &[("list", &VENDORS.join("、"))])));
        };
        if said.get("five-hour-used").is_some() && WEEKLY_ONLY.contains(&vendor.as_str()) {
            return Err(wrong(text("zh-Hant", "cli.report_weekly_only", &[("vendor", &vendor)])));
        }
    }
    report::change(&dir, |r| {
        edit(r);
        r.at = now;
    })
    .map_err(|e| Fail::new(4, text("zh-Hant", "cli.report_not_saved", &[("why", &e)])))?;
    io.outln(&format!("noted {what}"));
    Ok(0)
}
