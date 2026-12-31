use super::*;
use crate::nowin::NoWindow;
use std::fs;
use std::path::Path;

const MARK: &str = "SECRET_MARKER_123";
/// btime 1800000000＋starttime 12345 刻度（123 秒）＝ 2027-01-15 08:02:03 UTC
const START_TEXT: &str = "01-15 08:02";

fn base(root: &Path) {
    fs::write(root.join("stat"), "cpu  1 2 3\nbtime 1800000000\nprocesses 9\n").unwrap();
}

/// 建一個假程序；cmdline 為 None 就不建檔（用來證明沒去讀）
fn proc_dir(root: &Path, pid: u32, ppid: u32, comm: &str, cmdline: Option<&[u8]>) {
    let d = root.join(pid.to_string());
    fs::create_dir_all(&d).unwrap();
    fs::write(d.join("comm"), format!("{comm}\n")).unwrap();
    fs::write(d.join("stat"), format!("{pid} ({comm}) S {ppid} 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 12345 0 0")).unwrap();
    if let Some(c) = cmdline {
        fs::write(d.join("cmdline"), c).unwrap();
    }
}

fn cmd(parts: &[&str]) -> Vec<u8> {
    let mut v = vec![];
    for p in parts {
        v.extend_from_slice(p.as_bytes());
        v.push(0);
    }
    v
}

fn names(root: &Path, self_pid: u32) -> Vec<String> {
    scan(&imp::table_at(root), self_pid).iter().map(|a| a.name()).collect()
}

#[test]
fn 只認同一個使用者的程序_別人的不上名單() {
    use std::os::unix::fs::MetadataExt;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    base(root);
    for (pid, comm) in [(10, "claude"), (11, "pi"), (12, "codex"), (13, "node")] {
        proc_dir(root, pid, 1, comm, Some(&cmd(&["node", "/x/node_modules/@openai/codex/bin/codex.js"])));
    }
    let me = fs::metadata(root.join("10")).unwrap().uid();
    assert_eq!(scan(&imp::table_owned(root, Some(me)), 999).len(), 4);
    // 不是自己的 uid：程序還在表裡（親子關係要用），但不會被認成代理
    let other = imp::table_owned(root, Some(me.wrapping_add(1)));
    assert_eq!(other.len(), 4);
    assert!(other.iter().all(|p| p.exe.is_empty() && !p.light), "{other:?}");
    assert!(scan(&other, 999).is_empty());
}

#[test]
fn 行程名是引擎名就直接認定_不讀命令列() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    base(root);
    // 全部沒有 cmdline 檔：若去讀就會讀不到，仍要認得
    for (pid, comm) in [(10, "claude"), (11, "codex"), (12, "pi"), (13, "agy"), (14, "gemini"), (15, "grok"), (16, "bash")] {
        proc_dir(root, pid, 1, comm, None);
    }
    let r = scan(&imp::table_at(root), 999);
    let n: Vec<String> = r.iter().map(|a| a.name()).collect();
    assert_eq!(n, vec!["claude #10", "codex #11", "gemini #13", "gemini #14", "grok #15", "pi #12"]);
    for a in &r {
        assert_eq!((a.model.clone(), a.label.clone(), a.background, a.place_unknown), (None, None, false, true));
        let d = a.detail.clone().unwrap();
        assert!(d.starts_with("偵測到，未接管"), "{d}");
        assert!(d.contains(START_TEXT), "{d}");
        assert!(d.chars().count() <= 80);
        let j = a.to_json();
        assert_eq!(j["kind"], json!("process"));
        assert_eq!(j["receivable"], json!(false));
        assert!(j.get("model").is_none());
    }
}

#[test]
fn node_與_bun_只看腳本路徑_認得各引擎_其餘不認() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    base(root);
    proc_dir(root, 20, 1, "node", Some(&cmd(&["node", "/usr/lib/node_modules/@openai/codex/bin/codex.js", "exec", "--api-key", MARK])));
    proc_dir(root, 21, 1, "node", Some(&cmd(&["/usr/bin/node", "/usr/lib/node_modules/@google/gemini-cli/bundle/gemini.js", "--model", MARK])));
    proc_dir(root, 22, 1, "bun", Some(&cmd(&["bun", "/home/u/.npm/pi-coding-agent/dist/cli.js", "--api-key", MARK])));
    proc_dir(root, 23, 1, "node", Some(&cmd(&["node", "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js", "-p", MARK])));
    proc_dir(root, 24, 1, "node", Some(&cmd(&["node", "/srv/app/server.js", "--secret", MARK])));
    proc_dir(root, 25, 1, "node", Some(&cmd(&["node", "-e", "require('/x/@openai/codex/y')", MARK])));
    proc_dir(root, 26, 1, "node", Some(&cmd(&["node"])));
    proc_dir(root, 27, 1, "python3", Some(&cmd(&["python3", "/x/tool/a.py"])));
    assert_eq!(names(root, 999), vec!["claude #23", "codex #20", "gemini #21", "pi #22"]);
}

