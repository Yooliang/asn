use super::kept;
use super::net::{Fetch, RealFetch, RedirectFetch};
use super::proc::{run_capture_with, CaptureOpts};
use super::verified_install::{discard, hash_open_file, open_locked, remove_with_retry, version_in_output, write_record, HashAlgo, InstallBusy, Record};
use crate::agent_tools::{compare_versions, parse_version, resolve_binary, VersionState};
use crate::i18n::text;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::time::Duration;

mod native_part;
mod node_range;
mod signed;
#[path = "../vendors/grok/grok_install.rs"]
mod grok_install;

use native_part::{NativePart, SQLITE};

pub struct NpmTool {
    pub tool: &'static str,
    pub package: &'static str,
    part: Option<&'static NativePart>,
    own: Option<&'static OwnWay>,
}

pub struct OwnWay {
    ours: fn(&Path) -> bool,
    fits: fn() -> bool,
    install: fn(&Tool, &Path, &mut Record) -> Result<String, Fail>,
}

pub const TOOLS: &[NpmTool] = &[
    NpmTool { tool: "pi", package: "@earendil-works/pi-coding-agent", part: None, own: None },
    NpmTool { tool: "mcode", package: "@minimax-ai/code", part: Some(&SQLITE), own: None },
    NpmTool { tool: "grok", package: "@xai-official/grok", part: None, own: Some(&grok_install::WAY) },
];

const LANG: &str = "zh-Hant";
const HOST: &str = "registry.npmjs.org";
const MAX_PACKAGE: u64 = 200 << 20;
const INSTALL_TIMEOUT: Duration = Duration::from_secs(900);
const ASK_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fail {
    pub shown: String,
    pub raw: String,
}

impl Fail {
    fn new(shown: impl Into<String>, raw: impl Into<String>) -> Self {
        Fail { shown: shown.into(), raw: raw.into() }
    }
}

pub struct Tool<'a> {
    pub label: &'a str,
    pub binary: &'a str,
    pub npm: &'a NpmTool,
}

pub trait Machine {
    fn node(&self, args: &[&str], timeout: Duration) -> Result<(i32, String), String>;
    fn npm(&self, args: &[&str], timeout: Duration) -> Result<(i32, String), String>;
    fn program_version(&self, exe: &Path) -> Result<(i32, String), String>;
    fn found(&self, binary: &str) -> Option<PathBuf>;
}

pub fn of(tool: &str) -> Option<&'static NpmTool> {
    TOOLS.iter().find(|t| t.tool == tool)
}

pub fn latest_version(fetch: &dyn Fetch, npm: &NpmTool) -> Result<String, String> {
    signed::latest(fetch, npm.package).map(|r| r.version).map_err(|e| e.raw)
}

pub fn updatable(tool: &str, found: Option<PathBuf>) -> bool {
    of(tool).zip(found).is_some_and(|(npm, exe)| npm.own.map_or_else(|| npm.owns(&exe), |way| (way.ours)(&exe)))
}

impl NpmTool {
    fn owns(&self, exe: &Path) -> bool {
        let inside = |dir: &Path| self.package.split('/').fold(dir.join("node_modules"), |p, s| p.join(s));
        if cfg!(windows) {
            return exe.parent().is_some_and(|dir| inside(dir).is_dir());
        }
        std::fs::canonicalize(exe).is_ok_and(|real| real.ancestors().any(|dir| dir.ends_with(inside(Path::new("")))))
    }
}

pub fn ready(tool: &str) -> bool {
    of(tool).is_some_and(|npm| npm.own.map_or_else(|| Here::find().is_some(), |way| (way.fits)()))
}

pub fn install_here(label: &str, binary: &str, npm: &'static NpmTool) -> Result<String, Fail> {
    let _busy = InstallBusy::take().map_err(|e| Fail::new(e.clone(), e))?;
    let tool = Tool { label, binary, npm };
    let home = kept::here();
    let (r, rec) = with_record(&tool, |rec| match (npm.own, Here::find()) {
        (Some(way), _) => (way.install)(&tool, &home, rec),
        (None, Some(here)) => install(&tool, &Net, &here, &home, rec),
        (None, None) => Err(Fail::new(text(LANG, "npm.no_node", &[("app", label)]), "node or npm not found")),
    });
    write_record(&home, &rec);
    r
}

