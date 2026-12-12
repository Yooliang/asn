#![cfg(unix)]
use super::*;
use crate::launch::switch::{RealOs, Target};
use crate::nowin::NoWindow;
use std::os::unix::fs::symlink;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const SID: &str = "11111111-2222-3333-4444-555555555555";
const STARTED: u64 = 1_760_000_000_123;
const LOOP: &str = "while :; do sleep 1; done";

struct Fx {
    tmp: tempfile::TempDir,
    ops: Arc<PartnerOps>,
    sessions: PathBuf,
    status: PathBuf,
    claude: u32,
    parent: Option<Child>,
    direct: Option<Child>,
}

impl Drop for Fx {
    fn drop(&mut self) {
        unsafe { libc::kill(self.claude as libc::pid_t, libc::SIGKILL) };
        for k in [self.parent.as_mut(), self.direct.as_mut()].into_iter().flatten() {
            let _ = k.kill();
            let _ = k.wait();
        }
    }
}

fn shell_as(dir: &Path, file: &str) -> PathBuf {
    let link = dir.join(file);
    symlink("/bin/sh", &link).unwrap();
    link
}

fn claude_args(link: &Path, model: &[&str]) -> Vec<String> {
    let mut a = vec![link.to_string_lossy().into_owned(), "-c".into(), LOOP.into(), "x".into()];
    a.extend(model.iter().map(|s| s.to_string()));
    a.extend(["--token=SECRET-VALUE-9917".into(), "--append-system-prompt".into(), "密碼是 hunter2".into()]);
    a
}

fn spawn(argv: &[String]) -> Child {
    Command::new(&argv[0]).no_window().args(&argv[1..]).env("FAKE_ENV_SECRET", "ENV-SECRET-4471").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().expect("起子程序")
}

