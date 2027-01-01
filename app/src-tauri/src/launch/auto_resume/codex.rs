use super::KnownEntry;
#[cfg(term_host)]
use super::RealDeps;
#[cfg(term_host)]
use crate::launch::codex_open::desk::RealDesk;
use crate::launch::codex_open::desk::{codex_home_here, manage_on};
#[cfg(any(term_host, test))]
use crate::launch::codex_open::desk::{codex_profile, Desk, no_profile_text};
#[cfg(any(term_host, test))]
use crate::launch::config::{check_launch, LaunchConfig, LaunchReq};
#[cfg(any(term_host, test))]
use crate::launch::opening::{self, Opener};
#[cfg(term_host)]
use crate::partner::id::SessionId;
use std::path::Path;

#[cfg(any(term_host, test))]
const LET_GO_TRIES: u32 = 6;
#[cfg(any(term_host, test))]
const LET_GO_POLL_MS: u64 = 500;

pub(in crate::launch) fn back(e: &KnownEntry) -> bool {
    e.engine == crate::bridge::engines::codex::ENGINE_ID && manage_on()
}

pub(super) fn after_swap(data_dir: &Path, entries: Vec<KnownEntry>, now: u64) -> Vec<KnownEntry> {
    if !manage_on() {
        return entries;
    }
    crate::bridge::handover_next::apply_codex(data_dir, &codex_home_here(), entries, now)
}

pub(super) fn without_login_first(mut entries: Vec<KnownEntry>) -> Vec<KnownEntry> {
    let first = entries.len().min(super::MAX_ENTRIES);
    entries[..first].sort_by_key(|e| e.engine == "claude");
    entries
}

#[cfg(term_host)]
pub(super) fn is_open(e: &KnownEntry) -> bool {
    RealDesk.is_open(&e.facts.session)
}

#[cfg(term_host)]
pub(super) fn live(e: &KnownEntry) -> bool {
    let session = e.facts.session.as_str();
    let window = || crate::bridge::engines::codex_ops::window_of_session(&crate::launch::switch::RealOs, session).is_some();
    in_a_window(&RealDesk, session, &window, &|ms| std::thread::sleep(std::time::Duration::from_millis(ms)))
}

#[cfg(any(term_host, test))]
pub(super) fn in_a_window(desk: &dyn Desk, session: &str, window: &dyn Fn() -> bool, sleep: &dyn Fn(u64)) -> bool {
    if !desk.is_open(session) || window() {
        return desk.is_open(session);
    }
    desk.release(session);
    !(0..LET_GO_TRIES).any(|_| {
        sleep(LET_GO_POLL_MS);
        !desk.is_open(session)
    })
}

#[cfg(any(term_host, test))]
pub(super) fn open(config: &LaunchConfig, e: &KnownEntry, desk: &dyn Desk) -> Result<u32, String> {
    let session = e.facts.session.as_str();
    let look = desk.look(session)?.ok_or(crate::i18n::fixed("zh-Hant", "codex.no_record"))?;
    let profile = codex_profile(config).ok_or(no_profile_text())?;
    if !Path::new(&look.cwd).is_dir() {
        return Err(crate::i18n::text("zh-Hant", "codex.folder_unusable", &[("cwd", &look.cwd)]));
    }
    let mut req = LaunchReq { profile: &profile, name: &e.name, cwd: look.cwd.clone() };
    check_launch(config, &mut req, &[], 0)?;
    if desk.label_taken(&e.name, session) {
        return Err(crate::i18n::text("zh-Hant", "codex.same_name_open", &[]));
    }
    let opener = Opener::of(e.id.as_ref());
    if !opening::claim(session, opener.clone()) {
        return Err(opening::BUSY.to_string());
    }
    let cwd = crate::launch::local::strip_verbatim_prefix(&req.cwd);
    let opened = desk.resume(config, &e.name, &cwd, session);
    if opened.is_err() {
        opening::release(session, opener);
    }
    opened
}

#[cfg(term_host)]
impl RealDeps {
    pub(super) fn note_native(&self, e: &KnownEntry) {
        if crate::launch::win_term::take_native_why().is_some() {
            if let (Ok(sid), Ok(mut n)) = (e.facts.session.parse::<SessionId>(), self.native.lock()) {
                n.insert(sid);
            }
        }
    }
}
