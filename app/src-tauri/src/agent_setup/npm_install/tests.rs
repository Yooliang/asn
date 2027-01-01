use super::*;
use crate::nowin::NoWindow;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::HashMap;
use std::io::Write;

const PI: &str = "@earendil-works/pi-coding-agent";
const MCODE: &str = "@minimax-ai/code";
const GROK: &str = "@xai-official/grok";

pub struct Npm {
    latest: Value,
    file: Vec<u8>,
}

impl Npm {
    pub fn real() -> Self {
        Npm { latest: serde_json::from_str(include_str!("npm-latest.json")).unwrap(), file: b"not the real file".to_vec() }
    }
    fn change(self, at: &str, to: Value) -> Self {
        self.change_in(PI, at, to)
    }
    pub fn change_in(mut self, which: &str, at: &str, to: Value) -> Self {
        *self.latest[which].pointer_mut(at).unwrap() = to;
        self
    }
}

impl Fetch for Npm {
    fn get_text(&self, url: &str, _max: u64) -> Result<String, String> {
        let package = url.strip_prefix("https://registry.npmjs.org/").map(|u| u.strip_suffix("/latest").unwrap_or(u)).ok_or("別的網址")?;
        self.latest.get(package).map(Value::to_string).ok_or_else(|| "官方下載網站回 404".into())
    }
    fn download(&self, url: &str, out: &mut dyn Write, _max: u64) -> Result<u64, String> {
        assert!(url.starts_with("https://registry.npmjs.org/@") && url.ends_with(".tgz"), "{url}");
        out.write_all(&self.file).map_err(|e| e.to_string())?;
        Ok(self.file.len() as u64)
    }
}

struct Pc {
    node: &'static str,
    npm: (i32, String),
    versions: HashMap<PathBuf, String>,
    found: Option<PathBuf>,
    ran: RefCell<Vec<String>>,
}

fn root() -> PathBuf {
    PathBuf::from(if cfg!(windows) { r"C:\npm" } else { "/npm" })
}

fn installed(binary: &str) -> PathBuf {
    let dir = if cfg!(windows) { root() } else { root().join("bin") };
    dir.join(program_file(binary))
}

