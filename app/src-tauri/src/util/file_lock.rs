use crate::inbox_mode::open_append;
use std::fs::File;
use std::io::{ErrorKind, Result};
use std::path::Path;

#[derive(Clone, Copy)]
enum Want {
    #[cfg(test)]
    Alone,
    #[cfg(test)]
    Together,
    #[cfg(test)]
    AloneNow,
}

#[cfg(unix)]
fn ask(file: &File, want: Want) -> Result<()> {
    use std::os::fd::AsRawFd;
    let how = match want {
        #[cfg(test)]
        Want::Alone => libc::LOCK_EX,
        #[cfg(test)]
        Want::Together => libc::LOCK_SH,
        #[cfg(test)]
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
        #[cfg(test)]
        Want::Alone => file.lock(),
        #[cfg(test)]
        Want::Together => file.lock_shared(),
        #[cfg(test)]
        Want::AloneNow => file.try_lock().map_err(std::io::Error::from),
    }
}

fn open_locked(path: &Path, want: Want) -> Result<File> {
    let file = open_append(path)?;
    loop {
        match ask(&file, want) {
            Ok(()) => return Ok(file),
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
}

#[cfg(test)]
pub(crate) fn exclusive(path: &Path) -> Result<File> {
    open_locked(path, Want::Alone)
}

#[cfg(test)]
pub(crate) fn shared(path: &Path) -> Result<File> {
    open_locked(path, Want::Together)
}

#[cfg(test)]
pub(crate) fn try_exclusive(path: &Path) -> Result<Option<File>> {
    match open_locked(path, Want::AloneNow) {
        Ok(file) => Ok(Some(file)),
        Err(e) if e.kind() == ErrorKind::WouldBlock => Ok(None),
        Err(e) => Err(e),
    }
}
