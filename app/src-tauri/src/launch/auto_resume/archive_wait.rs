use super::Deps;
use crate::bridge::known::KnownEntry;
use crate::partner::id::PartnerId;
use std::collections::HashSet;

pub(super) use crate::bridge::known::ARCHIVE_WAIT_MS;
const ARCHIVE_POLL_MS: u64 = 1_000;

pub(super) const ARCHIVE_TIMED_OUT: &str = "auto-resume 封存名單在時限內沒查到，照存檔接回";

pub(super) fn archived_now(deps: &dyn Deps, e: &KnownEntry, checked: &dyn Fn() -> bool, archived: &dyn Fn() -> HashSet<PartnerId>, log: &dyn Fn(&str)) -> bool {
    let Some(id) = e.id.as_ref() else { return false };
    let Some(began) = deps.began_at() else { return archived().contains(id) };
    let deadline = began.saturating_add(ARCHIVE_WAIT_MS);
    let mut waited = false;
    while !checked() && deps.now() < deadline {
        deps.sleep(ARCHIVE_POLL_MS);
        waited = true;
    }
    if waited && !checked() {
        log(ARCHIVE_TIMED_OUT);
    }
    archived().contains(id)
}

pub(super) fn archived_in(work_dir: &std::path::Path, now: u64) -> HashSet<PartnerId> {
    crate::bridge::known::Known::load(&work_dir.join(crate::bridge::known::KNOWN_FILE), now).archived_ids()
}

#[cfg(test)]
mod tests;
