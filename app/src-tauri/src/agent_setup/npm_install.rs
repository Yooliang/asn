use super::net::Fetch;
use super::proc::{run_capture_with, CaptureOpts};
use super::verified_install::{version_in_output, InstallBusy, Record};
use crate::agent_tools::resolve_binary;
use std::path::{Path, PathBuf};
use std::time::Duration;

mod node_range;
mod signed;

pub struct NpmTool {
    pub tool: &'static str,
    pub package: &'static str,
    pub scripts: &'static [&'static str],
}

pub const DSH_PACKAGE: &str = "@deepseek-ai/dsh";
pub const MCODE_PACKAGE: &str = "@minimax-ai/code";

pub const TOOLS: &[NpmTool] = &[
    NpmTool { tool: "pi", package: super::pi_version::PACKAGE, scripts: &[] },
    NpmTool { tool: "dsh", package: DSH_PACKAGE, scripts: &[] },
    NpmTool { tool: "mcode", package: MCODE_PACKAGE, scripts: &[MCODE_PACKAGE, "better-sqlite3"] },
];

const HOST: &str = "registry.npmjs.org";
const REGISTRY: &str = "https://registry.npmjs.org/";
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
    fn node(&self, args: &[&str]) -> Result<(i32, String), String>;
    fn npm(&self, args: &[&str], timeout: Duration) -> Result<(i32, String), String>;
    fn program(&self, exe: &Path) -> Result<(i32, String), String>;
    fn found(&self, binary: &str) -> Option<PathBuf>;
}

pub fn of(tool: &str) -> Option<&'static NpmTool> {
    TOOLS.iter().find(|t| t.tool == tool)
}

pub fn ready() -> bool {
    Here::find().is_some()
}

fn no_node(label: &str) -> Fail {
    Fail::new(format!("這台電腦沒有 Node.js，{label} 要靠它才能執行。請先到 Node.js 官網安裝，再按一次；也可以照 {label} 官網的說明自己裝。"), "找不到 node 或 npm")
}

pub fn install_here(label: &str, binary: &str, npm: &'static NpmTool) -> Result<String, Fail> {
    let _busy = InstallBusy::take().map_err(|e| Fail::new(e.clone(), e))?;
    let tool = Tool { label, binary, npm };
    let (r, rec) = with_record(&tool, |rec| match Here::find() {
        Some(here) => install(&tool, &super::net::RealFetch, &here, rec),
        None => Err(no_node(label)),
    });
    super::verified_install::write_record(&super::claude_install::record_dir(), &rec);
    r
}

pub fn with_record(t: &Tool, run: impl FnOnce(&mut Record) -> Result<String, Fail>) -> (Result<String, Fail>, Record) {
    let mut rec = Record { vendor: t.label.into(), version: None, host: HOST.into(), algo: "npm", sum: None, signer: None, ok: false, detail: String::new() };
    let r = run(&mut rec);
    match &r {
        Ok(m) => {
            rec.ok = true;
            rec.detail = m.clone();
        }
        Err(e) => rec.detail = format!("{}（{}）", e.shown, e.raw),
    }
    (r, rec)
}

pub fn install(t: &Tool, fetch: &dyn Fetch, m: &dyn Machine, rec: &mut Record) -> Result<String, Fail> {
    let release = signed::latest(fetch, t.npm.package)?;
    rec.version = Some(release.version.clone());
    rec.sum = Some(release.integrity.clone());
    rec.signer = Some("npm 官方簽章".into());
    check_node(t, &release, m)?;
    let bin = global_bin(m)?;
    run_npm(t, m, &install_args(t.npm.package, &release.version))?;
    if !t.npm.scripts.is_empty() {
        run_npm(t, m, &script_args(t.npm.scripts))?;
    }
    let exe = bin.join(program_file(t.binary));
    let version = &release.version;
    if !answers(m, &exe, version)? {
        return Err(Fail::new(format!("{} 裝好了，但是執行不起來，所以不算安裝成功。請照官網的說明檢查，或晚點再按一次。", t.label), format!("{} --version 沒有回 {version}", exe.display())));
    }
    let origin = if release.provenance { "這個套件附有來源證明" } else { "這個套件沒有附來源證明" };
    let other = match m.found(t.binary) {
        Some(p) if p != exe && !answers(m, &p, version).unwrap_or(false) => format!("這台電腦還有另一份 {}，ASN 會先用到那一份；要用剛裝好的，請先移除舊的。", t.label),
        _ => String::new(),
    };
    Ok(format!("已安裝 {} {version}。官方簽章核對過，{origin}。{other}", t.label))
}

fn check_node(t: &Tool, release: &signed::Release, m: &dyn Machine) -> Result<(), Fail> {
    let (code, out) = m.node(&["--version"]).map_err(|e| Fail::new(no_node(t.label).shown, e))?;
    let have = out.trim().trim_start_matches('v').to_string();
    if code != 0 || have.is_empty() {
        return Err(Fail::new(no_node(t.label).shown, format!("node --version 結束碼 {code}：{out}")));
    }
    match node_range::allows(&release.node, &have) {
        Some(false) => Err(Fail::new(
            format!("這台電腦的 Node.js 是 {have}，{} 要 {}。請先到 Node.js 官網換成符合的版本，再按一次。", t.label, node_range::plain(&release.node)),
            format!("engines.node={}", release.node),
        )),
        Some(true) => Ok(()),
        None => {
            elog!("[ASN] 看不懂 {} 要求的 Node.js 版本（{}），照樣安裝，裝完再確認能不能執行", t.label, release.node);
            Ok(())
        }
    }
}

