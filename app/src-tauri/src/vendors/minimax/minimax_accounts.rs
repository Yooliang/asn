use crate::claude_accounts::{email_dir_name, ensure_private, normalize_email, AutoOutcome, SwitchOutcome};
use crate::i18n::{fixed, text};
use crate::settings::atomic;
use login::{Found, Login};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

#[path = "minimax_login.rs"]
pub(crate) mod login;

static LOCK: Mutex<()> = Mutex::new(());
const KEPT: &str = "login.json";

fn not_written(e: std::io::Error) -> String {
    text("zh-Hant", "codex_account.not_written", &[("why", &e.kind().to_string())])
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct MiniMaxAccount {
    pub email: String,
    pub current: bool,
}

#[derive(Serialize, Debug, PartialEq, Clone, Default)]
pub struct MiniMaxAccounts {
    pub on: bool,
    pub needs_email: bool,
    pub saved: Vec<MiniMaxAccount>,
}

#[derive(Clone)]
pub struct Shelf {
    pub mcode: PathBuf,
    pub home: PathBuf,
    pub wait: Duration,
}

#[cfg(test)]
thread_local!(pub(crate) static TEST_SHELF: std::cell::RefCell<Option<Shelf>> = const { std::cell::RefCell::new(None) });

impl Shelf {
    fn here() -> Shelf {
        #[cfg(test)]
        if let Some(at) = TEST_SHELF.with_borrow(Clone::clone) {
            return at;
        }
        let home = crate::identity::home_dir();
        Shelf { mcode: login::mcode_dir(&home, |name| std::env::var_os(name)), home, wait: Duration::from_secs(5) }
    }

    fn root(&self) -> PathBuf {
        crate::home::system_item(&self.home, "minimax-accounts")
    }

    fn file_of(&self, email: &str) -> PathBuf {
        self.root().join(email_dir_name(email)).join(KEPT)
    }

    fn saved(&self) -> Vec<(String, Login)> {
        let Ok(dirs) = std::fs::read_dir(self.root()) else { return vec![] };
        let mut out: Vec<_> = dirs.flatten().map(|d| d.path().join(KEPT)).filter_map(|f| read(&f).filter(|(email, _)| self.file_of(email) == f)).collect();
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }

    fn name_of(&self, who: &str) -> Option<String> {
        self.saved().into_iter().find(|(_, l)| l.who == who).map(|(email, _)| email)
    }

    fn save(&self, email: &str, login: &Login) -> Result<(), String> {
        write(&self.file_of(email), email, login)
    }
}

#[derive(Serialize, serde::Deserialize)]
struct Kept {
    email: String,
    login: Login,
}

fn read(path: &Path) -> Option<(String, Login)> {
    let kept: Kept = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    kept.login.sound().then_some((normalize_email(&kept.email)?, kept.login))
}

fn write(path: &Path, email: &str, login: &Login) -> Result<(), String> {
    for dir in [path.parent().and_then(Path::parent), path.parent()].into_iter().flatten() {
        ensure_private(dir);
    }
    let kept = serde_json::to_vec(&Kept { email: email.into(), login: login.clone() }).map_err(|e| not_written(e.into()))?;
    atomic::write(path, &kept, atomic::SECRET_SETTINGS).map_err(not_written)
}

fn signed_in(at: &Shelf) -> Result<Login, String> {
    match login::current(&at.mcode) {
        Found::In(login) => Ok(login),
        Found::Renewing => Err(fixed("zh-Hant", "minimax_account.busy").to_string()),
        Found::Nobody => Err(fixed("zh-Hant", "minimax_account.not_signed_in").to_string()),
    }
}

pub fn list(at: &Shelf) -> MiniMaxAccounts {
    let (now, saved) = (signed_in(at).ok(), at.saved());
    let is_now = |l: &Login| now.as_ref().is_some_and(|n| n.who == l.who);
    let needs_email = now.is_some() && !saved.iter().any(|(_, l)| is_now(l));
    MiniMaxAccounts { on: true, needs_email, saved: saved.iter().map(|(email, l)| MiniMaxAccount { email: email.clone(), current: is_now(l) }).collect() }
}

pub fn keep(at: &Shelf) -> Result<AutoOutcome, String> {
    let Found::In(now) = login::current(&at.mcode) else { return Ok(AutoOutcome::Nothing) };
    match at.saved().into_iter().find(|(_, l)| l.who == now.who) {
        Some((email, old)) if old != now => at.save(&email, &now).map(|()| AutoOutcome::Updated(email)),
        _ => Ok(AutoOutcome::Nothing),
    }
}

pub fn name_current(at: &Shelf, email: &str) -> Result<String, String> {
    let email = normalize_email(email).ok_or_else(|| fixed("zh-Hant", "codex_account.bad_email").to_string())?;
    let now = signed_in(at)?;
    if let Some(known) = at.name_of(&now.who).filter(|known| *known != email) {
        return Err(text("zh-Hant", "minimax_account.named", &[("email", &known)]));
    }
    if read(&at.file_of(&email)).is_some_and(|(_, l)| l.who != now.who) {
        return Err(fixed("zh-Hant", "minimax_account.taken").to_string());
    }
    at.save(&email, &now)?;
    Ok(email)
}

pub fn switch_to(at: &Shelf, email: &str) -> Result<SwitchOutcome, String> {
    let email = normalize_email(email).ok_or_else(|| fixed("zh-Hant", "codex_account.bad_email").to_string())?;
    let (_, want) = read(&at.file_of(&email)).filter(|(e, _)| *e == email).ok_or_else(|| fixed("zh-Hant", "minimax_account.not_saved").to_string())?;
    let here = login::region_of(&at.mcode).filter(|r| *r != want.region);
    let busy = || fixed("zh-Hant", "minimax_account.busy").to_string();
    let _old = here.map(|r| login::hold(&at.mcode, &r, at.wait).ok_or_else(busy)).transpose()?;
    let _new = login::hold(&at.mcode, &want.region, at.wait).ok_or_else(busy)?;
    let now = match login::current(&at.mcode) {
        Found::In(now) => Some(now),
        Found::Renewing => return Err(busy()),
        Found::Nobody => None,
    };
    if let Some(now) = &now {
        let known = at.name_of(&now.who).ok_or_else(|| fixed("zh-Hant", "minimax_account.name_first").to_string())?;
        at.save(&known, now)?;
        if now.who == want.who {
            return Ok(SwitchOutcome { email, notice: fixed("zh-Hant", "codex_account.already").to_string() });
        }
        write(&crate::home::system_item(&at.home, "minimax-backup").join(KEPT), &known, now)?;
    }
    login::put(&at.mcode, &want, now.as_ref()).map_err(not_written)?;
    match login::current(&at.mcode) {
        Found::In(after) if after.who == want.who => Ok(SwitchOutcome { email, notice: fixed("zh-Hant", "minimax_account.done").to_string() }),
        _ => Err(fixed("zh-Hant", "minimax_account.not_taken").to_string()),
    }
}

pub(crate) fn on() -> bool {
    #[cfg(test)]
    if TEST_SHELF.with_borrow(Option::is_some) {
        return true;
    }
    crate::flags::on_exact_1("ASN_MINIMAX_ACCOUNTS")
}

fn when_on<T>(work: impl FnOnce(&Shelf) -> T) -> Option<T> {
    on().then(|| {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        work(&Shelf::here())
    })
}

fn told<T>(what: &str, done: Result<T, String>) -> Result<T, String> {
    match &done {
        Ok(_) => elog!("[MiniMax account] {what}: done"),
        Err(why) => elog!("[MiniMax account] {what}: {why}"),
    }
    done
}

pub fn local_switch(email: &str) -> Result<SwitchOutcome, String> {
    told("switch", when_on(|at| switch_to(at, email)).unwrap_or_else(|| Err(fixed("zh-Hant", "minimax_account.off").to_string())))
}

async fn in_background<T: Send + 'static>(work: impl FnOnce(&Shelf) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let failed = |e: tokio::task::JoinError| Err(text("zh-Hant", "codex_account.job_failed", &[("why", &e.to_string())]));
    tokio::task::spawn_blocking(move || when_on(work).unwrap_or_else(|| Err(fixed("zh-Hant", "minimax_account.off").to_string()))).await.unwrap_or_else(failed)
}

pub async fn keep_loop(first: Duration, every: Duration) {
    tokio::time::sleep(first).await;
    let mut failed = String::new();
    while on() {
        match in_background(keep).await {
            Ok(AutoOutcome::Nothing) => failed.clear(),
            Ok(_) => elog!("[MiniMax account] kept the renewed sign-in"),
            Err(why) if why != failed => {
                elog!("[MiniMax account] could not keep the sign-in: {why}");
                failed = why;
            }
            Err(_) => {}
        }
        tokio::time::sleep(every).await;
    }
}

#[cfg_attr(feature = "gui", tauri::command)]
pub fn minimax_accounts_list() -> MiniMaxAccounts {
    when_on(list).unwrap_or_default()
}

#[cfg_attr(feature = "gui", tauri::command)]
pub async fn minimax_account_name(email: String) -> Result<String, String> {
    told("name", in_background(move |at| name_current(at, &email)).await)
}

#[cfg_attr(feature = "gui", tauri::command)]
pub async fn minimax_account_switch(email: String) -> Result<SwitchOutcome, String> {
    told("switch", in_background(move |at| switch_to(at, &email)).await)
}

#[cfg(test)]
#[path = "minimax_accounts_tests.rs"]
pub(crate) mod tests;
