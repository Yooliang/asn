use super::*;
use std::future::Future;
use std::pin::Pin;

pub struct Place<'a> {
    pub home: &'a Path,
    pub user_home: &'a Path,
    pub now_ms: i64,
    pub free_bytes: Option<u64>,
}

pub struct Login {
    pub id: String,
    pub account: String,
    pub mark: Option<i64>,
    pub ready: bool,
}

pub struct Reading {
    pub email: String,
    pub windows: Vec<Value>,
    pub odd: Option<String>,
}

pub type Reads<'a> = Pin<Box<dyn Future<Output = Result<Option<Reading>, Failure>> + Send + 'a>>;
pub type Change = Box<dyn FnOnce(&mut Settings)>;

pub trait QuotaSource: Sync {
    fn vendor(&self) -> &'static str;
    fn label(&self, login: &Login) -> String;
    fn keeps(&self, s: &Settings, email: &str) -> bool;
    fn logins(&self, at: &Place, s: &Settings) -> Vec<Login>;
    fn reads_again_when_login_changes(&self) -> bool;
    fn read<'a>(&'a self, at: &'a Place<'a>, login: &'a Login) -> Reads<'a>;
    fn in_use_since(&self, _at: &Place, _since_ms: i64) -> bool {
        false
    }
    fn mark_after_failure(&self, _at: &Place, login: &Login) -> Option<i64> {
        login.mark
    }
    fn left_behind(&self, _at: &Place) -> Option<String> {
        None
    }
    fn sign_in_again(&self, login: &Login) -> String;
    fn other_reason(&self, _login: &Login, why: String) -> String {
        why
    }
    fn switch(&self, home: &Path, source: &str, on: bool) -> Option<Result<Change, String>>;
    fn show(&self, home: &Path, s: &Settings, failures: &HashMap<String, String>, page: &mut Value);
    fn fills(&self, _row: &Value) -> bool {
        false
    }
    fn rows(&self, _read: &HashMap<String, Vec<Value>>, _listed: &[String]) -> Vec<Value> {
        vec![]
    }
}

#[derive(Default)]
pub(crate) struct Seat {
    pub(crate) gate: Gate,
    tried: Option<i64>,
    signed_out_at: Option<i64>,
}

fn line(who: &str, why: &str) -> String {
    crate::i18n::text("zh-Hant", "quota_read.line", &[("who", who), ("why", why)])
}

pub(crate) fn shown(source: &dyn QuotaSource, login: &Login, f: &Failure) -> String {
    match f {
        Failure::Auth => source.sign_in_again(login),
        Failure::Other(why) => source.other_reason(login, plain_other(why)),
    }
}

pub(crate) async fn read_sources(sources: &[&dyn QuotaSource], at: &Place<'_>, s: &Settings, seats: &mut HashMap<String, Seat>, log: &(impl Fn(String) + Sync)) {
    let now_ms = at.now_ms;
    for source in sources {
        for login in source.logins(at, s) {
            let seat = seats.entry(login.id.clone()).or_default();
            if seat.signed_out_at.is_some_and(|since| source.in_use_since(at, since)) {
                seat.gate = Gate::default();
                seat.signed_out_at = None;
                set_failure(&login.id, None);
            }
            if source.reads_again_when_login_changes() && seat.gate.fails > 0 && login.mark.is_some() && login.mark != seat.tried {
                seat.gate = Gate::default();
            }
            if !login.ready || !seat.gate.due(now_ms, login.mark) {
                continue;
            }
            seat.tried = login.mark;
            match source.read(at, &login).await {
                Ok(got) => {
                    seat.gate.success(now_ms);
                    set_failure(&login.id, None);
                    if let Some(Reading { email, windows, odd }) = got {
                        if let Some(odd) = odd {
                            log(line(&source.label(&login), &odd));
                        }
                        store(|st| st.read.entry(source.vendor()).or_default().insert(email, (windows, now_ms)));
                    }
                }
                Err(f) => {
                    if f == Failure::Auth {
                        seat.signed_out_at = Some(now_ms);
                    }
                    set_failure(&login.id, Some(shown(*source, &login, &f)));
                    if seat.gate.failure(&f, now_ms, source.mark_after_failure(at, &login)) {
                        log(line(&source.label(&login), &f.text()));
                    }
                }
            }
            if let Some(left) = source.left_behind(at) {
                log(line(&source.label(&login), &left));
            }
        }
    }
}
