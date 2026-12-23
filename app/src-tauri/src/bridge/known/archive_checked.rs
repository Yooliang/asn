use std::sync::atomic::{AtomicBool, Ordering};

pub const ARCHIVE_WAIT_MS: u64 = 25_000;

static ARCHIVE_CHECKED: AtomicBool = AtomicBool::new(cfg!(test));

pub fn note_archive_checked() {
    ARCHIVE_CHECKED.store(true, Ordering::Relaxed);
}

pub fn archive_checked() -> bool {
    ARCHIVE_CHECKED.load(Ordering::Relaxed)
}
