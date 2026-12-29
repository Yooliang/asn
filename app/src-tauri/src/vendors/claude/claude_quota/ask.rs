use super::*;
use crate::agent_setup::proc::{ran_too_long, run_capture, run_capture_in};
use crate::i18n::text;
use std::cell::{Cell, OnceCell};
use std::sync::atomic::AtomicBool;
use std::time::Duration;

const ARGS: [&str; 7] = ["-p", "/usage", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--safe-mode"];
const OLDEST: [u64; 3] = [2, 1, 273];
const VERSION_LIMIT: Duration = Duration::from_secs(5);
const ASK_LIMIT: Duration = Duration::from_secs(30);
const MAX_OUT: u64 = 1024 * 1024;
const RECHECK_MS: i64 = 60 * 60_000;
const HOLDER: &str = "claude_usage";

pub(super) const NOT_READY: &str = "not_ready";
pub(super) const NO_RUN: &str = "no_run";
pub(super) const TOO_SLOW: &str = "too_slow";
pub(super) const NO_DATA: &str = "no_data";
pub(super) const UNREADABLE: &str = "unreadable";
pub(super) const SPENT: &str = "spent";

static STOPPED: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, PartialEq)]
pub enum Asked {
    Windows(Vec<Value>),
    Busy,
    Failed(&'static str),
}

pub(crate) fn asks_usage(args: &[String]) -> bool {
    args.windows(2).any(|w| w[0] == ARGS[0] && w[1] == ARGS[1])
}

fn spent(v: &Value) -> bool {
    let positive = |p: &str| v.pointer(p).and_then(Value::as_f64).is_some_and(|n| n > 0.0);
    positive("/total_cost_usd")
        || (v["type"] == "result" && ["/usage/input_tokens", "/usage/output_tokens"].iter().any(|p| positive(p)))
        || positive("/usage_report/session/total_cost_usd")
        || v.pointer("/usage_report/session/model_usage").and_then(Value::as_object).is_some_and(|m| !m.is_empty())
}

fn row<'a>(rows: &'a [Value], group: &str, kind: &str) -> Result<Option<&'a Value>, &'static str> {
    let main: Vec<&Value> = rows.iter().filter(|r| r["kind"] == kind).collect();
    match main[..] {
        [one] => Ok(Some(one)),
        [] if rows.iter().all(|r| r["group"] != group) => Ok(None),
        _ => Err(UNREADABLE),
    }
}

pub(super) fn read_out(out: &str, now_ms: i64) -> Result<Vec<Value>, &'static str> {
    let lines: Vec<Value> = out.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    if lines.iter().any(spent) {
        return Err(SPENT);
    }
    let report = lines.iter().rev().find_map(|v| v.get("usage_report")).ok_or(NO_DATA)?;
    let rows = match &report["rate_limits"]["limits"] {
        Value::Array(rows) => rows,
        Value::Null => return Err(NO_DATA),
        _ => return Err(UNREADABLE),
    };
    let mut usage = serde_json::Map::new();
    for (key, group, kind) in [("five_hour", "session", "session"), ("seven_day", "weekly", "weekly_all")] {
        if let Some(r) = row(rows, group, kind)? {
            usage.insert(key.into(), json!({ "utilization": r["percent"], "resets_at": r["resets_at"] }));
        }
    }
    let windows = windows_of(&Value::Object(usage), now_ms).map_err(|_| UNREADABLE)?;
    if windows.is_empty() {
        return Err(if rows.is_empty() { NO_DATA } else { UNREADABLE });
    }
    Ok(windows)
}

pub(super) fn new_enough(version: &str) -> bool {
    let mut parts = version.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
    let got = [(); 3].map(|_| parts.next().unwrap_or(0));
    got >= OLDEST
}

fn env_for(home: &Path, cfg_env: Option<OsString>) -> Vec<(String, String)> {
    let mut env = crate::launch::config::child_env();
    env.retain(|k, _| !k.eq_ignore_ascii_case("CLAUDE_CONFIG_DIR") && !k.to_ascii_uppercase().starts_with("ANTHROPIC"));
    if let Some(dir) = crate::claude_login::live_config_dir(cfg_env) {
        env.insert("CLAUDE_CONFIG_DIR".into(), dir.to_string_lossy().into_owned());
    }
    env.insert(if cfg!(windows) { "USERPROFILE" } else { "HOME" }.into(), home.to_string_lossy().into_owned());
    for quiet in ["DISABLE_AUTOUPDATER", "DISABLE_TELEMETRY", "DISABLE_ERROR_REPORTING"] {
        env.insert(quiet.into(), "1".into());
    }
    env.into_iter().collect()
}

pub(super) struct AskFirst {
    http: HttpNet,
    find: fn() -> Option<PathBuf>,
    limit: Duration,
    stopped: &'static AtomicBool,
    exe: OnceCell<Option<PathBuf>>,
    asked: Cell<Option<Result<(), &'static str>>>,
}

impl AskFirst {
    pub(super) fn real() -> AskFirst {
        AskFirst::with(HttpNet::real(), || crate::agent_tools::resolve_binary("claude"), ASK_LIMIT, &STOPPED)
    }

    pub(super) fn with(http: HttpNet, find: fn() -> Option<PathBuf>, limit: Duration, stopped: &'static AtomicBool) -> AskFirst {
        AskFirst { http, find, limit, stopped, exe: OnceCell::new(), asked: Cell::new(None) }
    }

