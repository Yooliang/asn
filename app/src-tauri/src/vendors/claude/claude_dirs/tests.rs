//! asn#3061：全部用暫存資料夾與假資料；環境變數的值直接給 `roots_from`，不改行程的環境、不讀這台電腦的設定資料夾
use super::*;
use serde_json::json;

/// 一台假電腦：家目錄，加上一個不在家目錄裡的自訂設定資料夾
struct Fake {
    _tmp: tempfile::TempDir,
    home: PathBuf,
    custom: PathBuf,
}

impl Fake {
    fn new() -> Fake {
        let tmp = tempfile::tempdir().unwrap();
        let (home, custom) = (tmp.path().join("home"), tmp.path().join("custom"));
        std::fs::create_dir_all(&home).unwrap();
        Fake { home, custom, _tmp: tmp }
    }
    fn default_root(&self) -> PathBuf {
        self.home.join(".claude")
    }
    fn roots(&self) -> Vec<PathBuf> {
        roots_from(Some(self.custom.as_os_str()), &self.home)
    }
    fn sessions(&self) -> Dirs {
        under(&self.roots(), "sessions")
    }
}

fn put(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn window(root: &Path, pid: u32, shown: &str, started: u64) {
    let v = json!({ "pid": pid, "sessionId": format!("sid-{shown}"), "name": shown, "cwd": "/w/p", "kind": "interactive", "entrypoint": "cli", "status": "waiting", "waitingFor": shown, "startedAt": started });
    put(&root.join("sessions").join(format!("{pid}.json")), &v.to_string());
}

fn transcript(root: &Path, sid: &str, title: &str) -> PathBuf {
    let p = root.join("projects").join("-w-p").join(format!("{sid}.jsonl"));
    put(&p, &format!("{{\"type\":\"user\",\"cwd\":\"/w/p\"}}\n{{\"type\":\"custom-title\",\"customTitle\":\"{title}\",\"sessionId\":\"{sid}\"}}\n"));
    p
}

fn names(dirs: &Dirs) -> Option<Vec<String>> {
    crate::bridge::roster::read_sessions(dirs, |_| true, 0, "").map(|l| l.into_iter().map(|w| w.name).collect())
}

#[test]
fn 要讀的資料夾_環境變數列的在前_家目錄那兩個一定在() {
    let f = Fake::new();
    let (def, xdg) = (f.default_root(), f.home.join(".config").join("claude"));
    assert_eq!(roots_from(None, &f.home), vec![def.clone(), xdg.clone()]);
    assert_eq!(roots_from(Some(OsStr::new("")), &f.home), vec![def.clone(), xdg.clone()]);
    assert_eq!(f.roots(), vec![f.custom.clone(), def.clone(), xdg.clone()]);
    // 逗號多個、前後空白、空項、重複、相對路徑
    let second = f.home.join("second");
    let list = format!(" {} , {},, 相對/路徑 ,{} ", f.custom.display(), second.display(), def.display());
    assert_eq!(roots_from(Some(OsStr::new(&list)), &f.home), vec![f.custom.clone(), second, def, xdg]);
    // 沒有家目錄就不拼出相對路徑
    assert_eq!(roots_from(None, Path::new("")), Vec::<PathBuf>::new());
}

#[cfg(unix)]
#[test]
fn 要讀的資料夾_指到同一個地方的連結只算一次() {
    let f = Fake::new();
    std::fs::create_dir_all(f.default_root()).unwrap();
    std::os::unix::fs::symlink(f.default_root(), &f.custom).unwrap();
    assert_eq!(f.roots(), vec![f.custom.clone(), f.home.join(".config").join("claude")]);
}

#[test]
fn 名單_自訂資料夾與預設資料夾的視窗都在() {
    let f = Fake::new();
    window(&f.custom, 11, "甲", 1);
    window(&f.default_root(), 22, "乙", 1);
    assert_eq!(names(&f.sessions()), Some(vec!["乙".to_string(), "甲".to_string()]));
    assert_eq!(crate::launch::console::read_sessions(f.sessions()).len(), 2);
}

#[test]
fn 名單_同一個程序編號兩邊都有檔_只出較新的那一列() {
    for (custom_started, default_started, want) in [(200, 100, "自訂"), (100, 200, "預設")] {
        let f = Fake::new();
        window(&f.custom, 33, "自訂", custom_started);
        window(&f.default_root(), 33, "預設", default_started);
        assert_eq!(names(&f.sessions()), Some(vec![want.to_string()]));
        let raw = crate::launch::console::read_sessions(f.sessions());
        assert_eq!((raw.len(), raw[0]["name"].as_str()), (1, Some(want)));
        // 等待中的原因跟著同一筆走
        assert_eq!(crate::bridge::roster::read_session_wait(f.sessions(), 33).unwrap().waiting_for.as_deref(), Some(want));
        let one = record_of(&f.sessions(), 33, |_| true).unwrap();
        assert_eq!(one.value["name"], want);
    }
}

/// 弄成「存在卻讀不開」：資料夾搬開、原地放一個同名的檔（用權限弄的話，以 root 跑測試會失效）
fn break_dir(dir: &Path) {
    if dir.exists() {
        std::fs::rename(dir, dir.with_extension("away")).unwrap();
    }
    put(dir, "x");
}

fn mend_dir(dir: &Path) {
    std::fs::remove_file(dir).unwrap();
    let away = dir.with_extension("away");
    if away.exists() {
        std::fs::rename(away, dir).unwrap();
    }
}

#[test]
fn 名單_一個資料夾讀不開_另一邊照常更新_那邊原有的列保留_恢復後照現況() {
    let f = Fake::new();
    window(&f.custom, 11, "甲", 1);
    window(&f.default_root(), 22, "乙", 1);
    assert_eq!(names(&f.sessions()), Some(vec!["乙".to_string(), "甲".to_string()]));
    break_dir(&f.custom.join("sessions"));
    window(&f.default_root(), 33, "丙", 1);
    std::fs::remove_file(f.default_root().join("sessions/22.json")).unwrap();
    assert_eq!(names(&f.sessions()), Some(vec!["丙".to_string(), "甲".to_string()]));
    assert_eq!(records(&f.sessions()).1, Coverage::Partial);
    assert!(!complete(&f.sessions()));
    // 等待中的原因也沿用；沿用的帶記號
    assert_eq!(crate::bridge::roster::read_session_wait(f.sessions(), 11).unwrap().waiting_for.as_deref(), Some("甲"));
    let raw = crate::launch::console::read_sessions(f.sessions());
    let marked: Vec<_> = raw.iter().filter(|v| v.get(STALE).is_some()).map(|v| v["name"].as_str().unwrap()).collect();
    assert_eq!(marked, vec!["甲"]);
    // 沿用的記錄不能拿來關或重開視窗
    #[cfg(target_os = "linux")]
    assert_eq!(crate::launch::switch::resolve(&crate::launch::switch::RealOs, f.sessions(), 11, Some("sid-甲")).err().as_deref(), Some("暫時讀不到這個視窗的資料（持續如此請到那台電腦檢查）"));
    // 沿用的視窗其實結束了：判活濾掉
    let alive = crate::bridge::roster::read_sessions(f.sessions(), |p| p != 11, 0, "").unwrap();
    assert_eq!(alive.iter().map(|w| w.name.as_str()).collect::<Vec<_>>(), vec!["丙"]);
    mend_dir(&f.custom.join("sessions"));
    std::fs::remove_file(f.custom.join("sessions/11.json")).unwrap();
    assert_eq!(names(&f.sessions()), Some(vec!["丙".to_string()]));
    assert!(complete(&f.sessions()));
}

#[test]
fn 名單_剛啟動就有一個讀不開_讀得開的照出_全都不知道才是none() {
    let f = Fake::new();
    window(&f.default_root(), 22, "乙", 1);
    break_dir(&f.custom.join("sessions"));
    assert_eq!(names(&f.sessions()), Some(vec!["乙".to_string()]));
    // 讀得開的那邊視窗都關了：名單要跟著變空，不能一直停在舊的
    std::fs::remove_file(f.default_root().join("sessions/22.json")).unwrap();
    assert_eq!(names(&f.sessions()), Some(vec![]));
    // 唯一有東西的那個讀不開、其他不存在：不知道
    let g = Fake::new();
    break_dir(&g.default_root().join("sessions"));
    assert_eq!(names(&g.sessions()), None);
}

#[test]
fn 名單_同一個程序編號_沿用的舊記錄輸給較新或一樣新的現況() {
    let f = Fake::new();
    window(&f.custom, 44, "舊", 100);
    assert_eq!(names(&f.sessions()), Some(vec!["舊".to_string()]));
    break_dir(&f.custom.join("sessions"));
    window(&f.default_root(), 44, "新", 100);
    assert_eq!(names(&f.sessions()), Some(vec!["新".to_string()]));
}

#[test]
fn 名單_沿用的列_程序編號換給別的程序就不沿用() {
    let f = Fake::new();
    // 記錄寫的開始時間比這個程序的建立時間早得多
    let me = std::process::id();
    window(&f.custom, me, "舊人", 1_000_000_000_000);
    assert_eq!(names(&f.sessions()), Some(vec!["舊人".to_string()]));
    break_dir(&f.custom.join("sessions"));
    window(&f.default_root(), 22, "乙", 1);
    assert_eq!(names(&f.sessions()), Some(vec!["乙".to_string()]));
}

#[test]
fn 喚醒前_對話可能開在讀不開的那邊才擋() {
    let f = Fake::new();
    transcript(&f.default_root(), "sid-here", "甲");
    transcript(&f.custom, "sid-there", "乙");
    window(&f.default_root(), 22, "x", 1);
    window(&f.custom, 11, "y", 1);
    assert!(!may_be_open_unseen(&f.sessions(), "sid-there"));
    break_dir(&f.custom.join("sessions"));
    assert!(may_be_open_unseen(&f.sessions(), "sid-there"));
    assert!(!may_be_open_unseen(&f.sessions(), "sid-here"));
}

#[test]
fn 對話檔_在哪個設定資料夾都找得到_接回用對話現名() {
    for in_custom in [true, false] {
        let f = Fake::new();
        let root = if in_custom { f.custom.clone() } else { f.default_root() };
        let path = transcript(&root, "sid-1", "現名");
        let projects = under(&f.roots(), "projects");
        assert_eq!(crate::bridge::partner_ops::find_transcript(&projects, "sid-1"), Some((path.clone(), "/w/p".to_string())), "{in_custom}");
        #[cfg(feature = "gui")] // 用量只在有畫面版
        assert_eq!(crate::bridge::usage_totals::transcript_in(&f.roots(), "sid-1"), Some(path), "{in_custom}");
        let rn = crate::launch::resume_name::resume_name(&projects, "sid-1", Some("/w/p"), "存檔名");
        assert_eq!((rn.name.as_str(), rn.pass_n), ("現名", false), "{in_custom}");
    }
}

/// 弄成「這一個檔讀不開」：原地放同名的資料夾（不靠權限，以 root 跑也一樣；非 unix 也讀不開）
fn break_file(path: &Path) {
    let _ = std::fs::remove_file(path);
    std::fs::create_dir_all(path).unwrap();
}

/// 沒有任何程序會用到的編號
const DEAD: u32 = u32::MAX - 1;

#[test]
fn 讀不開的檔_沒讀到過_略過_名單完整_喚醒不擋() {
    let f = Fake::new();
    window(&f.default_root(), 22, "乙", 1);
    transcript(&f.default_root(), "sid-a", "甲");
    // 一個是執行中的程序（自己）、一個沒有主人
    for pid in [std::process::id(), DEAD] {
        break_file(&f.default_root().join("sessions").join(format!("{pid}.json")));
        assert!(record_of(&f.sessions(), pid, |_| true).is_none());
    }
    assert_eq!(names(&f.sessions()), Some(vec!["乙".to_string()]));
    assert_eq!(records(&f.sessions()).1, Coverage::Complete);
    assert!(!may_be_open_unseen(&f.sessions(), "sid-a"));
    assert!(!may_be_open_unseen(&f.sessions(), "sid-nowhere"));
}

#[test]
fn 讀不開的檔_讀到過_沿用並標舊_名單完整_喚醒不擋_不能拿來關() {
    let f = Fake::new();
    window(&f.default_root(), 11, "甲", 1);
    window(&f.default_root(), 22, "乙", 1);
    assert_eq!(names(&f.sessions()).unwrap().len(), 2);
    break_file(&f.default_root().join("sessions/11.json"));
    // 連讀兩次：沿用的內容不能讀一次就丟
    for _ in 0..2 {
        assert_eq!(names(&f.sessions()), Some(vec!["乙".to_string(), "甲".to_string()]));
    }
    assert_eq!(records(&f.sessions()).1, Coverage::Complete);
    assert!(!may_be_open_unseen(&f.sessions(), "sid-甲"));
    assert!(record_of(&f.sessions(), 11, |_| true).unwrap().value.get(STALE).is_some());
    #[cfg(target_os = "linux")]
    assert_eq!(crate::launch::switch::resolve(&crate::launch::switch::RealOs, f.sessions(), 11, Some("sid-甲")).err().as_deref(), Some("暫時讀不到這個視窗的資料（持續如此請到那台電腦檢查）"));
}

/// 資料夾列得出檔名、卻進不去：什麼都不知道，不能當成沒有視窗
#[cfg(unix)]
#[test]
fn 資料夾少了進入權限_仍算什麼都不知道() {
    use std::os::unix::fs::PermissionsExt;
    let f = Fake::new();
    let dir = f.default_root().join("sessions");
    window(&f.default_root(), std::process::id(), "甲", 1);
    transcript(&f.default_root(), "sid-old", "舊");
    let mode = |m| std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(m)).unwrap();
    mode(0o600);
    // root 不受權限限制，這個情境做不出來
    if std::fs::metadata(dir.join(format!("{}.json", std::process::id()))).is_err() {
        assert_eq!(records(&f.sessions()).1, Coverage::Nothing);
        assert!(may_be_open_unseen(&f.sessions(), "sid-old"));
    }
    mode(0o700);
}

