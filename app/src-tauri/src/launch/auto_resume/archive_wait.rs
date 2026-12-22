use super::Deps;
use crate::bridge::known::{Known, KnownEntry, KNOWN_FILE};
use crate::partner::id::PartnerId;
use std::collections::HashSet;
use std::path::Path;

pub(super) const ARCHIVE_WAIT_MS: u64 = 45_000;
const ARCHIVE_POLL_MS: u64 = 1_000;

pub(super) fn archived_now(deps: &dyn Deps, e: &KnownEntry, checked: &dyn Fn() -> bool, archived: &dyn Fn() -> HashSet<PartnerId>) -> bool {
    let Some(id) = e.id.as_ref() else { return false };
    let deadline = deps.began_at().unwrap_or_else(|| deps.now()).saturating_add(ARCHIVE_WAIT_MS);
    while !checked() && deps.now() < deadline {
        deps.sleep(ARCHIVE_POLL_MS);
    }
    archived().contains(id)
}

#[cfg_attr(not(term_host), allow(dead_code))]
pub(super) fn archived_in(work_dir: &Path, now: u64) -> HashSet<PartnerId> {
    Known::load(&work_dir.join(KNOWN_FILE), now).archived_ids()
}

#[cfg(test)]
mod tests;