    fn exe(&self) -> Option<&PathBuf> {
        self.exe
            .get_or_init(|| {
                let exe = (self.find)()?;
                let (code, out) = run_capture(&exe, &["--version"], VERSION_LIMIT).ok()?;
                (code == 0 && crate::agent_tools::parse_version(&out).is_some_and(|v| new_enough(&v))).then_some(exe)
            })
            .as_ref()
    }

    fn run(&self, home: &Path, cfg_env: Option<OsString>, now_ms: i64) -> Asked {
        let Some(exe) = self.exe() else { return Asked::Failed(NOT_READY) };
        let Some(_held) = claude_accounts::try_hold(HOLDER) else { return Asked::Busy };
        let cwd = live_cred_path(home, cfg_env.clone()).parent().filter(|d| d.is_dir()).unwrap_or(home).to_path_buf();
        let got = match run_capture_in(exe, &ARGS, &cwd, self.limit, &env_for(home, cfg_env), MAX_OUT) {
            Ok((code, out)) => read_out(&out, now_ms).map_err(|why| if code != 0 && why == NO_DATA { NO_RUN } else { why }),
            Err(why) if ran_too_long(&why) => Err(TOO_SLOW),
            Err(_) => Err(NO_RUN),
        };
        match got {
            Ok(windows) => Asked::Windows(windows),
            Err(why) => {
                if why == SPENT {
                    self.stopped.store(true, Ordering::SeqCst);
                }
                Asked::Failed(why)
            }
        }
    }
}

impl Net for AskFirst {
    fn profile(&self, cred: &[u8]) -> Result<Value, HttpFail> {
        self.http.profile(cred)
    }
    fn usage(&self, cred: &[u8]) -> Result<Value, HttpFail> {
        self.http.usage(cred)
    }
    fn can_ask(&self) -> bool {
        let ready = !self.stopped.load(Ordering::SeqCst) && self.exe().is_some();
        if !ready && self.asked.get().is_none() {
            self.asked.set(Some(Err(if self.stopped.load(Ordering::SeqCst) { SPENT } else { NOT_READY })));
        }
        ready
    }
    fn ask(&self, home: &Path, cfg_env: Option<OsString>, now_ms: i64) -> Asked {
        let got = self.run(home, cfg_env, now_ms);
        self.asked.set(match &got {
            Asked::Windows(_) => Some(Ok(())),
            Asked::Failed(why) => Some(Err(why)),
            Asked::Busy => None,
        });
        got
    }
    fn asked(&self) -> Option<Result<(), &'static str>> {
        self.asked.get()
    }
}

fn why_text(why: &str) -> String {
    match why {
        NOT_READY => text("zh-Hant", "quota.ask_not_ready", &[]),
        TOO_SLOW => text("zh-Hant", "quota.ask_too_slow", &[]),
        NO_DATA => text("zh-Hant", "quota.ask_no_data", &[]),
        UNREADABLE => text("zh-Hant", "quota.ask_unreadable", &[]),
        SPENT => text("zh-Hant", "quota.ask_spent", &[]),
        _ => text("zh-Hant", "quota.ask_no_run", &[]),
    }
}

#[derive(Default)]
pub(super) struct SourceLog(Option<Result<(), &'static str>>);

impl SourceLog {
    pub(super) fn note(&mut self, now: Option<Result<(), &'static str>>) -> Option<String> {
        let now = now.filter(|n| self.0 != Some(*n))?;
        self.0 = Some(now);
        Some(match now {
            Ok(()) => text("zh-Hant", "quota.source_claude_code", &[]),
            Err(why) => text("zh-Hant", "quota.source_direct", &[("why", &why_text(why))]),
        })
    }
}

#[derive(Default)]
pub(super) struct Checked {
    email: String,
    mark: Option<i64>,
    at_ms: i64,
    org: Option<OrgInfo>,
}

impl Checked {
    pub(super) fn check(&mut self, home: &Path, cfg_env: Option<OsString>, now_ms: i64, net: &dyn Net, busy: &dyn Fn() -> bool) -> Result<(), Skip> {
        let Some(email) = live_email(home, cfg_env.clone()) else { return Ok(()) };
        if busy() {
            return Err(Skip::Switching);
        }
        let mark = Loop::mark(home, &cfg_env);
        let same = self.email == email;
        if (same && self.mark == mark && (0..RECHECK_MS).contains(&(now_ms - self.at_ms))) || !net.can_ask() {
            return Ok(());
        }
        let cred = std::fs::read(live_cred_path(home, cfg_env)).unwrap_or_default();
        if token_of(&cred).is_none() || expires_at_ms(&cred).is_some_and(|e| e <= now_ms) {
            return Ok(());
        }
        let Ok(profile) = net.profile(&cred) else { return Ok(()) };
        match claude_accounts::account_of_profile(&profile) {
            Some((owner, _)) if owner != email => {
                *self = Checked::default();
                Err(Skip::Mismatch)
            }
            Some(_) => {
                *self = Checked { email, mark, at_ms: now_ms, org: Some(claude_accounts::org_of_profile(&profile)) };
                Ok(())
            }
            None => Ok(()),
        }
    }

    pub(super) fn fill(&self, state: &mut State) {
        if state.org.is_none() && state.email.as_deref() == Some(self.email.as_str()) {
            state.org = self.org.clone();
        }
    }
}
