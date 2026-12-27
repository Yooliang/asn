use super::*;
use crate::nowin::NoWindow;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::HashMap;
use std::io::Write;

const LATEST: &str = include_str!("npm-latest.json");
const KEYS: &str = include_str!("npm-keys.json");
const MCODE: NpmTool = NpmTool { tool: "mcode", package: "@minimax-ai/code", scripts: &["@minimax-ai/code", "better-sqlite3"] };
const GROK: NpmTool = NpmTool { tool: "grok", package: "@xai-official/grok", scripts: &["@xai-official/grok"] };
const NOW: i64 = 1_798_000_000_000;

struct Npm {
    latest: Value,
    keys: String,
}

impl Npm {
    fn real() -> Self {
        Npm { latest: serde_json::from_str(LATEST).unwrap(), keys: KEYS.into() }
    }
    fn change(mut self, package: &str, at: &str, to: Value) -> Self {
        *self.latest[package].pointer_mut(at).unwrap() = to;
        self
    }
}

impl Fetch for Npm {
    fn get_text(&self, url: &str, _max: u64) -> Result<String, String> {
        let path = url.strip_prefix(REGISTRY).ok_or("別的主機")?;
        if path == "-/npm/v1/keys" {
            return Ok(self.keys.clone());
        }
        path.strip_suffix("/latest").and_then(|p| self.latest.get(p)).map(Value::to_string).ok_or_else(|| "官方下載網站回 404".into())
    }
    fn download(&self, _u: &str, _o: &mut dyn Write, _m: u64) -> Result<u64, String> {
        panic!("安裝檔由 npm 下載，ASN 不自己下載")
    }
}

