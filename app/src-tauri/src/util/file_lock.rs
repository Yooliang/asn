use crate::inbox_mode::open_append;
use std::fs::{File, TryLockError};
use std::io::{ErrorKind, Result};
use std::path::Path;

fn until_granted(mut ask: impl FnMut() -> Result<()>) -> Result<()> {
    loop {
        match ask() {
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            answer => return answer,
        }
    }
}

pub(crate) fn exclusive(path: &Path) -> Result<File> {
    let file = open_append(path)?;
    until_granted(|| file.lock())?;
    Ok(file)
}

pub(crate) fn shared(path: &Path) -> Result<File> {
    let file = open_append(path)?;
    until_granted(|| file.lock_shared())?;
    Ok(file)
}

pub(crate) fn try_exclusive(path: &Path) -> Result<Option<File>> {
    let file = open_append(path)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(e)) => Err(e),
    }
}