pub fn with_record(t: &Tool, run: impl FnOnce(&mut Record) -> Result<String, Fail>) -> (Result<String, Fail>, Record) {
    let mut rec = Record { vendor: t.label.into(), version: None, host: HOST.into(), algo: HashAlgo::Sha512.name(), sum: None, signer: None, ok: false, detail: String::new() };
    let r = run(&mut rec);
    rec.ok = r.is_ok();
    rec.detail = r.as_ref().map_or_else(|e| format!("{}（{}）", e.shown, e.raw), Clone::clone);
    (r, rec)
}

pub fn install(t: &Tool, fetch: &dyn Fetch, m: &dyn Machine, home: &Path, rec: &mut Record) -> Result<String, Fail> {
    let release = signed::latest(fetch, t.npm.package)?;
    let version = release.version.as_str();
    rec.version = Some(version.into());
    rec.signer = Some("npm registry".into());
    check_node(t, &release.node, m)?;
    let exe = global_bin(m)?.join(program_file(t.binary));
    not_older(&exe, version, &|exe| m.program_version(exe))?;
    let (file, guard) = checked_file(t, fetch, &release, &home.join("downloads"), rec)?;
    let done = finish(t, fetch, m, &exe, version, file, guard)?;
    let dir = t.npm.package.split('/').fold(modules_of(&exe), |p, s| p.join(s));
    remember(t, home, &exe, Some(&dir));
    Ok(done)
}

fn remember(t: &Tool, home: &Path, exe: &Path, dir: Option<&Path>) {
    if let Err(e) = kept::keep(home, t.npm.tool, exe, dir) {
        elog!("[ASN] could not note which {} was installed, so a phone cannot sign it in: {e}", t.label);
    }
}

fn modules_of(exe: &Path) -> PathBuf {
    let bin = exe.parent().unwrap_or(exe);
    if cfg!(windows) { bin.join("node_modules") } else { bin.with_file_name("lib").join("node_modules") }
}

fn finish(t: &Tool, fetch: &dyn Fetch, m: &dyn Machine, exe: &Path, version: &str, file: PathBuf, guard: File) -> Result<String, Fail> {
    let part = match t.npm.part.map(|part| native_part::checked(t, part, &file, m, fetch).map(|bytes| (part, bytes))).transpose() {
        Ok(part) => part,
        Err(e) => {
            discard(&file, guard);
            return Err(e);
        }
    };
    let done = run_npm(t, m, &install_args(t.npm.package, &file));
    discard(&file, guard);
    done?;
    if let Some((part, bytes)) = part {
        native_part::place(t, part, &modules_of(exe), &bytes, m).map_err(|e| take_back(t, m, exe, e))?;
    }
    if !answers(m, exe, version) {
        return Err(Fail::new(text(LANG, "npm.does_not_run", &[("app", t.label)]), format!("{} --version did not answer {version}", exe.display())));
    }
    let more = match m.found(t.binary) {
        None => text(LANG, "npm.not_seen_yet", &[]),
        Some(p) if p != exe && !answers(m, &p, version) => text(LANG, "npm.another_copy", &[("app", t.label)]),
        Some(_) => String::new(),
    };
    Ok(text(LANG, "npm.installed", &[("app", t.label), ("version", version), ("more", &more)]))
}

fn take_back(t: &Tool, m: &dyn Machine, exe: &Path, e: Fail) -> Fail {
    let args = ["uninstall", "-g", t.npm.package, "--ignore-scripts", "--json", "--loglevel=error", "--no-audit", "--no-fund"];
    let left = match m.npm(&args, INSTALL_TIMEOUT) {
        Ok((0, _)) if !exe.exists() => return Fail::new(text(LANG, "npm.part_taken_back", &[("app", t.label)]), e.raw),
        Ok((code, out)) => format!("npm uninstall exit code {code}: {out}"),
        Err(why) => why,
    };
    Fail::new(e.shown, format!("{}; {} is still there: {left}", e.raw, exe.display()))
}