struct Pc {
    node: &'static str,
    install: (i32, String),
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
        Pc { node: "v24.24.0", install: (0, r#"{"added":1}"#.into()), versions: HashMap::from([(installed(binary), version.to_string())]), found: Some(installed(binary)), ran: RefCell::default() }
    }
}

impl Machine for Pc {
    fn node(&self, args: &[&str]) -> Result<(i32, String), String> {
        assert_eq!(args, ["--version"]);
        Ok((0, format!("{}\n", self.node)))
    }
    fn npm(&self, args: &[&str], _t: Duration) -> Result<(i32, String), String> {
        if args == ["prefix", "-g"] {
            return Ok((0, format!("{}\n", root().display())));
        }
        self.ran.borrow_mut().push(args.join(" "));
        Ok(self.install.clone())
    }
    fn program(&self, exe: &Path) -> Result<(i32, String), String> {
        self.versions.get(exe).map(|v| (0, v.clone())).ok_or_else(|| "找不到檔案".into())
    }
    fn found(&self, _binary: &str) -> Option<PathBuf> {
        self.found.clone()
    }
}

fn go(npm: &NpmTool, label: &str, binary: &str, fetch: &Npm, pc: &Pc) -> (Result<String, Fail>, Record) {
    let t = Tool { label, binary, npm };
    with_record(&t, |rec| install(&t, fetch, pc, rec))
}

fn pi(fetch: &Npm, pc: &Pc) -> (Result<String, Fail>, Record) {
    go(of("pi").unwrap(), "pi", "pi", fetch, pc)
}

fn shown(r: (Result<String, Fail>, Record)) -> String {
    r.0.unwrap_err().shown
}

#[test]
fn _1917_簽章對了才叫_npm_裝那一版_裝完真的跑一次() {
    let pc = Pc::with("pi", "1.12.0\n");
    let (r, rec) = pi(&Npm::real(), &pc);
    let said = r.unwrap();
    assert!(said.starts_with("已安裝 pi 1.12.0。") && said.contains("附有來源證明"), "{said}");
    let ran = pc.ran.borrow();
    assert_eq!(ran.len(), 1, "沒有要跑的安裝腳本就不多跑一次：{ran:?}");
    for want in ["install -g --ignore-scripts @earendil-works/pi-coding-agent@1.12.0 --registry=https://registry.npmjs.org/", "--@earendil-works:registry=https://registry.npmjs.org/", "--include=optional"] {
        assert!(ran[0].contains(want), "少了 {want}：{}", ran[0]);
    }
    let line = rec.line();
    assert!(line.contains("廠商=pi 版本=1.12.0 來源=registry.npmjs.org npm=sha512-") && line.contains("結果=成功"), "{line}");
}

#[test]
fn _1917_真的登記資料_四家的簽章都核對得過_來源證明有沒有分得出來() {
    for (package, node, provenance) in [
        ("@earendil-works/pi-coding-agent", ">=22.19.0", true),
        ("@deepseek-ai/dsh", "^24.22.3 || >=26.13.1", false),
        ("@xai-official/grok", ">=20", false),
        ("@minimax-ai/code", ">=22.19 <23 || >=24 <27", false),
    ] {
        let r = signed::latest_at(&Npm::real(), package, NOW).map_err(|e| e.raw).unwrap();
        assert_eq!((r.node.as_str(), r.provenance), (node, provenance), "{package}");
    }
    let (r, _) = go(of("dsh").unwrap(), "DeepSeek Harness", "dsh", &Npm::real(), &Pc::with("dsh", "0.3.0-rc.5"));
    assert!(r.unwrap().contains("沒有附來源證明"), "沒有來源證明照樣裝，但要照實說");
}

#[test]
fn _1917_簽章不對_一個指令都不跑() {
    let p = "@earendil-works/pi-coding-agent";
    let real = || Npm::real();
    let other = real().latest["@deepseek-ai/dsh"]["dist"]["integrity"].clone();
    let expired = { let mut n = real(); n.keys = n.keys.replace("\"expires\": null", "\"expires\": \"2026-01-01T00:00:00.000Z\""); n };
    assert_ne!(expired.keys, KEYS);
    for (why, fetch) in [
        ("雜湊被換", real().change(p, "/dist/integrity", other)),
        ("版本被換", real().change(p, "/version", json!("1.12.1"))),
        ("沒有簽章", real().change(p, "/dist/signatures", json!([]))),
        ("簽章亂填", real().change(p, "/dist/signatures/0/sig", json!("AAAA")).change(p, "/dist/signatures/1/sig", json!("AAAA"))),
        ("公鑰都過期", expired),
    ] {
        let pc = Pc::with("pi", "1.12.0");
        assert!(shown(pi(&fetch, &pc)).contains("簽章沒有通過"), "{why}");
        assert!(pc.ran.borrow().is_empty(), "{why}：不能叫 npm 裝");
    }
    for (why, fetch) in [("別的套件", real().change(p, "/name", json!("pi"))), ("版本夾帶別的字", real().change(p, "/version", json!("1.12.0 --prefix=/")))] {
        let pc = Pc::with("pi", "1.12.0");
        assert!(shown(pi(&fetch, &pc)).contains("回的資料不對"), "{why}");
        assert!(pc.ran.borrow().is_empty(), "{why}");
    }
}

#[test]
fn _1917_node_版本不符就先說_不去裝() {
    let mut pc = Pc::with("dsh", "0.3.0-rc.5");
    pc.node = "v24.20.0";
    let said = shown(go(of("dsh").unwrap(), "DeepSeek Harness", "dsh", &Npm::real(), &pc));
    assert_eq!(said, "這台電腦的 Node.js 是 24.20.0，DeepSeek Harness 要 24 版的 24.22.3 以上，或 26.13.1 以上。請先到 Node.js 官網換成符合的版本，再按一次。");
    assert!(pc.ran.borrow().is_empty());
}

#[test]
fn _1917_node_版本範圍() {
    let mcode = ">=22.19 <23 || >=24 <27";
    for (have, ok) in [("22.18.9", false), ("22.19.0", true), ("23.4.0", false), ("24.0.0", true), ("26.99.1", true), ("27.0.0", false)] {
        assert_eq!(node_range::allows(mcode, have), Some(ok), "{have}");
    }
    let dsh = "^24.22.3 || >=26.13.1";
    for (have, ok) in [("24.22.2", false), ("24.22.3", true), ("25.9.0", false), ("26.13.0", false), ("26.13.1", true), ("28.0.0", true)] {
        assert_eq!(node_range::allows(dsh, have), Some(ok), "{have}");
    }
    assert_eq!(node_range::allows(">=20", "20.0.0"), Some(true));
    assert_eq!(node_range::allows("20", "20.3.1"), Some(true));
    for unread in ["", "~22.1", "18 - 20", ">=x", "lts"] {
        assert_eq!(node_range::allows(unread, "24.0.0"), None, "{unread}：看不懂就不猜");
    }
    assert_eq!(node_range::plain(mcode), "22.19 以上、低於 23，或 24 以上、低於 27");
}

#[test]
fn _1917_安裝腳本預設不跑_有列的才另外跑那幾個() {
    let pc = Pc::with("grok", "grok 1.0.116");
    go(&GROK, "Grok CLI", "grok", &Npm::real(), &pc).0.unwrap();
    let ran = pc.ran.borrow();
    assert!(ran[0].contains("--ignore-scripts @xai-official/grok@1.0.116"), "{ran:?}");
    assert!(ran[1].starts_with("rebuild -g @xai-official/grok --ignore-scripts=false --allow-scripts=@xai-official/grok"), "{ran:?}");
}

#[test]
fn _1917_npm_說成功但程式跑不起來_不算成功() {
    for version in [None, Some("1.11.0"), Some("Error: missing file")] {
        let mut pc = Pc::with("pi", "1.12.0");
        pc.versions = version.map(|v| (installed("pi"), v.to_string())).into_iter().collect();
        let (r, rec) = pi(&Npm::real(), &pc);
        assert!(r.unwrap_err().shown.contains("執行不起來"), "{version:?}");
        assert!(!rec.ok);
    }
}

#[test]
fn _1917_npm_失敗照種類講下一步_原文只進記錄() {
    let real = |code: &str| format!("{{\n  \"error\": {{\n    \"code\": \"{code}\",\n    \"summary\": \"Error: {code}: /secret/place\",\n    \"detail\": \"x\"\n  }}\n}}\nnpm notice");
    for (code, say) in [("EACCES", "不能寫入"), ("ENOTFOUND", "確認網路"), ("EINTEGRITY", "不一樣"), ("ENOSPC", "清出空間"), ("EEXIST", "先移除"), ("ETARGET", "晚點"), ("EWHAT", "官網")] {
        let mut pc = Pc::with("pi", "1.12.0");
        pc.install = (243, real(code));
        let (r, rec) = pi(&Npm::real(), &pc);
        let e = r.unwrap_err();
        assert!(e.shown.contains(say) && e.shown.starts_with("pi 沒有安裝成功"), "{code}：{}", e.shown);
        assert!(!e.shown.contains("secret") && !e.shown.contains(code), "{}", e.shown);
        assert!(e.raw.contains(code) && rec.line().contains(code), "{}", e.raw);
    }
    let mut pc = Pc::with("pi", "1.12.0");
    pc.install = (1, "Segmentation fault".into());
    assert!(pi(&Npm::real(), &pc).0.unwrap_err().raw.contains("Segmentation fault"), "看不懂的輸出也留在記錄");
}

#[test]
fn _1917_另一份舊的排在前面_要說() {
    let old = root().join("old-pi");
    let mut pc = Pc::with("pi", "1.12.0");
    pc.found = Some(old.clone());
    pc.versions.insert(old.clone(), "1.2.0".into());
    assert!(pi(&Npm::real(), &pc).0.unwrap().contains("另一份 pi"));
    pc.versions.insert(old, "1.12.0".into());
    assert!(!pi(&Npm::real(), &pc).0.unwrap().contains("另一份 pi"), "同一版就不用說");
}

#[test]
fn _1917_windows_不經_cmd_直接用_node_跑_npm() {
    let dir = tempfile::tempdir().unwrap();
    let npm = dir.path().join("npm.cmd");
    let node = dir.path().join("node.exe");
    assert_eq!(npm_command(&node, &npm, true), None, "找不到 npm 本體就當沒有");
    let script = dir.path().join("node_modules").join("npm").join("bin").join("npm-cli.js");
    std::fs::create_dir_all(script.parent().unwrap()).unwrap();
    std::fs::write(&script, "").unwrap();
    assert_eq!(npm_command(&node, &npm, true), Some((node.clone(), Some(script))));
    assert_eq!(npm_command(&node, &npm, false), Some((npm, None)));
}

struct Curl;

impl Fetch for Curl {
    fn get_text(&self, url: &str, _max: u64) -> Result<String, String> {
        let out = std::process::Command::new("curl").no_window().args(["-fsS", url]).output().map_err(|e| e.to_string())?;
        if out.status.success() { String::from_utf8(out.stdout).map_err(|e| e.to_string()) } else { Err(String::from_utf8_lossy(&out.stderr).into_owned()) }
    }
    fn download(&self, _u: &str, _o: &mut dyn Write, _m: u64) -> Result<u64, String> {
        panic!("安裝檔由 npm 下載")
    }
}

#[test]
#[ignore = "真的連 npm 安裝，要用一次性的家目錄跑"]
fn _1917_真的用_npm_裝() {
    let here = Here::find().expect("要有 node 和 npm");
    for t in TOOLS.iter().chain([&GROK, &MCODE]) {
        let def = Tool { label: t.tool, binary: t.tool, npm: t };
        let (r, rec) = with_record(&def, |rec| install(&def, &Curl, &here, rec));
        println!("{r:?}\n{}", rec.line());
        assert!(r.is_ok());
    }
}
