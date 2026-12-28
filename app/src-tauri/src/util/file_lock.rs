use crate::inbox_mode::open_append;
use std::fs::File;
use std::io::{ErrorKind, Result};
use std::path::Path;

#[derive(Clone, Copy)]
enum Want {
    Alone,
    Together,
    AloneNow,
}

#[cfg(unix)]
fn ask(file: &File, want: Want) -> Result<()> {
    use std::os::fd::AsRawFd;
    let how = match want {
        Want::Alone => libc::LOCK_EX,
        Want::Together => libc::LOCK_SH,
        Want::AloneNow => libc::LOCK_EX | libc::LOCK_NB,
    };
    match unsafe { libc::flock(file.as_raw_fd(), how) } {
        0 => Ok(()),
        _ => Err(std::io::Error::last_os_error()),
    }
}

#[cfg(not(unix))]
fn ask(file: &File, want: Want) -> Result<()> {
    match want {
        Want::Alone => file.lock(),
        Want::Together => file.lock_shared(),
        Want::AloneNow => file.try_lock().map_err(std::io::Error::from),
    }
}

#[cfg(unix)]
fn let_go(file: &File) {
    use std::os::fd::AsRawFd;
    unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_UN) };
}

#[cfg(not(unix))]
fn let_go(file: &File) {
    if let Err(e) = file.unlock() {
        eprintln!("[ASN] file lock not released: {e}");
    }
}

pub(crate) struct Held(File);

impl Drop for Held {
    fn drop(&mut self) {
        let_go(&self.0);
    }
}

#[cfg(test)]
impl Held {
    pub(crate) fn inherited(&self) -> File {
        self.0.try_clone().expect("same open file")
    }
}

fn open_locked(path: &Path, want: Want) -> Result<Held> {
    let file = open_append(path)?;
    loop {
        match ask(&file, want) {
            Ok(()) => return Ok(Held(file)),
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
}

pub(crate) fn exclusive(path: &Path) -> Result<Held> {
    open_locked(path, Want::Alone)
}

pub(crate) fn shared(path: &Path) -> Result<Held> {
    open_locked(path, Want::Together)
}

pub(crate) fn try_exclusive(path: &Path) -> Result<Option<Held>> {
    match open_locked(path, Want::AloneNow) {
        Ok(file) => Ok(Some(file)),
        Err(e) if e.kind() == ErrorKind::WouldBlock => Ok(None),
        Err(e) => Err(e),
    }
}