fn answers(m: &dyn Machine, exe: &Path, version: &str) -> Result<bool, Fail> {
    match m.program(exe) {
        Ok((code, out)) => Ok(code == 0 && version_in_output(&out, version)),
        Err(e) => {
            elog!("[ASN] 問不出 {} 的版本：{e}", exe.display());
            Ok(false)
        }
    }
}

fn global_bin(m: &dyn Machine) -> Result<PathBuf, Fail> {
    let bad = |raw: String| Fail::new("問不出 Node.js 把程式裝在哪裡，沒有安裝。請到 Node.js 官網重裝一次，再按一次。", raw);
    let (code, out) = m.npm(&["prefix", "-g"], ASK_TIMEOUT).map_err(bad)?;
    let dir = PathBuf::from(out.lines().last().unwrap_or_default().trim());
    if code != 0 || !dir.is_absolute() {
        return Err(bad(format!("npm prefix -g 結束碼 {code}：{out}")));
    }
    Ok(if cfg!(windows) { dir } else { dir.join("bin") })
}

fn program_file(binary: &str) -> String {
    if cfg!(windows) { format!("{binary}.cmd") } else { binary.to_string() }
}

fn common_args() -> Vec<String> {
    ["--json", "--loglevel=error", "--no-audit", "--no-fund", "--include=optional"].map(String::from).to_vec()
}

fn install_args(package: &str, version: &str) -> Vec<String> {
    let mut v: Vec<String> = ["install", "-g", "--ignore-scripts"].map(String::from).to_vec();
    v.push(format!("{package}@{version}"));
    v.push(format!("--registry={REGISTRY}"));
    if let Some((scope, _)) = package.split_once('/').filter(|(s, _)| s.starts_with('@')) {
        v.push(format!("--{scope}:registry={REGISTRY}"));
    }
    v.extend(common_args());
    v
}

fn script_args(scripts: &[&str]) -> Vec<String> {
    let mut v = vec!["rebuild".to_string(), "-g".into()];
    v.extend(scripts.iter().map(|s| s.to_string()));
    v.push("--ignore-scripts=false".into());
    v.push(format!("--allow-scripts={}", scripts.join(",")));
    v.extend(common_args());
    v
}

fn run_npm(t: &Tool, m: &dyn Machine, args: &[String]) -> Result<(), Fail> {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let (code, out) = m.npm(&args, INSTALL_TIMEOUT).map_err(|e| Fail::new(format!("{} 沒有在時間內安裝完。請確認網路正常，再按一次。", t.label), e))?;
    if code == 0 {
        return Ok(());
    }
    let error = out.find('{').and_then(|at| serde_json::Deserializer::from_str(&out[at..]).into_iter::<serde_json::Value>().next()?.ok()).map(|v| v["error"].clone()).unwrap_or_default();
    let kind = error["code"].as_str().unwrap_or_default();
    Err(Fail::new(format!("{} 沒有安裝成功：{}", t.label, why(kind, t.label)), format!("npm 結束碼 {code} {kind} {}", error["summary"].as_str().unwrap_or(&out))))
}

fn why(kind: &str, label: &str) -> String {
    match kind {
        "EPERM" | "EBUSY" if cfg!(windows) => format!("{label} 的檔案正在使用中。請先關掉開著的 {label}，再按一次。"),
        "EACCES" | "EPERM" | "EROFS" => format!("你的帳號不能寫入 Node.js 的安裝資料夾。請照 {label} 官網的說明自己安裝。"),
        "ENOTFOUND" | "ETIMEDOUT" | "ECONNRESET" | "ECONNREFUSED" | "EAI_AGAIN" | "ERR_SOCKET_TIMEOUT" | "ENETUNREACH" => "連不上官方下載網站。請確認網路正常，再按一次。".into(),
        "EINTEGRITY" => "下載的檔案和官方公布的不一樣，已經停下來。請晚點再按一次。".into(),
        "ENOSPC" => "磁碟空間不夠。請先清出空間，再按一次。".into(),
        "EEXIST" => format!("這台電腦已經有一個用別的方式裝的 {label}。請先移除它，再按一次。"),
        "ETARGET" | "E404" => "官方下載網站現在拿不到這個版本。請晚點再按一次。".into(),
        _ => format!("原因已經寫進記錄。請再按一次，還是不行就照 {label} 官網的說明自己安裝。"),
    }
}

struct Here {
    node: PathBuf,
    npm: PathBuf,
    first: Option<PathBuf>,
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
        let (npm, first) = npm_command(&node, &resolve_binary("npm")?, cfg!(windows))?;
        Some(Here { node, npm, first })
    }

    fn run(exe: &Path, args: &[&str], timeout: Duration) -> Result<(i32, String), String> {
        const OPTS: CaptureOpts =
            CaptureOpts { poll: Duration::from_millis(50), max_out: Some(1 << 20), spawn_fail: "無法執行指令", wait_fail: "等不到指令結束", timed_out: "指令跑太久，已結束它" };
        run_capture_with(exe, args, Some(&crate::identity::home_dir()), timeout, &OPTS)
    }
}

impl Machine for Here {
    fn node(&self, args: &[&str]) -> Result<(i32, String), String> {
        Self::run(&self.node, args, ASK_TIMEOUT)
    }
    fn npm(&self, args: &[&str], timeout: Duration) -> Result<(i32, String), String> {
        let script = self.first.as_ref().map(|p| p.to_string_lossy().into_owned());
        let all: Vec<&str> = script.as_deref().into_iter().chain(args.iter().copied()).collect();
        Self::run(&self.npm, &all, timeout)
    }
    fn program(&self, exe: &Path) -> Result<(i32, String), String> {
        Self::run(exe, &["--version"], ASK_TIMEOUT)
    }
    fn found(&self, binary: &str) -> Option<PathBuf> {
        resolve_binary(binary)
    }
}

#[cfg(test)]
mod tests;
