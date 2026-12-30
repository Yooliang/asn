use super::*;
use std::fs;

fn put(root: &Path, rel: &str, body: &str) {
    let f = root.join(rel);
    fs::create_dir_all(f.parent().unwrap()).unwrap();
    fs::write(f, body).unwrap();
}

struct Pc {
    d: tempfile::TempDir,
    mine: Result<bool, String>,
    busy: Option<&'static str>,
}

impl Pc {
    fn new() -> Pc {
        let pc = Pc { d: tempfile::tempdir().unwrap(), mine: Ok(true), busy: None };
        for (f, body) in [("asn-chats.json", "甲的對話"), ("asn-me.json", "{}"), ("bridge.json", "{\"allow_remote_launch\":true}"), ("device_key.bin", "k"), ("consent/a", "同意"), ("沒寫進清單的.json", "也要帶"), ("login.bin", "登入"), ("login.bin.unreadable", "舊"), ("stt/models/m.bin", "模型"), ("wezterm-terms.json", "[]"), ("wezterm-term-webgpu.lua", ""), ("device_id", "電腦編號0123456789")] {
            put(&pc.at(), f, body);
        }
        pc
    }
    fn at(&self) -> PathBuf {
        self.d.path().join("tw.yooliang.asn")
    }
    fn work(&self, node: &str) -> PathBuf {
        self.d.path().join(".asn").join(format!("machine-{node}"))
    }
    fn open(&self, node: &str) -> (PathBuf, Option<String>) {
        let work = if node.is_empty() { PathBuf::new() } else { self.work(node) };
        enter(&Start { at: &self.at(), work_dir: &work, mine: &|| self.mine.clone(), busy: &|| self.busy.map(String::from), now_secs: 1 })
    }
}

fn names(dir: &Path) -> Vec<String> {
    let mut v = top_names(dir).unwrap();
    v.sort();
    v
}

#[test]
fn _9041_個人的檔搬進自己的資料夾_系統的留在原位_原位那份不動() {
    let pc = Pc::new();
    let before = names(&pc.at());
    put(&pc.work("甲"), "bridge.json", "無視窗版自己的");
    let (own, line) = pc.open("甲");
    assert_eq!(own, pc.work("甲").join("desktop"));
    assert_eq!(names(&own), [".migrated-from-tw-irori-asn.json", "asn-chats.json", "asn-me.json", "bridge.json", "consent", "device_key.bin", "沒寫進清單的.json"]);
    assert_eq!(fs::read_to_string(own.join("asn-chats.json")).unwrap(), "甲的對話");
    assert_eq!(fs::read_to_string(own.join("consent/a")).unwrap(), "同意");
    assert_eq!(names(&pc.at()), before, "裝回上一版還看得到");
    assert_eq!(fs::read_to_string(pc.work("甲").join("bridge.json")).unwrap(), "無視窗版自己的", "不蓋掉無視窗版的設定");
    assert!(line.unwrap().contains("copied 6 files"));
    assert_eq!((shared(&own), shared(&pc.at())), (pc.at(), pc.at()));
}

#[test]
fn _9041_搬過就不再搬_原位後來改過的不併_只講一聲() {
    let pc = Pc::new();
    let (own, _) = pc.open("甲");
    fs::write(own.join("asn-chats.json"), "搬家之後的對話").unwrap();
    assert_eq!(pc.open("甲"), (own.clone(), None));
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
    for f in ["asn-chats.json", "login.bin"] {
        fs::File::options().write(true).open(pc.at().join(f)).unwrap().set_modified(later).unwrap();
    }
    let (again, line) = pc.open("甲");
    assert_eq!((again, fs::read_to_string(own.join("asn-chats.json")).unwrap().as_str()), (own, "搬家之後的對話"));
    assert!(line.unwrap().contains(" 1 files"), "登入檔本來就在原位，不算");
}