/// 走本機接回的正式入口。家目錄換成假的；對話編號先登記成「正在開」，擋被拿掉時停在那一關，不會真的開窗
#[test]
fn 本機接回_對話可能開在讀不開的那邊_不開第二個視窗() {
    use crate::claude_accounts::TEST_HOME;
    use crate::launch::{config::LaunchConfig, opening, profiles};
    const SID: &str = "30610000-0000-4000-8000-000000000001";
    let f = Fake::new();
    let work = f.home.join("work");
    std::fs::create_dir_all(&work).unwrap();
    transcript(&f.default_root(), SID, "T-甲");
    let profile = profiles::Profile { label: "Claude".into(), command: "claude".into(), args: Vec::new(), engine: "claude".into(), mode: profiles::LaunchMode::Window, disabled: false, disabled_reason: String::new() };
    let cwd = work.to_string_lossy().into_owned();
    let config = LaunchConfig { profiles: [("claude".to_string(), profile)].into_iter().collect(), cwd_allow: vec![crate::launch::config::canonical_launch_cwd(&cwd).unwrap()], max_per_hour: 6 };
    TEST_HOME.with(|h| *h.borrow_mut() = Some(f.home.clone()));
    assert!(opening::claim(SID, opening::Opener::SessionOnly));
    let resume = || crate::launch::local::start_resumed_window(&config, &f.home, None, "T-甲", &cwd, SID, &[], false);
    break_dir(&f.default_root().join("sessions"));
    let refused = resume();
    // 讀得開了就走過這一關，停在「正在開」
    mend_dir(&f.default_root().join("sessions"));
    let passed = resume();
    opening::release(SID, opening::Opener::SessionOnly);
    TEST_HOME.with(|h| *h.borrow_mut() = None);
    assert_eq!(refused.unwrap_err(), UNSEEN_REFUSAL);
    assert_eq!(passed.unwrap_err(), opening::BUSY);
}

