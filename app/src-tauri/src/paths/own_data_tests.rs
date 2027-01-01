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
    before: Vec<String>,
    crowd: bool,
}

impl Pc {
    fn new() -> Pc {
        let pc = Pc { d: tempfile::tempdir().unwrap(), busy: None, before: vec![], crowd: false };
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
        enter(&Start { at: &self.at(), work_dir: &work, node, before: &self.before, alone: !self.crowd, busy: &|| self.busy.map(String::from), now_secs: 1 })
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
fn _9046_舊版換帳號做到一半_先記下原位是前一個人的_什麼都不刪() {
    for (from, to, first) in [("jia", "yi", "jia"), ("yi", "jia", "yi"), ("jia", "bing", "yi"), ("yi", "yi", "yi"), ("../x", "yi", "yi")] {
        let pc = Pc::new();
        let before = names(&pc.at());
        put(&pc.work("yi"), "ui.log", "這次開啟寫的");
        put(&pc.at(), "account_switch.json", &format!(r#"{{"from":"{from}","to":"{to}"}}"#));
        let (own, _) = pc.open("yi");
        assert_eq!(own.join("asn-chats.json").exists(), first == "yi", "{from} → {to}");
        assert_eq!(first_owner(&pc.at(), "後來的人").unwrap(), first);
        assert_eq!(names(&pc.at()).into_iter().filter(|n| n != "desktop-owner.json").collect::<Vec<_>>(), before);
    }
}

#[test]
fn _9046_舊版換完但有檔案刪不掉_後來的人已經在用了_原位算他的() {
    let pc = Pc::new();
    put(&pc.at(), "account_switch.json", r#"{"from":"jia","to":"yi"}"#);
    put(&pc.work("yi"), "bridge.pid", "1");
    let (own, _) = pc.open("yi");
    assert!(own.join("asn-chats.json").exists() && !pc.at().join("account_switch.json").exists());
    assert!(names(&pc.open("jia").0).is_empty(), "甲再登入看不到他的");
}

#[test]
fn _9046_已經分開的_關掉開關也照用自己的_不會退回去看到別人的() {
    let d = tempfile::tempdir().unwrap();
    fs::create_dir_all(d.path().join("machine-yi/desktop")).unwrap();
    assert!(apart(&d.path().join("machine-yi")) && !apart(&d.path().join("machine-jia")) && !apart(Path::new("")));
    let own = crate::settings::src_scan::prod_source(include_str!("own_data.rs"));
    let body = own.split("pub fn in_use(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(body.contains(r#"get_os("ASN_DATA").is_none() && (wanted() || apart(work_dir))"#), "{body}");
}

#[test]
fn _9046_讀不到原位是誰的_只有一個人用就照用原位_有別人用過就不拿出來() {
    let mut pc = Pc::new();
    assert_eq!(pc.open(""), (pc.at(), None));
    put(&pc.at(), "desktop-owner.json", "壞掉");
    pc.stays("乙", "not readable");
    pc.crowd = true;
    let (own, line) = pc.open("乙");
    assert_eq!((own.clone(), names(&own)), (pc.work("乙").join("desktop"), vec![]));
    assert!(line.unwrap().contains("not readable"));
    pc.crowd = false;
    assert_eq!(pc.open("乙").0, own, "已經有自己的資料夾就用自己的");
}

#[test]
fn _9046_同一個人拿到新編號_從他最新的那個舊資料夾接過來_搬不成就先用舊的() {
    let mut pc = Pc::new();
    pc.open("甲");
    pc.before = vec!["甲".into()];
    fs::rename(pc.work("甲"), pc.d.path().join("先移開")).unwrap();
    let (own, line) = pc.open("甲二");
    assert_eq!((own.clone(), fs::read_to_string(own.join("asn-chats.json")).unwrap().as_str()), (pc.work("甲二").join("desktop"), "甲的對話"), "還沒分家的時候從原位接");
    assert!(line.unwrap().contains("copied 6 files"));
    fs::rename(pc.d.path().join("先移開"), pc.work("甲")).unwrap();
    fs::write(own.join("asn-chats.json"), "甲二的對話").unwrap();
    let own = pc.work("甲二乙").join(OWN_DIR);
    fs::create_dir_all(pc.work("甲二乙")).unwrap();
    fs::rename(pc.work("甲二").join(OWN_DIR), &own).unwrap();
    pc.before = vec!["沒用過".into(), "甲二乙".into(), "甲".into()];
    pc.busy = Some("another one");
    let (dir, line) = pc.open("甲三");
    assert_eq!((dir.clone(), shared(&dir)), (own.clone(), pc.at()));
    assert!(line.unwrap().contains("another one") && !pc.work("甲三").join(OWN_DIR).exists());
    pc.busy = None;
    let (third, _) = pc.open("甲三");
    assert_eq!(fs::read_to_string(third.join("asn-chats.json")).unwrap(), "甲二的對話");
    assert_eq!(fs::read_to_string(own.join("asn-chats.json")).unwrap(), "甲二的對話", "舊的留著");
    pc.before = vec![];
    assert!(names(&pc.open("乙").0).is_empty(), "別人接不到");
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
fn _9046_真的入口_從名冊認出同一個人的舊節點_也看得出有沒有別人() {
    let pc = Pc::new();
    let home = pc.d.path().join(".asn");
    fs::create_dir_all(&home).unwrap();
    for (who, node) in [("甲", "a1"), ("甲", "a2"), ("乙", "b1")] {
        people::note(&home, Some(who), node).unwrap();
    }
    at_startup(&pc.at(), &pc.work("a1"), "a1");
    let (own, _) = at_startup(&pc.at(), &pc.work("a2"), "a2");
    assert_eq!(fs::read_to_string(own.join("asn-chats.json")).unwrap(), "甲的對話");
    put(&pc.at(), "desktop-owner.json", "壞掉");
    let (own, _) = at_startup(&pc.at(), &pc.work("b1"), "b1");
    assert_eq!(own, pc.work("b1").join("desktop"), "有別人用過，不能退回原位");
    assert_eq!(at_startup(&pc.at(), Path::new(""), ""), (pc.at(), None));
}

#[test]
fn _9041_全新安裝_原位還沒有東西也進自己的資料夾() {
    let d = tempfile::tempdir().unwrap();
    let (at, work) = (d.path().join("還沒有"), d.path().join("machine-甲"));
    let (own, line) = enter(&Start { at: &at, work_dir: &work, node: "甲", before: &[], alone: true, busy: &|| None, now_secs: 1 });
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
fn _9041_啟動順序_讀設定之前就搬好_截圖_開發用的位置_開關沒開都不搬() {
    let src = crate::settings::src_scan::module_source("lib.rs");
    let code = crate::settings::src_scan::prod_source(&src);
    let at = |s: &str| code.find(s).unwrap_or_else(|| panic!("找不到 {s}"));
    assert!(at("own_data::at_startup(&desktop_dir") < at("settings::init("), "還沒讀設定就要決定好");
    let line = code.lines().find(|l| l.contains("own_data::at_startup(")).unwrap();
    assert!(line.contains("if shot.is_some() || !own_data::in_use(&work_dir) { (desktop_dir.clone(), None) } else { own_data::at_startup("), "{line}");
    let own = crate::settings::src_scan::prod_source(include_str!("own_data.rs"));
    let active = own.split("pub fn active()").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(active.contains("wanted() && crate::envc::get_os(\"ASN_DATA\").is_none()"), "{active}");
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
fn _9046_手機外殼直接讀寫的兩個資料夾留在原位_兩邊寫的位置一樣() {
    for dir in PHONE_SHELL {
        assert!(shared_on(dir, true) && !shared_on(dir, false), "{dir}：電腦版沒有外殼，照樣搬");
    }
    assert!(!shared_on("asn-chats.json", true) && shared_on("login.bin", true));
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let kt = root.join("gen/android/app/src/main/java/tw/yooliang/asn");
    let shell = |file: &str| fs::read_to_string(kt.join(file)).unwrap();
    assert!(shell("ViewerConfirm.kt").contains("\".irori-asn/consent\"") && shell("BootMark.kt").contains("\".irori-asn/consent\""));
    assert!(shell("ExportPath.kt").contains("RECEIVED_DIR_NAME = \"received\""));
    let phone = fs::read_to_string(root.join("src/android/android.rs")).unwrap();
    assert!(phone.contains("crate::own_data::shared(&app.data_dir).join(\"received\")"));
    let d = tempfile::tempdir().unwrap();
    let (at, own) = (d.path().join("原位"), d.path().join("desktop"));
    pair(&own, &at);
    put(&at, "consent/grant", "x");
    crate::consent::revoke_grant(&own).unwrap();
    assert!(!at.join("consent/grant").exists(), "驗過的記號在原位");
}
