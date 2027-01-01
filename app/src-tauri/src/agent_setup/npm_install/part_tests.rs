use super::*;
use crate::agent_setup::npm_install::of;
use std::cell::RefCell;
use std::io::Write;
use std::time::Duration;

const REAL: &[u8] = b"the real sqlite part";
const LIST: &str = include_str!("mcode-0.9.4-list.txt");

fn tgz(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(vec![], flate2::Compression::fast()));
    for (name, bytes) in files {
        let mut head = tar::Header::new_gnu();
        head.set_size(bytes.len() as u64);
        tar.append_data(&mut head, name, *bytes).unwrap();
    }
    tar.into_inner().unwrap().finish().unwrap()
}

struct Site(Result<Vec<u8>, String>, RefCell<Vec<String>>);

impl Site {
    fn with(part: &[u8]) -> Self {
        Site(Ok(tgz(&[("build/Release/test.node", b"x"), (SQLITE.file, part)])), RefCell::default())
    }
}

impl Fetch for Site {
    fn get_text(&self, _url: &str, _max: u64) -> Result<String, String> {
        Err("不該來這裡".into())
    }
    fn download(&self, url: &str, out: &mut dyn Write, _max: u64) -> Result<u64, String> {
        self.1.borrow_mut().push(url.into());
        let got = self.0.clone()?;
        out.write_all(&got).map_err(|e| e.to_string())?;
        Ok(got.len() as u64)
    }
}

struct Pc(&'static str, i32);

struct WithNpm(Pc, RefCell<u32>);

impl Machine for WithNpm {
    fn node(&self, args: &[&str], timeout: Duration) -> Result<(i32, String), String> {
        self.0.node(args, timeout)
    }
    fn npm(&self, _args: &[&str], _timeout: Duration) -> Result<(i32, String), String> {
        *self.1.borrow_mut() += 1;
        Ok((0, "{}".into()))
    }
    fn program_version(&self, _exe: &Path) -> Result<(i32, String), String> {
        Ok((0, "0.9.4".into()))
    }
    fn found(&self, _binary: &str) -> Option<PathBuf> {
        None
    }
}

impl Machine for Pc {
    fn node(&self, args: &[&str], _timeout: Duration) -> Result<(i32, String), String> {
        Ok(if args[1] == BUILD { (0, self.0.into()) } else { (self.1, args[2].into()) })
    }
    fn npm(&self, _args: &[&str], _timeout: Duration) -> Result<(i32, String), String> {
        Err("不該叫 npm".into())
    }
    fn program_version(&self, _exe: &Path) -> Result<(i32, String), String> {
        Err("不該執行".into())
    }
    fn found(&self, _binary: &str) -> Option<PathBuf> {
        None
    }
}

const NODE_24: Pc = Pc("137 win32 x64 24.24.0", 0);
const NODE_22: Pc = Pc("127 win32 x64 22.24.0", 0);

fn mcode() -> Tool<'static> {
    Tool { label: "MiniMax Code", binary: "mcode", npm: of("mcode").unwrap() }
}