#[test]
fn _9041_原位不是這個人的_從空的開始_系統的檔照用() {
    let mut pc = Pc::new();
    pc.mine = Ok(false);
    let (own, line) = pc.open("乙");
    assert_eq!((names(&own), line), (vec![], None));
    assert_eq!(shared(&own), pc.at());
}

#[test]
fn _9041_還沒登入_別的還在跑_搬不成_都照用原位_下次再搬() {
    let mut pc = Pc::new();
    assert_eq!(pc.open(""), (pc.at(), None));
    pc.busy = Some("另一個還在跑");
    let (dir, line) = pc.open("甲");
    assert_eq!(dir, pc.at());
    assert!(line.unwrap().contains("另一個還在跑"));
    pc.busy = None;
    pc.mine = Err("讀不到是誰的".into());
    let (dir, line) = pc.open("甲");
    assert_eq!(dir, pc.at(), "不知道是誰的就先不搬，不要變成空的");
    assert!(line.unwrap().contains("讀不到是誰的"));
    pc.mine = Ok(true);
    let half = pc.work("甲").join("desktop.migrating");
    put(&half, "asn-chats.json", "斷電前只抄到一半");
    let (own, _) = pc.open("甲");
    assert_eq!(fs::read_to_string(own.join("asn-chats.json")).unwrap(), "甲的對話");
    assert!(!half.exists());
    fs::write(pc.d.path().join(".asn/machine-丙"), "這裡是檔案，建不了資料夾").unwrap();
    let (dir, line) = pc.open("丙");
    assert_eq!(dir, pc.at());
    assert!(line.unwrap().contains("retry at next start"));
}

#[test]
fn _9041_全新安裝_原位還沒有東西也進自己的資料夾() {
    let d = tempfile::tempdir().unwrap();
    let (at, work) = (d.path().join("還沒有"), d.path().join("machine-甲"));
    let (own, line) = enter(&Start { at: &at, work_dir: &work, mine: &|| Ok(true), busy: &|| None, now_secs: 1 });
    assert_eq!((own.is_dir(), own, line), (true, work.join("desktop"), None));
}

#[test]
fn _9041_留在原位的名單跟檔案歸屬清單一致() {
    let doc = include_str!("../../../../docs/檔案歸屬清單.md").replace("\r\n", "\n");
    let rows = |from: &str, to: &str, place: &str| -> Vec<String> {
        let part = doc.split(from).nth(1).unwrap().split(to).next().unwrap();
        part.lines().filter(|l| l.split('|').nth(2).is_some_and(|c| c.trim() == place)).filter_map(|l| l.split('`').nth(1).map(|n| n.trim_end_matches('/').to_string())).collect()
    };
    let (system, own) = (rows("\n## 歸系統\n", "\n## ", "電腦版資料夾"), rows("\n## 歸個人\n", "\n## ", "電腦版個人資料夾"));
    assert!(system.len() > 10 && own.len() > 25, "{} {}", system.len(), own.len());
    assert_eq!(system.iter().filter(|n| !is_shared(n)).collect::<Vec<_>>(), Vec::<&String>::new(), "歸系統的要留在原位");
    assert_eq!(own.iter().filter(|n| is_shared(n)).collect::<Vec<_>>(), Vec::<&String>::new(), "歸個人的要搬");
    assert_eq!(rows("\n## 歸個人\n", "\n## ", "電腦版資料夾"), Vec::<String>::new());
}

