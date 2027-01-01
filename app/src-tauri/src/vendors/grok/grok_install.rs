use super::{checked_file, not_older, remember, run, signed, AskVersion, Fail, Net, OwnWay, Tool, ASK_TIMEOUT, LANG};
use crate::agent_setup::net::Fetch;
use crate::agent_setup::verified_install::{discard, remove_with_retry, version_in_output, Record};
use crate::i18n::text;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

pub const WAY: OwnWay = OwnWay { ours, fits: || build().is_some(), install: install_here };

const MAX: u64 = 600 << 20;
const EXE: &str = std::env::consts::EXE_SUFFIX;

pub fn build() -> Option<String> {
    let os = match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        "linux" => "linux",
        _ => return None,
    };
    let chip = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return None,
    };
    Some(format!("{os}-{chip}"))
}

fn versioned(exe: &Path) -> Option<(PathBuf, String)> {
    let head = format!("{}-", exe.file_stem()?.to_str()?);
    let numbered = |file: &str| file.strip_prefix(&head).is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit()));
    if !cfg!(windows) {
        let to = std::fs::read_link(exe).ok()?;
        let file = to.to_str()?.to_string();
        return numbered(&file).then(|| (exe.with_file_name(&file), file));
    }
    let size = exe.metadata().ok()?.len();
    std::fs::read_dir(exe.parent()?).ok()?.flatten().find_map(|e| {
        let file = e.file_name().into_string().ok()?;
        (numbered(&file) && file.ends_with(EXE) && e.metadata().ok()?.len() == size).then(|| (e.path(), file))
    })
}

pub fn ours(exe: &Path) -> bool {
    versioned(exe).is_some()
}

fn unpack(tgz: &Path, want: &str, out: &mut dyn Write) -> Result<(), String> {
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(std::fs::File::open(tgz).map_err(|e| e.to_string())?));
    for entry in archive.entries().map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if entry.header().entry_type().is_file() && entry.path().is_ok_and(|p| p == Path::new(want)) {
            let got = io::copy(&mut brotli_decompressor::Decompressor::new(entry, 1 << 16).take(MAX + 1), out).map_err(|e| e.to_string())?;
            return if got > MAX { Err(format!("{want} is too large")) } else { Ok(()) };
        }
    }
    Err(format!("{want} is not in the file"))
}

#[cfg(unix)]
fn runnable(path: &Path) -> io::Result<()> {
    std::fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(0o755))
}

#[cfg(not(unix))]
fn runnable(_: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(unix)]
fn same_as(to: &Path, new: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(to.file_name().unwrap_or_default(), new)
}

#[cfg(not(unix))]
fn same_as(to: &Path, new: &Path) -> io::Result<()> {
    std::fs::copy(to, new).map(|_| ())
}

fn clear(path: &Path) {
    if path.symlink_metadata().is_ok() {
        remove_with_retry(path);
    }
}

fn drop_once(old: &Path) {
    if let Err(e) = std::fs::remove_file(old).or_else(|e| if e.kind() == io::ErrorKind::NotFound { Ok(()) } else { Err(e) }) {
        elog!("[ASN] {} is still in use, cleared next time: {e}", old.display());
    }
}

fn aside(exe: &Path) -> io::Result<PathBuf> {
    let mut free = None;
    for n in 0..9 {
        let old = exe.with_extension(format!("asn-old{n}"));
        drop_once(&old);
        if free.is_none() && old.symlink_metadata().is_err() {
            free = Some(old);
        }
    }
    free.ok_or_else(|| io::ErrorKind::AlreadyExists.into())
}

fn point(exe: &Path, to: &Path) -> io::Result<()> {
    let (new, old) = (exe.with_extension("asn-new"), aside(exe)?);
    clear(&new);
    same_as(to, &new)?;
    if cfg!(windows) && exe.exists() {
        std::fs::rename(exe, &old)?;
    }
    if let Err(e) = std::fs::rename(&new, exe) {
        clear(&new);
        if old.exists() {
            std::fs::rename(&old, exe)?;
        }
        return Err(e);
    }
    drop_once(&old);
    Ok(())
}

pub fn install_here(t: &Tool, home: &Path, rec: &mut Record) -> Result<String, Fail> {
    let build = build().ok_or_else(|| Fail::new(text(LANG, "npm.no_build", &[("app", t.label)]), std::env::consts::ARCH))?;
    let bin = crate::identity::home_dir().join(format!(".{}", t.binary)).join("bin");
    install(t, &Net, &build, &bin, home, &|exe| run(exe, &["--version"], ASK_TIMEOUT), rec)
}

pub fn install(t: &Tool, fetch: &dyn Fetch, build: &str, bin: &Path, home: &Path, ask: AskVersion, rec: &mut Record) -> Result<String, Fail> {
    let release = signed::latest(fetch, t.npm.package)?;
    let version = release.version.as_str();
    rec.version = Some(version.into());
    rec.signer = Some("npm registry".into());
    let exe = bin.join(format!("{}{EXE}", t.binary));
    if exe.symlink_metadata().is_ok() {
        if !ours(&exe) {
            return Err(Fail::new(text(LANG, "npm.other_install", &[("app", t.label)]), format!("{} was put there by something else", exe.display())));
        }
        not_older(&exe, version, ask)?;
    }
    let one = signed::at(fetch, &format!("{}-{build}", t.npm.package), version)?;
    let (tgz, guard) = checked_file(t, fetch, &one, &home.join("downloads"), rec)?;
    let done = put_and_note(t, version, &tgz, &exe, home, ask);
    discard(&tgz, guard);
    done?;
    Ok(text(LANG, "npm.installed", &[("app", t.label), ("version", version), ("more", "")]))
}

fn put_and_note(t: &Tool, version: &str, tgz: &Path, exe: &Path, home: &Path, ask: AskVersion) -> Result<(), Fail> {
    let file = put(t, version, tgz, exe, ask)?;
    remember(t, home, &file, None);
    Ok(())
}

fn put(t: &Tool, version: &str, tgz: &Path, exe: &Path, ask: AskVersion) -> Result<PathBuf, Fail> {
    let no_disk = |e: io::Error| Fail::new(text(LANG, "npm.no_download_place", &[]), e.to_string());
    let in_use = |e: io::Error| Fail::new(text(LANG, "npm.in_use", &[("app", t.label)]), e.to_string());
    let file = exe.with_file_name(format!("{}-{version}{EXE}", t.binary));
    let new = exe.with_file_name(format!("{}-{version}.asn-new{EXE}", t.binary));
    let steps = || {
        std::fs::create_dir_all(exe.parent().unwrap_or(exe)).map_err(no_disk)?;
        let mut out = std::fs::File::create(&new).map_err(no_disk)?;
        unpack(tgz, &format!("package/bin/{}{EXE}.br", t.binary), &mut out).map_err(|raw| Fail::new(text(LANG, "npm.bad_file", &[]), raw))?;
        out.sync_all().map_err(no_disk)?;
        drop(out);
        runnable(&new).map_err(no_disk)?;
        match ask(&new) {
            Ok((0, said)) if version_in_output(&said, version) => {}
            other => return Err(Fail::new(text(LANG, "npm.does_not_run", &[("app", t.label)]), format!("{} --version answered {other:?}", new.display()))),
        }
        std::fs::rename(&new, &file).map_err(in_use)?;
        point(exe, &file).map_err(in_use)
    };
    steps().inspect_err(|_| clear(&new))?;
    Ok(file)
}

#[cfg(test)]
#[path = "grok_install/tests.rs"]
mod tests;