#[test]
fn 命令列的特徵字串不會出現在任何輸出() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    base(root);
    proc_dir(root, 30, 1, "node", Some(&cmd(&["node", "/usr/lib/node_modules/@openai/codex/bin/codex.js", "--api-key", MARK, "--model", MARK])));
    proc_dir(root, 31, 1, "codex", Some(&cmd(&["codex", "--api-key", MARK])));
    proc_dir(root, 32, 1, "node", Some(&cmd(&["node", "-e", MARK])));
    let table = imp::table_at(root);
    assert!(!format!("{table:?}").contains(MARK), "ProcInfo");
    let agents = scan(&table, 999);
    assert_eq!(agents.len(), 2);
    assert!(!format!("{agents:?}").contains(MARK), "ProcAgent");
    for a in &agents {
        assert!(!a.name().contains(MARK));
        assert!(!a.to_json().to_string().contains(MARK), "to_json");
    }
    assert!(table.iter().all(|t| t.cmdline.is_empty()), "命令列一律不留在 ProcInfo");
}

#[test]
fn 超過前綴長度的內容不影響結果_也不出現() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    base(root);
    let mut raw = cmd(&["node", "/usr/lib/node_modules/@google/gemini-cli/bundle/gemini.js"]);
    raw.resize(raw.len() + 600, b'A');
    raw.extend_from_slice(MARK.as_bytes());
    proc_dir(root, 40, 1, "node", Some(&raw));
    let table = imp::table_at(root);
    assert_eq!(scan(&table, 999).iter().map(|a| a.name()).collect::<Vec<_>>(), vec!["gemini #40"]);
    assert!(!format!("{table:?}").contains(MARK));
}

#[test]
fn 命令列讀不到時其他照常() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    base(root);
    proc_dir(root, 50, 1, "node", None);
    proc_dir(root, 51, 1, "node", None);
    fs::create_dir_all(root.join("51").join("cmdline")).unwrap(); // 是資料夾：開得起來但讀不了
    proc_dir(root, 52, 1, "codex", None);
    assert_eq!(names(root, 999), vec!["codex #52"]);
}

#[test]
fn 非數字目錄_環境變數_壞掉的_stat_都不影響() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    base(root);
    // 非數字目錄（self、net、1a）就算裡面長得像程序也不算
    for name in ["self", "net", "1a"] {
        let d = root.join(name);
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("comm"), "claude\n").unwrap();
        fs::write(d.join("stat"), "1 (claude) S 1 2 3").unwrap();
    }
    // 環境變數裡有特徵字串：不讀，所以不會出現
    proc_dir(root, 70, 1, "pi", None);
    fs::write(root.join("70").join("environ"), format!("API_KEY={MARK}\0")).unwrap();
    // stat 不存在、或括號後面沒有 ppid：跳過，不中斷其他
    fs::create_dir_all(root.join("71")).unwrap();
    fs::write(root.join("71").join("comm"), "codex\n").unwrap();
    proc_dir(root, 72, 1, "grok", None);
    fs::write(root.join("72").join("stat"), "72 (grok").unwrap();
    proc_dir(root, 73, 1, "codex", None);
    let table = imp::table_at(root);
    assert!(!format!("{table:?}").contains(MARK));
    let agents = scan(&table, 999);
    assert_eq!(agents.iter().map(|a| a.name()).collect::<Vec<_>>(), vec!["codex #73", "pi #70"]);
    assert!(!format!("{agents:?}").contains(MARK));
}

#[test]
fn 排除橋自己與後代_同引擎父子不重複() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    base(root);
    proc_dir(root, 60, 1, "asn-bridge", None);
    proc_dir(root, 61, 60, "claude", None); // 橋開的
    proc_dir(root, 62, 61, "codex", None); // 橋後代的後代
    proc_dir(root, 63, 1, "pi", None);
    proc_dir(root, 64, 63, "node", Some(&cmd(&["node", "/a/pi-coding-agent/cli.js"]))); // pi 的包裝子程序
    proc_dir(root, 65, 1, "grok", None);
    assert_eq!(names(root, 60), vec!["grok #65", "pi #63"]);
    proc_dir(root, 66, 60, "asn-bridge", None);
    assert_eq!(names(root, 66), vec!["claude #61", "codex #62", "grok #65", "pi #63"], "換個自己，原本的後代就不再被排除");
}