impl Pc {
    fn with(binary: &str, version: &str) -> Self {
        Pc { node: "v24.24.0", npm: (0, r#"{"added":1}"#.into()), versions: HashMap::from([(installed(binary), version.to_string())]), found: Some(installed(binary)), ran: RefCell::default() }
    }
}

impl Machine for Pc {
    fn node(&self, _args: &[&str], _timeout: Duration) -> Result<(i32, String), String> {
        Ok((0, format!("{}\n", self.node)))
    }
    fn npm(&self, args: &[&str], _t: Duration) -> Result<(i32, String), String> {
        if args == ["prefix", "-g"] {
            return Ok((0, format!("{}\n", root().display())));
        }
        assert!(Path::new(args[3]).is_file(), "叫 npm 裝的時候，核對過的檔案要還在：{args:?}");
        self.ran.borrow_mut().push(args.join(" "));
        Ok(self.npm.clone())
    }
    fn program_version(&self, exe: &Path) -> Result<(i32, String), String> {
        self.versions.get(exe).map(|v| (0, v.clone())).ok_or_else(|| "找不到檔案".into())
    }
    fn found(&self, _binary: &str) -> Option<PathBuf> {
        self.found.clone()
    }
}

fn after_check(want: &str, pc: &Pc) -> Result<String, Fail> {
    let npm = of("pi").unwrap();
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join("npm-x.tgz");
    std::fs::write(&file, b"x").unwrap();
    let guard = open_locked(&file).unwrap();
    let tool = Tool { label: "pi", binary: "pi", npm };
    let r = finish(&tool, &Npm::real(), pc, &installed("pi"), want, file.clone(), guard);
    assert!(!file.exists(), "用完要刪掉下載的檔案");
    r
}

fn whole(fetch: &Npm, pc: &Pc) -> (Result<String, Fail>, Record) {
    let work = tempfile::tempdir().unwrap();
    let tool = Tool { label: "pi", binary: "pi", npm: of("pi").unwrap() };
    let out = with_record(&tool, |rec| install(&tool, fetch, pc, work.path(), rec));
    assert_eq!(std::fs::read_dir(work.path().join("downloads")).map_or(0, Iterator::count), 0, "沒裝成也不留下載的檔案");
    out
}

#[test]
fn _1918_只收這三家_npm_真的登記資料簽章核對得過() {
    let names: Vec<_> = TOOLS.iter().map(|t| (t.tool, t.package)).collect();
    assert_eq!(names, [("pi", PI), ("mcode", MCODE), ("grok", GROK)], "要多收一家，先改 CLI-INSTALL-933.md 第 1.1 節");
    let r = signed::latest(&Npm::real(), PI).unwrap();
    assert_eq!((r.version.as_str(), r.node.as_str(), r.url.as_str()), ("1.12.0", ">=22.19.0", "https://registry.npmjs.org/@earendil-works/pi-coding-agent/-/pi-coding-agent-1.12.0.tgz"));
    assert_eq!(r.sum.len(), 128);
    let r = signed::latest(&Npm::real(), MCODE).unwrap();
    assert_eq!((r.version.as_str(), r.node.as_str()), ("0.9.4", ">=22.19 <23 || >=24 <27"));
}

#[test]
fn _1918_簽章不對_或檔案跟簽過的不一樣_都不叫_npm_裝() {
    let other = json!(format!("sha512-{}==", "A".repeat(86)));
    for (why, fetch, say) in [
        ("雜湊被換", Npm::real().change("/dist/integrity", other), "簽章沒有通過"),
        ("版本被換", Npm::real().change("/version", json!("1.12.1")), "簽章沒有通過"),
        ("沒有簽章", Npm::real().change("/dist/signatures", json!([])), "簽章沒有通過"),
        ("別把鑰匙簽的", Npm::real().change("/dist/signatures/0/keyid", json!("SHA256:other")).change("/dist/signatures/1/keyid", json!("SHA256:other")), "簽章沒有通過"),
        ("別的套件", Npm::real().change("/name", json!("pi")), "回的資料不對"),
        ("版本夾帶別的字", Npm::real().change("/version", json!("1.12.0 --prefix=/")), "回的資料不對"),
        ("檔案被換", Npm::real(), "和官方簽過的不一樣"),
    ] {
        let pc = Pc::with("pi", "1.12.0");
        let (r, rec) = whole(&fetch, &pc);
        assert!(r.unwrap_err().shown.contains(say), "{why}：{}", rec.line());
        assert!(pc.ran.borrow().is_empty() && !rec.ok, "{why}：不能叫 npm 裝");
    }
}

#[test]
fn _1918_核對過的那個檔案交給_npm_安裝腳本不跑_裝完真的跑一次() {
    let pc = Pc::with("pi", "1.12.0\n");
    assert_eq!(after_check("1.12.0", &pc).unwrap(), "已安裝 pi 1.12.0，npm 的官方簽章核對過。");
    let ran = pc.ran.borrow();
    assert!(ran.len() == 1 && ran[0].starts_with("install -g --ignore-scripts ") && ran[0].contains("npm-x.tgz --registry=https://registry.npmjs.org/ --@earendil-works:registry=https://registry.npmjs.org/ "), "{ran:?}");
    for version in [None, Some("1.11.0"), Some("Error: missing file")] {
        let mut pc = Pc::with("pi", "");
        pc.versions = version.map(|v| (installed("pi"), v.to_string())).into_iter().collect();
        assert!(after_check("1.12.0", &pc).unwrap_err().shown.contains("執行不起來"), "{version:?}");
    }
    assert!(after_check("0.4.0-rc.2", &Pc::with("pi", "pi 0.4.0-rc.2")).is_ok(), "預覽版的版本號也認得");
}

#[test]
fn _1918_node_版本不符就先說_不下載也不裝() {
    let mut pc = Pc::with("pi", "1.12.0");
    pc.node = "v20.20.0";
    let said = whole(&Npm::real(), &pc).0.unwrap_err().shown;
    assert_eq!(said, "這台電腦的 Node.js 是 20.20.0，pi 要 22.19.0 以上。請先到 Node.js 官網換成符合的版本，再按一次。");
    let two = "^24.22.3 || >=26.13.1";
    for (have, ok) in [("22.18.0", false), ("22.24.0", true), ("23.1.0", false), ("26.0.0", true), ("27.0.0", false)] {
        assert_eq!(node_range::allows(">=22.19 <23 || >=24 <27", have), Some(ok), "MiniMax {have}");
    }
    for (have, ok) in [("24.22.2", false), ("24.22.3", true), ("25.9.0", false), ("26.13.0", false), ("26.13.1", true), ("28.0.0", true)] {
        assert_eq!(node_range::allows(two, have), Some(ok), "{have}");
    }
    assert_eq!(node_range::allows(">=22.19 <23", "23.0.0"), Some(false));
    for unread in ["", "~22.1", "18 - 20", ">=x", "lts", ">=20 || "] {
        assert_eq!(node_range::allows(unread, "24.0.0"), None, "{unread}：看不懂就不猜");
    }
    assert_eq!(node_range::plain(two), "24 版的 24.22.3 以上，或 26.13.1 以上");
}

#[test]
fn _1918_這台已經比官方給的新_不下載也不換成舊的() {
    for (have, newer) in [("1.13.0", true), ("1.12.0", false), ("1.2.0", false), ("看不懂", false)] {
        let pc = Pc::with("pi", have);
        let said = whole(&Npm::real(), &pc).0.map_or_else(|e| e.shown, |ok| ok);
        assert_eq!(said.contains("這台已經是比較新的版本（1.13.0），官方現在給的是 1.12.0"), newer, "{have}：{said}");
        assert!(!newer || pc.ran.borrow().is_empty());
    }
}

#[test]
fn _1918_npm_失敗照種類講下一步_原文只進記錄() {
    for (code, say) in [("EACCES", "不能寫入"), ("ENOTFOUND", "確認網路"), ("EINTEGRITY", "不一樣"), ("ENOSPC", "清出空間"), ("EEXIST", "先移除"), ("EWHAT", "官網")] {
        let mut pc = Pc::with("pi", "1.12.0");
        pc.npm = (243, format!("{{\n \"error\": {{\"code\": \"{code}\", \"summary\": \"{code}: /secret/place\"}}\n}}\nnpm notice"));
        let e = after_check("1.12.0", &pc).unwrap_err();
        assert!(e.shown.contains(say), "{code}：{}", e.shown);
        assert!(!e.shown.contains("secret") && !e.shown.contains(code) && e.raw.contains(code), "{e:?}");
    }
    let mut pc = Pc::with("pi", "1.12.0");
    pc.npm = (1, "Segmentation fault".into());
    assert!(after_check("1.12.0", &pc).unwrap_err().raw.contains("Segmentation fault"), "看不懂的輸出也留在記錄");
}

#[test]
fn _1918_還有另一份_或還找不到_都要說() {
    let old = root().join("old-pi");
    let mut pc = Pc::with("pi", "1.12.0");
    pc.found = Some(old.clone());
    pc.versions.insert(old.clone(), "1.2.0".into());
    assert!(after_check("1.12.0", &pc).unwrap().contains("另一份 pi"));
    pc.versions.insert(old, "1.12.0".into());
    assert!(!after_check("1.12.0", &pc).unwrap().contains("另一份 pi"), "同一版就不用說");
    pc.found = None;
    assert!(after_check("1.12.0", &pc).unwrap().contains("關掉再開"));
}

#[test]
fn _1918_windows_直接用_node_跑_npm_不經過命令列() {
    let dir = tempfile::tempdir().unwrap();
    let (npm, node) = (dir.path().join("npm.cmd"), dir.path().join("node.exe"));
    assert_eq!(npm_command(&node, &npm, true), None, "找不到 npm 本體就當沒有");
    let script = dir.path().join("node_modules").join("npm").join("bin").join("npm-cli.js");
    std::fs::create_dir_all(script.parent().unwrap()).unwrap();
    std::fs::write(&script, "").unwrap();
    assert_eq!(npm_command(&node, &npm, true), Some((node.clone(), Some(script))));
    assert_eq!(npm_command(&node, &npm, false), Some((npm, None)));
}

#[test]
fn _1918_查得到_npm_上的最新版_只有_npm_裝的那一份才由_asn_更新() {
    let npm = of("pi").unwrap();
    assert_eq!(latest_version(&Npm::real(), npm).unwrap(), "1.12.0");
    assert!(latest_version(&Npm::real().change("/version", json!("1.13.0")), npm).is_err(), "簽章不對的版本號不拿來說有新版");
    let dir = tempfile::tempdir().unwrap();
    let root = if cfg!(windows) { dir.path().to_path_buf() } else { dir.path().join("lib") };
    let inside = root.join("node_modules").join("@earendil-works").join("pi-coding-agent");
    std::fs::create_dir_all(&inside).unwrap();
    let (exe, alone) = (dir.path().join(program_file("pi")), dir.path().join("elsewhere").join(program_file("pi")));
    std::fs::create_dir_all(alone.parent().unwrap()).unwrap();
    std::fs::write(&alone, "").unwrap();
    std::fs::write(inside.join("cli.js"), "").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(inside.join("cli.js"), &exe).unwrap();
    assert!(updatable("pi", Some(exe.clone())), "npm 裝的");
    for (tool, found, why) in [("pi", Some(alone), "別種方式裝的"), ("pi", None, "沒裝"), ("grok", Some(exe), "不走 npm 的")] {
        assert!(!updatable(tool, found), "{why}：不由 ASN 更新");
    }
}

struct Curl;

impl Fetch for Curl {
    fn get_text(&self, url: &str, max: u64) -> Result<String, String> {
        let mut out = vec![];
        self.download(url, &mut out, max)?;
        String::from_utf8(out).map_err(|e| e.to_string())
    }
    fn download(&self, url: &str, out: &mut dyn Write, _max: u64) -> Result<u64, String> {
        let got = std::process::Command::new("curl").no_window().args(["-fsSL", url]).output().map_err(|e| e.to_string())?;
        out.write_all(&got.stdout).map_err(|e| e.to_string())?;
        if got.status.success() { Ok(got.stdout.len() as u64) } else { Err(String::from_utf8_lossy(&got.stderr).into_owned()) }
    }
}

#[test]
#[ignore = "真的連 npm 安裝，要用一次性的家目錄和 npm prefix 跑"]
fn _1918_真的用_npm_裝() {
    let here = Here::find().expect("要有 node 和 npm");
    let work = tempfile::tempdir().unwrap();
    for t in TOOLS {
        let tool = Tool { label: t.tool, binary: t.tool, npm: t };
        let (r, rec) = with_record(&tool, |rec| {
            let ask = |exe: &Path| run(exe, &["--version"], ASK_TIMEOUT);
            if t.own.is_some() { grok_install::install(&tool, &Curl, &grok_install::build().unwrap(), &work.path().join("bin"), work.path(), &ask, rec) } else { install(&tool, &Curl, &here, work.path(), rec) }
        });
        println!("{r:?}\n{}", rec.line());
        let exe = kept::unchanged(work.path(), t.tool).expect("剛裝好的那一份對得上");
        if t.tool == "mcode" {
            println!("{:?}", crate::agent_setup::device_login::minimax_for_real(&exe));
        }
    }
}
