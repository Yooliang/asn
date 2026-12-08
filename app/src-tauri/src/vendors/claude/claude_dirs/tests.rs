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

#[test]
fn 名單_有一個資料夾存在卻讀不開_整份當不知道() {
    let f = Fake::new();
    window(&f.default_root(), 22, "乙", 1);
    // 該是資料夾的地方是一個檔：讀不開，但不是「不存在」
    put(&f.custom.join("sessions"), "x");
    assert_eq!(names(&f.sessions()), None);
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
