use super::*;
use std::fs;

fn put(root: &Path, rel: &str, body: &str) {
    let f = root.join(rel);
    fs::create_dir_all(f.parent().unwrap()).unwrap();
    fs::write(f, body).unwrap();
}

struct Pc {
    d: tempfile::TempDir,
    busy: Option<&'static str>,
}

impl Pc {
    fn new() -> Pc {
        let pc = Pc { d: tempfile::tempdir().unwrap(), busy: None };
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
        enter(&Start { at: &self.at(), work_dir: &work, node, busy: &|| self.busy.map(String::from), now_secs: 1 })
    }
    fn stays(&self, node: &str, why: &str) {
        let (dir, line) = self.open(node);
        assert_eq!(dir, self.at());
        assert!(line.as_deref().is_some_and(|l| l.contains(why)), "{line:?}");
        assert!(!self.work(node).join(OWN_DIR).exists());
    }
}

fn top_names(dir: &Path) -> std::io::Result<Vec<String>> {
    fs::read_dir(dir)?.map(|e| e.map(|e| e.file_name().to_string_lossy().into_owned())).collect()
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
    assert_eq!(names(&pc.at()).into_iter().filter(|n| n != "desktop-owner.json").collect::<Vec<_>>(), before, "裝回上一版還看得到");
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
    let later = std::time::SystemTime::now() + Duration::from_secs(60);
    for f in ["asn-chats.json", "login.bin"] {
        fs::File::options().write(true).open(pc.at().join(f)).unwrap().set_modified(later).unwrap();
    }
    let (again, line) = pc.open("甲");
    assert_eq!((again, fs::read_to_string(own.join("asn-chats.json")).unwrap().as_str()), (own, "搬家之後的對話"));
    assert!(line.unwrap().contains(" 1 items"), "登入檔本來就在原位，不算");
    pc.open("乙");
    assert_eq!(pc.open("乙").1, None, "原位是甲的，不跟乙講");
}

#[test]
fn _9041_原位算第一個登入的人的_別人從空的開始_系統的檔照用() {
    let pc = Pc::new();
    pc.open("甲");
    let (own, line) = pc.open("乙");
    assert_eq!((own.clone(), names(&own), line), (pc.work("乙").join("desktop"), vec![], None));
    assert_eq!(shared(&own), pc.at());
    assert_eq!(pc.open("甲").0, pc.work("甲").join("desktop"));
    fs::write(pc.d.path().join(".asn/machine-丙"), "這裡是檔案，建不了資料夾").unwrap();
    let (own, line) = pc.open("丙");
    assert_eq!(own, pc.work("丙").join("desktop"), "建不了也不能退回去看甲的");
    assert!(line.unwrap().contains("cannot create"));
}

#[test]
fn _9041_換走的人還沒清完_不知道是誰的_還沒登入_都照用原位() {
    let pc = Pc::new();
    assert_eq!(pc.open(""), (pc.at(), None));
    put(&pc.at(), "account_switch.json", "{}");
    pc.stays("乙", "not cleared yet");
    assert!(!pc.at().join("desktop-owner.json").exists(), "還沒清完不能先記成乙的");
    fs::remove_file(pc.at().join("account_switch.json")).unwrap();
    put(&pc.at(), "desktop-owner.json", "壞掉");
    pc.stays("乙", "not readable");
}

#[test]
fn _9041_別的還在跑_搬不成_有連結_都照用原位_下次再搬() {
    let mut pc = Pc::new();
    fs::create_dir_all(pc.d.path().join(".asn")).unwrap();
    fs::write(pc.work("甲"), "這裡是檔案，建不了資料夾").unwrap();
    pc.stays("甲", "cannot create");
    fs::remove_file(pc.work("甲")).unwrap();
    pc.busy = Some("another one");
    pc.stays("甲", "another one");
    pc.busy = None;
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(pc.d.path().join("別處.json"), pc.at().join("voice.json")).unwrap();
        pc.stays("甲", "voice.json");
        fs::remove_file(pc.at().join("voice.json")).unwrap();
        std::os::unix::fs::symlink(pc.d.path().join("別處.json"), pc.at().join("consent/連結")).unwrap();
    }
    let half = pc.work("甲").join("desktop.migrating");
    put(&half, "asn-chats.json", "斷電前只抄到一半");
    let (own, line) = pc.open("甲");
    assert_eq!(fs::read_to_string(own.join("asn-chats.json")).unwrap(), "甲的對話");
    assert!(!half.exists());
    assert_eq!(line.unwrap().contains("links are not copied: consent/連結"), cfg!(unix));
    #[cfg(unix)]
    assert_eq!(std::os::unix::fs::PermissionsExt::mode(&fs::metadata(&own).unwrap().permissions()) & 0o777, 0o700);
}

#[test]
fn _9041_啟動時走真的入口也搬得過去() {
    let pc = Pc::new();
    let (own, line) = at_startup(&pc.at(), &pc.work("甲"), "甲");
    assert!(line.unwrap().contains("copied 6 files"));
    assert_eq!((own.clone(), fs::read_to_string(own.join("asn-chats.json")).unwrap()), (pc.work("甲").join("desktop"), "甲的對話".into()));
    let code = crate::settings::src_scan::prod_source(include_str!("own_data.rs"));
    let body = code.split("pub fn at_startup(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(body.contains("datadir::other_asn_alive(work_dir,") && body.contains("busy: &busy"), "別的 ASN 還在跑就不搬");
}

#[test]
fn _9041_全新安裝_原位還沒有東西也進自己的資料夾() {
    let d = tempfile::tempdir().unwrap();
    let (at, work) = (d.path().join("還沒有"), d.path().join("machine-甲"));
    let (own, line) = enter(&Start { at: &at, work_dir: &work, node: "甲", busy: &|| None, now_secs: 1 });
    assert_eq!((own.is_dir(), own, line), (true, work.join("desktop"), None));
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
    assert!(["shot.is_some()", "target_os = \"android\"", "\"ASN_DATA\"", "!own_data::wanted()", "{ (desktop_dir.clone(), None) } else { own_data::at_startup("].iter().all(|s| line.contains(s)), "{line}");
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