#[test]
fn _9041_歸系統的檔_拿個人資料夾去讀寫_都落在原位() {
    let d = tempfile::tempdir().unwrap();
    let (at, own) = (d.path().join("原位"), d.path().join("machine-甲/desktop"));
    fs::create_dir_all(&at).unwrap();
    fs::create_dir_all(&own).unwrap();
    pair(&own, &at);
    crate::lastlogin::save_login(&own, "google", None).unwrap();
    assert!(at.join("last-login.json").is_file() && crate::lastlogin::load(&own).is_some());
    let code = "AbCdEf0123456789_-xyz";
    crate::invite_link::save_pending(&own, code, 1000).unwrap();
    assert!(at.join("invite-pending.txt").is_file());
    assert_eq!(crate::invite_link::take_pending(&own, 1001).as_deref(), Some(code));
    assert!(!at.join("invite-pending.txt").exists());
    assert_eq!(crate::launch::term::files_of(&crate::launch::term::live_for_test(&own)), (at.join("wezterm-terms.json"), at.join("wezterm-term.lua")));
    let marked = crate::first_run::run_at_startup(&own, &[&at], None, 1);
    assert!(at.join("first-run-defaults.json").is_file(), "{marked:?}");
    let login = crate::auth::StoredLogin { refresh_token: "r".into(), email: None };
    crate::auth::default_store(&own).save(&login).unwrap();
    assert!(at.join("login.bin").is_file());
    crate::bridge::update_settings(&own, |s| s.allow_remote_launch = true).unwrap();
    assert!(own.join("bridge.json").is_file() && !at.join("bridge.json").exists(), "個人的設定寫在自己的資料夾");
    assert_eq!(names(&own), ["bridge.json"]);
}

#[test]
fn _9041_啟動順序_先清掉換走的人再搬_截圖_開發用的位置_開關沒開都不搬() {
    let src = crate::settings::src_scan::module_source("lib.rs");
    let code = crate::settings::src_scan::prod_source(&src);
    let at = |s: &str| code.find(s).unwrap_or_else(|| panic!("找不到 {s}"));
    assert!(at("account::switch::finish_at_startup(&desktop_dir") < at("own_data::at_startup(&desktop_dir"));
    assert!(at("own_data::at_startup(&desktop_dir") < at("settings::init("), "還沒讀設定就要決定好");
    let line = code.lines().find(|l| l.contains("own_data::at_startup(")).unwrap();
    assert!(["shot.is_some()", "target_os = \"android\"", "\"ASN_DATA\"", "!bridge::own_windows::wanted()"].iter().all(|s| line.contains(s)), "{line}");
}

#[test]
fn _9041_搬家之後_金鑰庫照用原位那一筆_手機不用重新核對() {
    let d = tempfile::tempdir().unwrap();
    let (at, own) = (d.path().join("原位"), d.path().join("desktop"));
    fs::create_dir_all(&at).unwrap();
    fs::create_dir_all(&own).unwrap();
    let before = crate::keystore::attrs(&at);
    pair(&own, &at);
    assert_eq!(crate::keystore::attrs(&own), before);
    assert!(!crate::keystore::any_sealed(&own));
    fs::write(at.join("login.bin"), b"ss1:x").unwrap();
    assert!(crate::keystore::any_sealed(&own), "登入檔在原位包過，也算用過金鑰庫");
    fs::remove_file(at.join("login.bin")).unwrap();
    fs::write(own.join("device_key.bin"), b"ss1:x").unwrap();
    assert!(crate::keystore::any_sealed(&own), "搬過來的設備金鑰包過，也算");
}

#[cfg(feature = "gui")]
#[test]
fn _9041_電腦編號和語音模型也落在原位() {
    let d = tempfile::tempdir().unwrap();
    let (at, own) = (d.path().join("原位"), d.path().join("desktop"));
    fs::create_dir_all(&at).unwrap();
    fs::create_dir_all(&own).unwrap();
    pair(&own, &at);
    let id = crate::account::load_or_create_device_id(&own).unwrap();
    assert_eq!(fs::read_to_string(at.join("device_id")).unwrap(), id);
    assert_eq!(crate::stt::stt_dir(&own), at.join("stt"));
    assert!(names(&own).is_empty());
}

#[test]
fn _9041_原位那份算第一個登入的人的_換人不改_看不懂就不猜() {
    let d = tempfile::tempdir().unwrap();
    let mine = |node: &str| crate::old_files::mine(d.path(), node);
    assert_eq!(mine("甲"), Ok(true));
    assert_eq!((mine("乙"), mine("甲")), (Ok(false), Ok(true)));
    fs::write(d.path().join("old-files-owner.json"), "壞掉").unwrap();
    assert!(mine("乙").is_err());
}
