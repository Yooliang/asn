use crate::claude_accounts::{email_dir_name, ensure_private, normalize_email, AutoOutcome, SwitchOutcome};
use crate::codex_accounts::{auth_file, current, CodexLogin};
use crate::settings::atomic;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

static LOCK: Mutex<()> = Mutex::new(());
pub(crate) const SETTLE: Duration = Duration::from_millis(1_500);

fn not_on_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_account.off")
}

fn not_saved_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_account.not_saved")
}

fn api_key_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_account.api_key")
}

fn keyring_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_account.keyring")
}

fn mixed_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_account.mixed")
}

fn taken_back_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_account.taken_back")
}

fn done_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_account.done")
}

#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct CodexAccount {
    pub email: String,
    pub plan: String,
    pub current: bool,
}

#[derive(Clone)]
pub struct Shelf {
    pub codex: PathBuf,
    pub home: PathBuf,
}

#[cfg(test)]
thread_local!(pub(crate) static TEST_SHELF: std::cell::RefCell<Option<Shelf>> = const { std::cell::RefCell::new(None) });

impl Shelf {
    pub fn here() -> Shelf {
        #[cfg(test)]
        if let Some(at) = TEST_SHELF.with_borrow(Clone::clone) {
            return at;
        }
        Shelf { codex: crate::codex_accounts::codex_home(), home: crate::identity::home_dir() }
    }

    fn auth(&self) -> PathBuf {
        auth_file(&self.codex)
    }

    fn root(&self) -> PathBuf {
        crate::home::system_item(&self.home, "codex-accounts")
    }

    fn dir_of(&self, email: &str) -> PathBuf {
        self.root().join(email_dir_name(email))
    }

    fn backup(&self) -> PathBuf {
        auth_file(&crate::home::system_item(&self.home, "codex-backup"))
    }

    fn who(&self) -> Result<Option<CodexLogin>, String> {
        current(&self.codex)
    }
}

fn put(path: &Path, bytes: &[u8]) -> Result<(), String> {
    for dir in [path.parent().and_then(Path::parent), path.parent()].into_iter().flatten() {
        ensure_private(dir);
    }
    atomic::write(path, bytes, atomic::SECRET_SETTINGS).map_err(|e| crate::i18n::text("zh-Hant", "codex_account.not_written", &[("why", &e.kind().to_string())]))
}

fn mail_of(login: &CodexLogin) -> Option<String> {
    normalize_email(&login.email).filter(|_| login.mode == "chatgpt")
}

fn in_keyring(codex: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(codex.join("config.toml")) else { return false };
    let store = toml::from_str::<toml::Value>(&text).ok().and_then(|v| v.get("cli_auth_credentials_store")?.as_str().map(str::to_string));
    match store.as_deref() {
        None | Some("file") => false,
        Some("auto") => !auth_file(codex).exists(),
        Some(_) => true,
    }
}

pub fn list(at: &Shelf) -> Vec<CodexAccount> {
    let now = at.who().ok().flatten().and_then(|c| mail_of(&c));
    let Ok(dirs) = std::fs::read_dir(at.root()) else { return vec![] };
    let mut out: Vec<CodexAccount> = dirs
        .flatten()
        .filter_map(|e| {
            let login = current(&e.path()).ok().flatten()?;
            let email = mail_of(&login).filter(|m| at.dir_of(m) == e.path())?;
            Some(CodexAccount { current: now.as_ref() == Some(&email), email, plan: login.plan })
        })
        .collect();
    out.sort_by(|a, b| a.email.cmp(&b.email));
    out
}

pub fn keep(at: &Shelf) -> Result<AutoOutcome, String> {
    let Some(email) = at.who()?.and_then(|c| mail_of(&c)) else { return Ok(AutoOutcome::Nothing) };
    let bytes = std::fs::read(at.auth()).map_err(|e| crate::i18n::text("zh-Hant", "codex_account.not_read", &[("why", &e.kind().to_string())]))?;
    let saved = auth_file(&at.dir_of(&email));
    let old = std::fs::read(&saved).ok();
    if old.as_ref() == Some(&bytes) {
        return Ok(AutoOutcome::Nothing);
    }
    put(&saved, &bytes)?;
    Ok(if old.is_some() { AutoOutcome::Updated(email) } else { AutoOutcome::Added(email) })
}

