use super::*;
use crate::launch::switch::Proc;
use serde_json::json;

const SID: &str = "01a19067-d6cf-72d2-8995-c9e714ffa73b";
const NOW: u64 = 1_800_000_000_000;

struct OneProc {
    name: &'static str,
    line: String,
    started: Option<u64>,
}

impl Os for OneProc {
    fn cmdline(&self, _pid: u32) -> Option<String> {
        Some(self.line.clone())
    }
    fn processes(&self) -> Vec<Proc> {
        vec![Proc { pid: 7, ppid: 1, name: self.name.into() }]
    }
    fn alive(&self, pid: u32) -> bool {
        pid == 7
    }
    fn started_ms(&self, _pid: u32) -> Option<u64> {
        self.started
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Ok(())
    }
}

fn os(program: &'static str, line: &str, started: Option<u64>) -> OneProc {
    OneProc { name: program, line: line.into(), started }
}

fn register(home: &Path, at: u64) {
    let dir = super::super::pi::windows_dir(home);
    std::fs::create_dir_all(&dir).unwrap();
    let v = json!({ "v": 1, "engine": "pi", "ext": 5, "sessionId": SID, "name": "小皮", "pid": 7, "cwd": "D:/g", "state": "idle", "at": at });
    std::fs::write(dir.join(format!("{SID}.json")), v.to_string()).unwrap();
}

#[test]
fn _7863_重開機後同一個程序編號被別的程式拿去用_不算那位_pi_還開著() {
    let home = tempfile::tempdir().unwrap();
    register(home.path(), NOW - 60_000);
    assert!(registered(&os("node", "", Some(NOW - 5_000)), home.path(), SID, NOW).is_none(), "程序比最後一次登記晚開：是別的程式");
    assert!(registered(&os("node", "", None), home.path(), SID, NOW).is_none(), "查不到啟動時間：不能當成還開著，不然會沒接回又不通知");
    let w = registered(&os("node", "", Some(NOW - 90_000)), home.path(), SID, NOW).expect("程序比登記早開：是它自己");
    assert_eq!((w.name.as_str(), w.pid), ("小皮", 7));
}

#[test]
fn _7863_正在開的_pi_照命令列帶的對話檔認_別段對話與別種程式不算() {
    let file = "/home/u/.pi/agent/sessions/--w--/2026_01a19067.jsonl";
    let line = format!("node /usr/bin/pi -e ext.ts --approve --session {file}");
    assert!(held_by_process(&os("node", &line, None), file));
    assert!(held_by_process(&os("node.exe", &format!("\"C:\\n\\node.exe\" cli.js \"--session\" \"{file}\""), None), file), "Windows 的命令列有引號");
    assert!(held_by_process(&os("node.exe", r"node cli.js --session C:\Users\U\a.jsonl", None), "c:/users/u/a.jsonl"), "同一個檔，斜線與大小寫寫法不同");
    assert!(!held_by_process(&os("node", &line, None), "/home/u/other.jsonl"));
    assert!(!held_by_process(&os("vim", &line, None), file));
}

#[test]
fn _7863_對話檔要檔名與檔頭的編號都對_不只一份就不猜() {
    let d = tempfile::tempdir().unwrap();
    let put = |folder: &str, stamp: &str, head: &str| {
        let dir = sessions_dir(d.path()).join(folder);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(format!("{stamp}_{SID}.jsonl")), format!("{}\n", json!({ "type": "session", "id": head, "cwd": "/w" }))).unwrap();
    };
    assert_eq!(no_record_reason(d.path(), SID), Some(PI_NO_AGENT_DIR));
    put("--w--", "2026-12-27T01-00-00-000Z", SID);
    let f = find(d.path(), SID).expect("剛好一份");
    assert_eq!((f.session_id.as_str(), f.cwd.as_str()), (SID, "/w"));
    assert_eq!(no_record_reason(d.path(), SID), None);
    assert_eq!(no_record_reason(d.path(), "01a19067-d6cf-72d2-8995-c9e714ffa73c"), Some(PI_NEVER_TALKED));
    put("--x--", "2026-12-27T02-00-00-000Z", SID);
    assert!(find(d.path(), SID).is_none());
}