#[test]
fn 上限_五十() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    base(root);
    for pid in 100..160 {
        proc_dir(root, pid, 1, "pi", None);
    }
    assert_eq!(scan(&imp::table_at(root), 999).len(), MAX_AGENTS);
}

#[test]
fn 程序消失下一輪就不見() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    base(root);
    proc_dir(root, 70, 1, "claude", None);
    proc_dir(root, 71, 1, "codex", None);
    assert_eq!(names(root, 999), vec!["claude #70", "codex #71"]);
    fs::remove_dir_all(root.join("70")).unwrap();
    assert_eq!(names(root, 999), vec!["codex #71"]);
}

#[test]
fn 讀不到開機時間仍列出_只是不帶啟動時間() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    proc_dir(root, 80, 1, "pi", None); // 沒有 root/stat
    let r = scan(&imp::table_at(root), 999);
    assert_eq!(r.len(), 1);
    assert_eq!(r[0].detail.as_deref(), Some("偵測到，未接管"));
}

#[test]
fn 啟動時間格式() {
    assert_eq!(fmt_utc(1_800_000_123), "01-15 08:02");
    assert_eq!(fmt_utc(0), "01-01 00:00");
    assert_eq!(fmt_utc(951_782_400 + 59 * 60 + 3600 * 23), "02-29 23:59");
}

#[test]
fn _7677_已經結束只等收掉的程序不上名單() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    base(root);
    for pid in [10, 11, 12] {
        proc_dir(root, pid, 1, "claude", None);
    }
    for (pid, state) in [(11, "Z"), (12, "X")] {
        let f = root.join(pid.to_string()).join("stat");
        fs::write(&f, fs::read_to_string(&f).unwrap().replace(") S ", &format!(") {state} "))).unwrap();
    }
    assert_eq!(names(root, 999), vec!["claude #10"]);
}

#[test]
fn _7677_已經結束只等收掉的程序不算活著() {
    let mut child = std::process::Command::new("true").no_window().spawn().unwrap();
    let pid = child.id();
    let t0 = std::time::Instant::now();
    while crate::heartbeat::pid_alive(pid) && t0.elapsed() < std::time::Duration::from_secs(10) {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(Path::new(&format!("/proc/{pid}")).exists());
    assert!(!crate::heartbeat::pid_alive(pid));
    assert!(crate::heartbeat::pid_alive(std::process::id()));
    child.wait().unwrap();
}

#[test]
fn _1918_新版_node_的主執行緒名字也認得出跑的是哪一家() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    base(root);
    proc_dir(root, 90, 1, "MainThread", Some(&cmd(&["node", "/home/me/.npm-global/bin/dsh", "web"])));
    proc_dir(root, 91, 1, "MainThread", Some(&cmd(&["node", "/usr/lib/node_modules/@deepseek-ai/dsh/lib/bin.js", "headless", "x"])));
    proc_dir(root, 92, 1, "MainThread", Some(&cmd(&["node", "/srv/app/server.js"])));
    proc_dir(root, 93, 1, "dsh", None);
    proc_dir(root, 94, 1, "node", Some(&cmd(&["node", "/usr/lib/node_modules/@minimax-ai/code/cli.js"])));
    assert_eq!(names(root, 999), vec!["deepseek #90", "deepseek #91", "deepseek #93", "minimax #94"]);
}

#[test]
fn _1918_node_26_的主執行緒名字和改過名的_mcode_都認得() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    base(root);
    proc_dir(root, 90, 1, "node-MainThread", Some(&cmd(&["node", "/home/me/.npm-global/bin/dsh", "web"])));
    proc_dir(root, 91, 1, "node-MainThread", Some(&cmd(&["node", "/usr/lib/node_modules/@google/gemini-cli/dist/index.js"])));
    proc_dir(root, 92, 1, "node-MainThread", Some(&cmd(&["node", "/srv/app/server.js"])));
    proc_dir(root, 93, 1, "minimax-code", Some(&cmd(&["minimax-code"])));
    assert_eq!(names(root, 999), vec!["deepseek #90", "gemini #91", "minimax #93"]);
}
