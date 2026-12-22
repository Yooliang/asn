use std::sync::atomic::{AtomicBool, Ordering};

static ARCHIVE_CHECKED: AtomicBool = AtomicBool::new(cfg!(test));

pub fn note_archive_checked() {
    ARCHIVE_CHECKED.store(true, Ordering::Relaxed);
}

pub fn archive_checked() -> bool {
    ARCHIVE_CHECKED.load(Ordering::Relaxed)
}