pub fn switch_to(at: &Shelf, email: &str, settle: Duration) -> Result<SwitchOutcome, String> {
    let email = normalize_email(email).ok_or(crate::i18n::fixed("zh-Hant", "codex_account.bad_email"))?;
    let dir = at.dir_of(&email);
    let want = std::fs::read(auth_file(&dir)).map_err(|_| not_saved_text())?;
    if current(&dir)?.and_then(|c| mail_of(&c)).as_ref() != Some(&email) {
        return Err(mixed_text().into());
    }
    if in_keyring(&at.codex) {
        return Err(keyring_text().into());
    }
    if let Some(login) = at.who()? {
        let now = mail_of(&login).ok_or(api_key_text())?;
        keep(at)?;
        if now == email {
            return Ok(SwitchOutcome { email, notice: crate::i18n::text("zh-Hant", "codex_account.already", &[]) });
        }
        put(&at.backup(), &std::fs::read(at.auth()).map_err(|e| crate::i18n::text("zh-Hant", "codex_account.not_read", &[("why", &e.kind().to_string())]))?)?;
    }
    atomic::write(&at.auth(), &want, atomic::SECRET_SETTINGS).map_err(|e| crate::i18n::text("zh-Hant", "codex_account.not_written", &[("why", &e.kind().to_string())]))?;
    std::thread::sleep(settle);
    if at.who()?.and_then(|c| mail_of(&c)).as_ref() != Some(&email) {
        return Err(taken_back_text().into());
    }
    Ok(SwitchOutcome { email, notice: done_text().into() })
}

fn on() -> bool {
    crate::launch::codex_open::desk::manage_on()
}

fn alone<T>(work: impl FnOnce(&Shelf) -> T) -> T {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    work(&Shelf::here())
}

pub fn saved_here() -> Vec<CodexAccount> {
    if on() { alone(list) } else { vec![] }
}

pub fn local_switch(email: &str) -> Result<SwitchOutcome, String> {
    if !on() {
        return Err(not_on_text().into());
    }
    let done = alone(|at| switch_to(at, email, SETTLE));
    match &done {
        Ok(o) => elog!("[Codex 帳號] 切到 {}：{}", o.email, o.notice),
        Err(why) => elog!("[Codex 帳號] 沒有切換：{why}"),
    }
    done
}

pub async fn keep_loop(first: Duration, every: Duration, told: impl Fn(&AutoOutcome) + Send + 'static) {
    tokio::time::sleep(first).await;
    let mut seen: Option<Vec<u8>> = None;
    let mut failed = String::new();
    while on() {
        let bytes = std::fs::read(Shelf::here().auth()).ok();
        if bytes.is_some() && bytes == seen {
            match tokio::task::spawn_blocking(|| alone(keep)).await.unwrap_or_else(|e| Err(e.to_string())) {
                Ok(AutoOutcome::Nothing) => failed.clear(),
                Ok(done) => {
                    elog!("[Codex 帳號] 已記住這台登入的帳號：{done:?}");
                    told(&done);
                }
                Err(why) if why != failed => {
                    elog!("[Codex 帳號] 記不下這台登入的帳號：{why}");
                    failed = why;
                }
                Err(_) => {}
            }
        }
        seen = bytes;
        tokio::time::sleep(every).await;
    }
}

#[cfg_attr(feature = "gui", tauri::command)]
pub fn codex_accounts_list() -> Vec<CodexAccount> {
    saved_here()
}

#[cfg_attr(feature = "gui", tauri::command)]
pub async fn codex_account_switch(email: String) -> Result<SwitchOutcome, String> {
    tokio::task::spawn_blocking(move || local_switch(&email)).await.unwrap_or_else(|e| Err(crate::i18n::text("zh-Hant", "codex_account.job_failed", &[("why", &e.to_string())])))
}

#[cfg(test)]
#[path = "codex_library_tests.rs"]
pub(crate) mod tests;