fn check_node(t: &Tool, want: &str, m: &dyn Machine) -> Result<(), Fail> {
    let missing = |raw: String| Fail::new(text(LANG, "npm.no_node", &[("app", t.label)]), raw);
    let (code, out) = m.node(&["--version"], ASK_TIMEOUT).map_err(missing)?;
    let have = out.trim().trim_start_matches('v');
    if code != 0 || have.is_empty() {
        return Err(missing(format!("node --version exit code {code}: {out}")));
    }
    match node_range::allows(want, have) {
        Some(true) => Ok(()),
        Some(false) => Err(Fail::new(text(LANG, "npm.old_node", &[("have", have), ("app", t.label), ("want", &node_range::plain(want))]), format!("engines.node={want}"))),
        None => {
            elog!("[ASN] {} asks for Node.js \"{want}\", which ASN cannot read; installing anyway and checking that it runs", t.label);
            Ok(())
        }
    }
}

type AskVersion<'a> = &'a dyn Fn(&Path) -> Result<(i32, String), String>;

fn not_older(exe: &Path, offered: &str, ask: AskVersion) -> Result<(), Fail> {
    match ask(exe).ok().and_then(|(_, out)| parse_version(&out)).filter(|now| compare_versions(offered, now) == VersionState::Behind) {
        Some(now) => Err(Fail::new(text(LANG, "install.already_newer", &[("now", &now), ("offered", offered)]), format!("{} is {now}, npm has {offered}", exe.display()))),
        None => Ok(()),
    }
}

fn answers(m: &dyn Machine, exe: &Path, version: &str) -> bool {
    m.program_version(exe).is_ok_and(|(code, out)| code == 0 && version_in_output(&out, version))
}

fn global_bin(m: &dyn Machine) -> Result<PathBuf, Fail> {
    let bad = |raw: String| Fail::new(text(LANG, "npm.no_place", &[]), raw);
    let (code, out) = m.npm(&["prefix", "-g"], ASK_TIMEOUT).map_err(bad)?;
    let dir = PathBuf::from(out.lines().last().unwrap_or_default().trim());
    if code != 0 || !dir.is_absolute() {
        return Err(bad(format!("npm prefix -g exit code {code}: {out}")));
    }
    Ok(if cfg!(windows) { dir } else { dir.join("bin") })
}

fn program_file(binary: &str) -> String {
    if cfg!(windows) { format!("{binary}.cmd") } else { binary.to_string() }
}

fn checked_file(t: &Tool, fetch: &dyn Fetch, release: &signed::Release, work: &Path, rec: &mut Record) -> Result<(PathBuf, File), Fail> {
    let no_disk = |e: std::io::Error| Fail::new(text(LANG, "npm.no_download_place", &[]), e.to_string());
    std::fs::create_dir_all(work).map_err(no_disk)?;
    let path = work.join(format!("npm-{}-{}.tgz", t.npm.tool, release.version));
    let mut out = File::create(&path).map_err(no_disk)?;
    let got = fetch.download(&release.url, &mut out, MAX_PACKAGE);
    drop(out);
    let bad = |e: String| Fail::new(text(LANG, "npm.bad_file", &[]), e);
    let locked = got.map_err(|e| Fail::new(text(LANG, "npm.not_reached", &[]), e)).and_then(|_| open_locked(&path).map_err(bad));
    let guard = match locked {
        Ok(guard) => guard,
        Err(e) => {
            remove_with_retry(&path);
            return Err(e);
        }
    };
    let sum = hash_open_file(&guard, HashAlgo::Sha512).unwrap_or_default();
    rec.sum = Some(sum.clone());
    if sum != release.sum {
        discard(&path, guard);
        return Err(bad(format!("sha512 is {sum}, npm signed {}", release.sum)));
    }
    Ok((path, guard))
}

fn install_args(package: &str, file: &Path) -> Vec<String> {
    let from = format!("registry=https://{HOST}/");
    let mut v = ["install", "-g", "--ignore-scripts"].map(String::from).to_vec();
    v.extend([file.to_string_lossy().into_owned(), format!("--{from}")]);
    v.extend(package.split_once('/').map(|(scope, _)| format!("--{scope}:{from}")));
    v.extend(["--json", "--loglevel=error", "--no-audit", "--no-fund", "--include=optional"].map(String::from));
    v
}