fn package(dir: &Path, version: &str, list: &str) -> PathBuf {
    let file = dir.join("x.tgz");
    let about = format!(r#"{{"optionalDependencies":{{"better-sqlite3":"{version}"}}}}"#);
    std::fs::write(&file, tgz(&[("package/cli.js", b"x"), ("package/package.json", about.as_bytes()), ("package/verify-native-install.mjs", list.as_bytes())])).unwrap();
    file
}

fn check(version: &str, list: &str, site: &Site, pc: &Pc) -> Result<Vec<u8>, Fail> {
    let dir = tempfile::tempdir().unwrap();
    let file = package(dir.path(), version, list);
    checked(&mcode(), &SQLITE, &file, pc, site)
}

fn list_of(version: &str, part: &[u8]) -> String {
    format!("M=Object.freeze({{\"{version}\":Object.freeze([\"{}\",\"{}\"])}})", "0".repeat(64), sha256_hex(part))
}

#[test]
fn _9226_真的清單讀得出來_node_24_和_26_的在裡面_22_的不在() {
    let sums = listed(LIST, "12.11.1");
    assert_eq!(sums.len(), 16);
    for (head, want) in [("45cb92a176fb", true), ("e75b8c024a85", true), ("c6fac315df02", true), ("1aabe4eeb892", true), ("df9fbd0d061f", false), ("c4b95a94a963", false)] {
        assert_eq!(sums.iter().any(|s| s.starts_with(head)), want, "{head}");
    }
    assert!(listed(LIST, "12.11.2").is_empty(), "別版的不拿來比");
}

#[test]
fn _9226_對得上簽過的套件裡那份清單才收_網址照這台的_node_組() {
    let site = Site::with(REAL);
    assert_eq!(check("12.11.1", &list_of("12.11.1", REAL), &site, &NODE_24).unwrap(), REAL);
    assert_eq!(*site.1.borrow(), ["https://github.com/WiseLibs/better-sqlite3/releases/download/v12.11.1/better-sqlite3-v12.11.1-node-v137-win32-x64.tar.gz"]);
}

#[test]
fn _9226_有一個對不上就不收_node_22_請人換成_24() {
    let good = list_of("12.11.1", REAL);
    for (why, version, list, site, pc, say) in [
        ("檔案被換", "12.11.1", good.clone(), Site::with(b"other"), &NODE_24, "對不上"),
        ("清單是別版的", "12.11.1", list_of("12.11.0", REAL), Site::with(REAL), &NODE_24, "對不上"),
        ("沒有清單", "12.11.1", String::new(), Site::with(REAL), &NODE_24, "對不上"),
        ("版本不是確切的", "^12.11.1", list_of("^12.11.1", REAL), Site::with(REAL), &NODE_24, "對不上"),
        ("下載的裡面沒有那個檔", "12.11.1", good.clone(), Site(Ok(tgz(&[("README", b"x")])), RefCell::default()), &NODE_24, "對不上"),
        ("Node.js 22 用的不在清單裡", "12.11.1", good.clone(), Site::with(b"other"), &NODE_22, "請先到 Node.js 官網換成 24 版"),
        ("官方沒有這台用的", "12.11.1", good.clone(), Site(Err("官方下載網站回 404（網址不在預期內或服務暫時不可用）".into()), RefCell::default()), &NODE_22, "請先到 Node.js 官網換成 24 版"),
        ("連不上", "12.11.1", good, Site(Err("連不上官方下載網站：x".into()), RefCell::default()), &NODE_24, "確認網路"),
    ] {
        let e = check(version, &list, &site, pc).unwrap_err();
        assert!(e.shown.contains(say) && e.shown.contains("MiniMax Code"), "{why}：{} / {}", e.shown, e.raw);
    }
}

#[test]
fn _9226_放進套件自己的資料夾_真的開得起資料庫才算好() {
    let dir = tempfile::tempdir().unwrap();
    place(&mcode(), &SQLITE, dir.path(), REAL, &NODE_24).unwrap();
    let part = ["@minimax-ai", "code", "node_modules", "better-sqlite3"].iter().fold(dir.path().to_path_buf(), |p, s| p.join(s));
    assert_eq!(std::fs::read(part.join("build").join("Release").join("better_sqlite3.node")).unwrap(), REAL);
    let e = place(&mcode(), &SQLITE, dir.path(), REAL, &Pc(NODE_24.0, 1)).unwrap_err();
    assert!(e.shown.contains("執行不起來") && e.raw.contains(&*part.to_string_lossy()), "{e:?}");
}

#[test]
fn _9226_對過才叫_npm_裝_裝完那個檔真的在() {
    for (part, want) in [(REAL, true), (&b"other"[..], false)] {
        let dir = tempfile::tempdir().unwrap();
        let file = package(dir.path(), "12.11.1", &list_of("12.11.1", REAL));
        let guard = crate::agent_setup::verified_install::open_locked(&file).unwrap();
        let exe = if cfg!(windows) { dir.path().join("mcode.cmd") } else { dir.path().join("bin").join("mcode") };
        let modules = if cfg!(windows) { dir.path().join("node_modules") } else { dir.path().join("lib").join("node_modules") };
        let pc = WithNpm(Pc(NODE_24.0, 0), RefCell::default());
        let r = crate::agent_setup::npm_install::finish(&mcode(), &Site::with(part), &pc, &exe, "0.9.4", file.clone(), guard);
        assert_eq!((r.is_ok(), *pc.1.borrow() == 1, modules.exists()), (want, want, want), "{r:?}");
        assert!(!file.exists(), "用完要刪掉下載的檔案");
    }
}

struct Shelf {
    opens: i32,
    uninstall: Result<(i32, String), String>,
    exe: PathBuf,
    blocked: Option<PathBuf>,
    ran: RefCell<Vec<String>>,
}

impl Machine for Shelf {
    fn node(&self, args: &[&str], timeout: Duration) -> Result<(i32, String), String> {
        Pc(NODE_24.0, self.opens).node(args, timeout)
    }
    fn npm(&self, args: &[&str], _timeout: Duration) -> Result<(i32, String), String> {
        self.ran.borrow_mut().push(args.join(" "));
        if args[0] == "install" {
            std::fs::create_dir_all(self.exe.parent().unwrap()).unwrap();
            std::fs::write(&self.exe, "0.9.4").unwrap();
            if let Some(at) = &self.blocked {
                std::fs::create_dir_all(at.parent().unwrap()).unwrap();
                std::fs::write(at, "擋住資料夾").unwrap();
            }
            return Ok((0, "{}".into()));
        }
        if matches!(self.uninstall, Ok((0, _))) {
            std::fs::remove_file(&self.exe).unwrap();
        }
        self.uninstall.clone()
    }
    fn program_version(&self, exe: &Path) -> Result<(i32, String), String> {
        std::fs::read_to_string(exe).map(|v| (0, v)).map_err(|e| e.to_string())
    }
    fn found(&self, _binary: &str) -> Option<PathBuf> {
        self.exe.is_file().then(|| self.exe.clone())
    }
}

#[test]
fn _9226_元件放不進去或開不了_剛裝的要移除_設定頁才有鈕可以再按() {
    const UNINSTALL: &str = "uninstall -g @minimax-ai/code --ignore-scripts ";
    let gone = || Ok((0, "{}".to_string()));
    for (why, opens, block, old, uninstall, stays, say) in [
        ("都好", 0, false, false, gone(), true, "已安裝 MiniMax Code 0.9.4"),
        ("開不了", 1, false, false, gone(), false, "請再按一次「進行安裝」"),
        ("放不進去", 0, true, false, gone(), false, "請再按一次「進行安裝」"),
        ("更新時開不了", 1, false, true, gone(), false, "請再按一次「進行安裝」"),
        ("移除失敗", 1, false, false, Ok((1, "EBUSY".into())), true, "執行不起來"),
        ("移除太久", 1, false, false, Err("took too long".into()), true, "執行不起來"),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let file = package(dir.path(), "12.11.1", &list_of("12.11.1", REAL));
        let guard = crate::agent_setup::verified_install::open_locked(&file).unwrap();
        let exe = if cfg!(windows) { dir.path().join("mcode.cmd") } else { dir.path().join("bin").join("mcode") };
        let modules = crate::agent_setup::npm_install::modules_of(&exe);
        let blocked = block.then(|| modules.join("@minimax-ai").join("code").join("node_modules"));
        if old {
            std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
            std::fs::write(&exe, "0.9.3").unwrap();
        }
        let pc = Shelf { opens, uninstall: uninstall.clone(), exe: exe.clone(), blocked, ran: RefCell::default() };
        let r = crate::agent_setup::npm_install::finish(&mcode(), &Site::with(REAL), &pc, &exe, "0.9.4", file, guard);
        let ran = pc.ran.borrow();
        let bad = opens != 0 || block;
        assert_eq!((r.is_err(), ran.len(), pc.found("mcode").is_some()), (bad, 1 + usize::from(bad), stays), "{why}：{r:?} {ran:?}");
        assert!(!bad || ran[1].starts_with(UNINSTALL), "{why}：{ran:?}");
        let (shown, raw) = r.map_or_else(|e| (e.shown, e.raw), |ok| (ok, String::new()));
        assert!(shown.contains(say), "{why}：{shown}");
        assert!(!bad || raw.contains(if block { "node_modules" } else { "did not open a database" }), "{why}：原來的原因要留在記錄裡：{raw}");
        assert!(!(bad && stays) || raw.contains("is still there"), "{why}：移除不成也要記：{raw}");
    }
}
