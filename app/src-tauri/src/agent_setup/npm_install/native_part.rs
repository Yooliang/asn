use super::{signed::plain_version, Fail, Machine, Tool, ASK_TIMEOUT, LANG};
use crate::agent_setup::net::{is_missing, Fetch};
use crate::hex_lower::sha256_hex;
use crate::i18n::text;
use std::io::Read;
use std::path::{Path, PathBuf};

pub struct NativePart {
    pub package: &'static str,
    pub from: &'static str,
    pub file: &'static str,
    pub list: &'static str,
    pub node: &'static str,
    pub check: &'static str,
}

pub const SQLITE: NativePart = NativePart {
    package: "better-sqlite3",
    from: "https://github.com/WiseLibs/better-sqlite3/releases/download",
    file: "build/Release/better_sqlite3.node",
    list: "verify-native-install.mjs",
    node: "24",
    check: "const D=require(process.argv[1]);const d=new D(':memory:');if(d.prepare('SELECT 1 AS v').get().v!==1)process.exit(1);d.close()",
};

pub const HOSTS: &[&str] = &["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"];
const MAX: u64 = 20 << 20;
const BUILD: &str = "process.stdout.write([process.versions.modules,process.platform,process.arch,process.versions.node].join(' '))";

fn from_tgz(tgz: impl Read, want: &str) -> Result<Vec<u8>, String> {
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(tgz));
    for entry in archive.entries().map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if entry.header().entry_type().is_file() && entry.path().is_ok_and(|p| p == Path::new(want)) {
            let mut out = vec![];
            entry.take(MAX + 1).read_to_end(&mut out).map_err(|e| e.to_string())?;
            return if out.len() as u64 > MAX { Err(format!("{want} is too large")) } else { Ok(out) };
        }
    }
    Err(format!("{want} is not in the file"))
}

fn packed(tgz: &Path, path: &str) -> Result<Vec<u8>, String> {
    from_tgz(std::fs::File::open(tgz).map_err(|e| e.to_string())?, &format!("package/{path}"))
}

fn listed(list: &str, version: &str) -> Vec<String> {
    let of_version = list.split_once(&format!("\"{version}\":")).map_or("", |(_, rest)| rest.split(']').next().unwrap_or_default());
    of_version.split('"').filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())).map(str::to_ascii_lowercase).collect()
}

pub fn checked(t: &Tool, part: &NativePart, tgz: &Path, m: &dyn Machine, fetch: &dyn Fetch) -> Result<Vec<u8>, Fail> {
    let bad = |raw: String| Fail::new(text(LANG, "npm.bad_part", &[("app", t.label)]), raw);
    let inside = |path: &str| packed(tgz, path).map_err(bad);
    let about: serde_json::Value = serde_json::from_slice(&inside("package.json")?).map_err(|e| bad(e.to_string()))?;
    let version = about["optionalDependencies"][part.package].as_str().filter(|v| plain_version(v)).ok_or_else(|| bad(format!("{} has no exact version", part.package)))?;
    let sums = listed(&String::from_utf8_lossy(&inside(part.list)?), version);
    let (code, build) = m.node(&["-e", BUILD], ASK_TIMEOUT).map_err(bad)?;
    let [abi, os, arch, have] = build.trim().split(' ').collect::<Vec<_>>()[..] else { return Err(bad(format!("node exit code {code}: {build}"))) };
    let url = format!("{}/v{version}/{}-v{version}-node-v{abi}-{os}-{arch}.tar.gz", part.from, part.package);
    let other_node = |raw: String| Fail::new(text(LANG, "npm.part_other_node", &[("app", t.label), ("have", have), ("want", part.node)]), raw);
    let mut got = vec![];
    fetch.download(&url, &mut got, MAX).map_err(|e| {
        let raw = format!("{url}: {e}");
        if is_missing(&e) { other_node(raw) } else { Fail::new(text(LANG, "npm.part_not_reached", &[("app", t.label)]), raw) }
    })?;
    let file = from_tgz(&got[..], part.file).map_err(bad)?;
    let sum = sha256_hex(&file);
    if sums.contains(&sum) {
        return Ok(file);
    }
    let raw = format!("{url} sha256 is {sum}, not among the {} listed for {version}", sums.len());
    Err(if have.split('.').next() == Some(part.node) { bad(raw) } else { other_node(raw) })
}

pub fn place(t: &Tool, part: &NativePart, modules: &Path, file: &[u8], m: &dyn Machine) -> Result<(), Fail> {
    let dir: PathBuf = t.npm.package.split('/').fold(modules.to_path_buf(), |p, s| p.join(s)).join("node_modules").join(part.package);
    let bad = |raw: String| Fail::new(text(LANG, "npm.does_not_run", &[("app", t.label)]), raw);
    let to = part.file.split('/').fold(dir.clone(), |p, s| p.join(s));
    std::fs::create_dir_all(to.parent().unwrap_or(&dir)).and_then(|_| std::fs::write(&to, file)).map_err(|e| bad(format!("{}: {e}", to.display())))?;
    match m.node(&["-e", part.check, &dir.to_string_lossy()], ASK_TIMEOUT) {
        Ok((0, _)) => Ok(()),
        Ok((code, out)) => Err(bad(format!("{} did not open a database, exit code {code}: {out}", part.package))),
        Err(e) => Err(bad(e)),
    }
}

#[cfg(test)]
#[path = "part_tests.rs"]
mod part_tests;