fn wait_cmdline(pid: u32) {
    let t0 = Instant::now();
    let mut last = String::new();
    loop {
        if let Some(line) = RealOs.cmdline(pid) {
            if line.contains(LOOP) {
                return;
            }
            last = line;
        }
        assert!(t0.elapsed() < Duration::from_secs(5), "等了 5 秒，程序 {pid} 的啟動參數還是沒放好；最後讀到的內容：{last:?}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn fx(under_mux: bool, model: &[&str], cwd: &str) -> Fx {
    let tmp = tempfile::tempdir().unwrap();
    let bin = tmp.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let claude_link = shell_as(&bin, "claude");
    let argv = claude_args(&claude_link, model);
    let (parent, direct, claude) = if under_mux {
        let mux = shell_as(&bin, "wezterm-mux-server");
        let mut full = vec![mux.to_string_lossy().into_owned(), "-c".into(), "\"$@\"; true".into(), "mux".into()];
        full.extend(argv);
        let parent = spawn(&full);
        let t0 = Instant::now();
        let pid = loop {
            if let Some(p) = RealOs.processes().into_iter().find(|p| p.ppid == parent.id() && ["claude"].contains(&p.name.as_str())) {
                break p.pid;
            }
            assert!(t0.elapsed() < Duration::from_secs(5), "等不到子程序 claude");
            std::thread::sleep(Duration::from_millis(20));
        };
        wait_cmdline(pid);
        (Some(parent), None, pid)
    } else {
        let child = spawn(&argv);
        let pid = child.id();
        wait_cmdline(pid);
        (None, Some(child), pid)
    };
    let sessions = tmp.path().join("claude").join("sessions");
    let status = tmp.path().join("claude").join("status");
    std::fs::create_dir_all(&sessions).unwrap();
    let rec = json!({ "pid": claude, "sessionId": SID, "name": "無頭機夥伴", "status": "busy", "cwd": cwd, "kind": "interactive", "startedAt": STARTED });
    std::fs::write(sessions.join(format!("{claude}.json")), rec.to_string()).unwrap();
    let relay = Arc::new(Relay::new("http://127.0.0.1:1/".into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let ops = PartnerOps::system(relay, Arc::new(BridgeLog::new(None)), tmp.path().join("data"), tmp.path().join("handoff"), sessions.clone(), status.clone(), tmp.path(), "T-收發室".into(), Arc::new(|| 0));
    Fx { tmp, ops, sessions, status, claude, parent, direct }
}

impl Fx {
    fn target(&self) -> Target {
        switch::resolve(&RealOs, self.sessions.clone(), self.claude, None).expect("真 /proc 上認得出這個 claude")
    }
    fn info(&self) -> Value {
        let res = self.ops.info(&self.target());
        assert_eq!(res.status, "ok", "{}", res.detail);
        res.result.unwrap()
    }
    fn plugin_status(&self, extra: Value) {
        std::fs::create_dir_all(&self.status).unwrap();
        let mut v = json!({ "sessionId": SID, "at": crate::heartbeat::now_ms(), "state": "idle" });
        for (k, x) in extra.as_object().cloned().unwrap_or_default() {
            v[k] = x;
        }
        std::fs::write(self.status.join(format!("{SID}.json")), v.to_string()).unwrap();
    }
}

#[test]
fn _2863_無頭機詳情_真程序的編號_開啟時間_狀態_引擎_都照真資料() {
    let f = fx(false, &["--model", "opus"], "/work/專案");
    let v = f.info();
    assert_eq!(v["pid"], f.claude);
    assert_eq!(v["started_at"], STARTED, "開啟時間照 sessions 檔的 startedAt，不是程序自己的建立時間");
    assert_eq!(v["status"], "busy");
    assert_eq!(v["engine"], "claude");
    assert_eq!(v["cwd"], "/work/專案");
    assert_eq!(v["opened_by"], "user", "沒有登記在終端對照表、祖先也沒有 ASN 的承載殼");
    assert!(v.get("term_state").is_none(), "無頭機沒有終端狀態列：{v}");
    assert!(v.to_string().len() <= RESULT_MAX_BYTES);
}

#[test]
fn _2863_無頭機詳情_模型只取命令列的值_最後一個為準() {
    let f = fx(false, &["--model", "sonnet", "--model", "opus[1m]"], "/work");
    assert_eq!(f.info()["model"], "opus[1m]");
    let g = fx(false, &[], "/work");
    assert!(g.info()["model"].is_null(), "命令列沒寫就不編造");
}

#[test]
fn _2863_無頭機詳情_外殼鏈只有程式名_命令列參數與環境變數都不外露() {
    let f = fx(true, &["--model", "opus"], "/work");
    let v = f.info();
    let chain: Vec<String> = v["shell_chain"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
    assert_eq!(chain.last().map(String::as_str), Some("claude"), "{chain:?}");
    assert!(chain.iter().any(|n| n.starts_with("wezterm-mux-")), "祖先鏈要看得到終端服務：{chain:?}");
    assert!(chain.len() >= 2 && chain.iter().all(|n| !n.is_empty() && n.chars().count() <= 60 && !n.contains("--") && !n.contains('/') && !n.contains('=')), "只列程式名：{chain:?}");
    let text = v.to_string();
    for leak in ["SECRET-VALUE-9917", "ENV-SECRET-4471", "--token", "hunter2", "密碼", "append-system-prompt", LOOP, "FAKE_ENV_SECRET"] {
        assert!(!text.contains(leak), "詳情不該帶出「{leak}」：{text}");
    }
    assert_eq!(v["opened_by"], "user", "掛在終端服務底下、但沒有登記成 ASN 開的窗格，照實說自己開的");
}

#[test]
fn _2863_無頭機詳情_工作資料夾去控制字元並截在三百字() {
    let cwd = format!("/work/\u{1b}[31m紅\n字\t{}", "長".repeat(400));
    let f = fx(false, &[], &cwd);
    let got = f.info()["cwd"].as_str().unwrap().to_string();
    assert!(!got.chars().any(char::is_control), "{got:?}");
    assert_eq!(got.chars().count(), 300);
    assert!(got.starts_with("/work/ [31m紅 字 長長"), "{got}");
}

#[test]
fn _2863_無頭機詳情_沒裝外掛_回報沒裝且沒有上下文用量() {
    let f = fx(false, &["--model", "opus"], "/work");
    let v = f.info();
    assert_eq!(v["mod_installed"], false);
    assert!(v.get("context").is_none(), "拿不到就不帶這欄，由畫面寫明沒有回報：{v}");
    assert_eq!(v["model"], "opus");
}

#[test]
fn _2863_無頭機詳情_外掛有回報但沒有用量_模型以外掛為準_上下文仍不帶() {
    let f = fx(false, &["--model", "opus"], "/work");
    f.plugin_status(json!({ "model": "claude-sonnet-4-5" }));
    let v = f.info();
    assert_eq!(v["mod_installed"], true);
    assert_eq!(v["model"], "claude-sonnet-4-5");
    assert!(v.get("context").is_none(), "{v}");
    std::fs::write(f.status.join(format!("{SID}.json")), "{\"sessionId\": \"").unwrap();
    let v = f.info();
    assert_eq!(v["mod_installed"], false, "狀態檔寫到一半讀不出來，當作沒有外掛，不整個壞掉");
    assert_eq!(v["model"], "opus");
}