fn run_npm(t: &Tool, m: &dyn Machine, args: &[String]) -> Result<(), Fail> {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let (code, out) = m.npm(&args, INSTALL_TIMEOUT).map_err(|e| Fail::new(text(LANG, "npm.too_slow", &[("app", t.label)]), e))?;
    if code == 0 {
        return Ok(());
    }
    let said = out.find('{').and_then(|at| serde_json::Deserializer::from_str(&out[at..]).into_iter::<serde_json::Value>().next()?.ok()).unwrap_or_default();
    let kind = said["error"]["code"].as_str().unwrap_or_default();
    Err(Fail::new(why(kind, t.label), format!("npm exit code {code} {kind} {}", said["error"]["summary"].as_str().unwrap_or(&out))))
}

fn why(kind: &str, label: &str) -> String {
    match kind {
        "EPERM" | "EBUSY" if cfg!(windows) => text(LANG, "npm.in_use", &[("app", label)]),
        "EACCES" | "EPERM" | "EROFS" => text(LANG, "npm.no_write", &[("app", label)]),
        "ENOTFOUND" | "ETIMEDOUT" | "ECONNRESET" | "ECONNREFUSED" | "EAI_AGAIN" | "ERR_SOCKET_TIMEOUT" | "ENETUNREACH" => text(LANG, "npm.offline", &[]),
        "EINTEGRITY" => text(LANG, "npm.bad_file", &[]),
        "ENOSPC" => text(LANG, "npm.disk_full", &[]),
        "EEXIST" => text(LANG, "npm.other_install", &[("app", label)]),
        _ => text(LANG, "npm.see_log", &[("app", label)]),
    }
}

struct Net;

impl Fetch for Net {
    fn get_text(&self, url: &str, max: u64) -> Result<String, String> {
        RealFetch.get_text(url, max)
    }
    fn download(&self, url: &str, out: &mut dyn std::io::Write, max: u64) -> Result<u64, String> {
        if url.starts_with(SQLITE.from) { RedirectFetch(native_part::HOSTS).download(url, out, max) } else { RealFetch.download(url, out, max) }
    }
}

struct Here {
    node: PathBuf,
    npm: PathBuf,
    script: Option<PathBuf>,
}

fn npm_command(node: &Path, npm: &Path, windows: bool) -> Option<(PathBuf, Option<PathBuf>)> {
    if !windows {
        return Some((npm.to_path_buf(), None));
    }
    let script = ["node_modules", "npm", "bin", "npm-cli.js"].iter().fold(npm.parent()?.to_path_buf(), |p, s| p.join(s));
    script.is_file().then(|| (node.to_path_buf(), Some(script)))
}

impl Here {
    fn find() -> Option<Self> {
        let node = resolve_binary("node")?;
        let (npm, script) = npm_command(&node, &resolve_binary("npm")?, cfg!(windows))?;
        Some(Here { node, npm, script })
    }
}

fn run(exe: &Path, args: &[&str], timeout: Duration) -> Result<(i32, String), String> {
    const OPTS: CaptureOpts =
        CaptureOpts { poll: Duration::from_millis(50), max_out: Some(1 << 20), spawn_fail: "cannot run the command", wait_fail: "cannot wait for the command", timed_out: "the command took too long and was ended" };
    run_capture_with(exe, args, Some(&crate::identity::home_dir()), timeout, &OPTS)
}

impl Machine for Here {
    fn node(&self, args: &[&str], timeout: Duration) -> Result<(i32, String), String> {
        run(&self.node, args, timeout)
    }
    fn npm(&self, args: &[&str], timeout: Duration) -> Result<(i32, String), String> {
        let script = self.script.as_ref().map(|p| p.to_string_lossy().into_owned());
        let all: Vec<&str> = script.as_deref().into_iter().chain(args.iter().copied()).collect();
        run(&self.npm, &all, timeout)
    }
    fn program_version(&self, exe: &Path) -> Result<(i32, String), String> {
        run(exe, &["--version"], ASK_TIMEOUT)
    }
    fn found(&self, binary: &str) -> Option<PathBuf> {
        resolve_binary(binary)
    }
}

#[cfg(test)]
mod tests;