#[cfg(unix)]
#[test]
fn 記錄_資料夾是指向資料夾的連結_檔被刪不沿用舊記錄() {
    let f = Fake::new();
    let real = f.custom.join("real_sessions");
    window(&f.custom, 11, "甲", 1);
    std::fs::rename(f.custom.join("sessions"), &real).unwrap();
    std::os::unix::fs::symlink(&real, f.custom.join("sessions")).unwrap();
    assert_eq!(names(&f.sessions()), Some(vec!["甲".to_string()]));
    std::fs::remove_file(real.join("11.json")).unwrap();
    assert!(record_of(&f.sessions(), 11, |_| true).is_none());
}

#[test]
fn _8046_登入檔在那之後更新過才算重新登入_兩個設定資料夾都看() {
    let f = Fake::new();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
    assert!(!signed_in(&f.roots(), 0), "沒有登入檔");
    put(&f.default_root().join(".credentials.json"), "{}");
    assert!(signed_in(&f.roots(), now - 60_000));
    assert!(!signed_in(&f.roots(), now + 60_000), "登入檔比較舊");
    std::fs::remove_file(f.default_root().join(".credentials.json")).unwrap();
    put(&f.custom.join(".credentials.json"), "{}");
    assert!(signed_in(&f.roots(), now - 60_000));
}
