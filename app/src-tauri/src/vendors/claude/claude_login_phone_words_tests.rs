use crate::login_phone::run::{self, run_with};
use crate::login_phone::words::{self, GENERIC_TEXT};
use crate::agent_setup::login::{Ask, Limits, LoginEngine, Phone, Secret};
use crate::agent_setup::proc::{LoginProc, ReadLine, Spawner};
use crate::bridge::core::BridgeLog;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Duration;

const POISON: &str = "EPERM-POISON-123";

#[derive(Clone, Copy, PartialEq, Debug)]
enum Branch {
    SpawnFails,
    SpawnFailsRaw,
    PhoneFails,
    WriteFails,
    ExitNonzero,
    NeverExits,
    CheckFalse,
    CheckErr,
    Busy,
    RoundsExhausted,
    CodeNeverComplete,
}

const BRANCHES: [Branch; 11] = [
    Branch::SpawnFails,
    Branch::SpawnFailsRaw,
    Branch::PhoneFails,
    Branch::WriteFails,
    Branch::ExitNonzero,
    Branch::NeverExits,
    Branch::CheckFalse,
    Branch::CheckErr,
    Branch::Busy,
    Branch::RoundsExhausted,
    Branch::CodeNeverComplete,
];

struct Eng(Branch);

impl LoginEngine for Eng {
    fn exe(&self) -> PathBuf {
        PathBuf::from("/bin/claude-fake")
    }
    fn args(&self) -> Vec<&'static str> {
        vec![]
    }
    fn find_url(&self, line: &str) -> Option<String> {
        line.starts_with("https://").then(|| line.to_string())
    }
    fn invalid_code_hint(&self, line: &str) -> bool {
        line.contains("invalid") && self.0 == Branch::RoundsExhausted
    }
    fn incomplete_code_hint(&self, line: &str) -> Option<&'static str> {
        (line.contains("incomplete") && self.0 == Branch::CodeNeverComplete).then_some("incomplete")
    }
    fn check_login(&self) -> Result<bool, String> {
        match self.0 {
            Branch::CheckFalse => Ok(false),
            Branch::CheckErr => Err(format!("check failed: {POISON} exit code 77")),
            _ => Ok(true),
        }
    }
}

struct Proc {
    branch: Branch,
    sent: bool,
}

impl LoginProc for Proc {
    fn read_line(&mut self, _t: Duration) -> ReadLine {
        if !self.sent {
            self.sent = true;
            return ReadLine::Line("https://claude.com/cai/oauth/authorize?x=1".to_string());
        }
        match (self.branch, self.sent) {
            (Branch::RoundsExhausted, true) => ReadLine::Line("invalid code".to_string()),
            (Branch::CodeNeverComplete, true) => ReadLine::Line("incomplete code".to_string()),
            _ => ReadLine::Timeout,
        }
    }
    fn write_stdin(&mut self, _d: &[u8]) -> Result<(), String> {
        if self.branch == Branch::WriteFails {
            Err(format!("write: {POISON}"))
        } else {
            Ok(())
        }
    }
    fn wait(&mut self, _t: Duration) -> Option<i32> {
        match self.branch {
            Branch::ExitNonzero | Branch::RoundsExhausted => Some(1),
            Branch::NeverExits => None,
            _ => Some(0),
        }
    }
    fn kill_tree(&mut self) {}
}

struct Sp(Branch);

impl Spawner for Sp {
    fn spawn(&self, _e: &Path, _a: &[&str]) -> Result<Box<dyn LoginProc>, String> {
        match self.0 {
            Branch::SpawnFails => Err(format!("無法啟動登入程序：{POISON} (os error 1)")),
            Branch::SpawnFailsRaw => Err(format!("{POISON} 結束碼 9")),
            b => Ok(Box::new(Proc { branch: b, sent: false })),
        }
    }
}

struct Ph(Branch);

impl Phone for Ph {
    fn ask_code(&self, _u: &str, _w: Duration) -> Ask {
        match self.0 {
            Branch::PhoneFails => Ask::Failed(format!("relay said {POISON}")),
            _ => Ask::Code(Secret::new("CODE-x#y".to_string())),
        }
    }
    fn ask_code_again(&self, _u: &str, _w: Duration) -> Ask {
        self.ask_code(_u, _w)
    }
}

fn limits() -> Limits {
    Limits { total: Duration::from_secs(30), poll: Duration::from_millis(1), url_polls: 50, exit_wait: Duration::from_millis(5), rounds: 1 }
}

fn go(b: Branch) -> (bool, String, String) {
    let dir = tempfile::tempdir().unwrap();
    let log = BridgeLog::new(Some(dir.path().join("bridge.log")));
    let busy = AtomicBool::new(b == Branch::Busy);
    let (ok, detail) = run_with(&busy, &Eng(b), &Sp(b), &Ph(b), &limits(), &log);
    let text = std::fs::read_to_string(dir.path().join("bridge.log")).unwrap_or_default();
    (ok, detail, text)
}

fn assert_plain(what: &str, detail: &str) {
    for bad in ["結束碼", "exit", "code ", "登入", "POISON", "os error", "EPERM", "{e}"] {
        assert!(!detail.contains(bad), "{what}: 含 {bad}：{detail}");
    }
    let chars: Vec<char> = detail.chars().collect();
    for (i, c) in chars.iter().enumerate() {
        if *c == '碼' {
            assert!(!chars.get(i + 1).is_some_and(|n| n.is_ascii_digit() || *n == ' ' && chars.get(i + 2).is_some_and(|m| m.is_ascii_digit())), "{what}: 碼後面接數字：{detail}");
        }
    }
    assert!(!detail.is_empty() && detail.chars().any(|c| c == '按' || c == '請'), "{what}: 沒有使用者能做的事：{detail}");
}

#[test]
fn 每個失敗分支回手機的句子都沒有系統原文_結束碼_登入字樣() {
    for b in BRANCHES {
        let (ok, detail, _) = go(b);
        assert!(!ok, "{b:?}");
        assert_plain(&format!("{b:?}"), &detail);
    }
}

#[test]
fn 系統原文只進記錄_不進手機() {
    for b in [Branch::SpawnFails, Branch::SpawnFailsRaw, Branch::PhoneFails, Branch::CheckErr] {
        let (_, detail, log) = go(b);
        assert!(!detail.contains(POISON), "{b:?}: {detail}");
        assert!(log.contains(POISON), "{b:?}: 記錄裡要有原文：{log}");
    }
}

#[test]
fn 每個分支對到固定的授權句子() {
    let want = [
        (Branch::SpawnFails, words::START_FAILED_TEXT),
        (Branch::SpawnFailsRaw, GENERIC_TEXT),
        (Branch::PhoneFails, GENERIC_TEXT),
        (Branch::WriteFails, words::HANDOFF_FAILED_TEXT),
        (Branch::ExitNonzero, words::REFUSED_TEXT),
        (Branch::NeverExits, words::NOT_FINISHED_TEXT),
        (Branch::CheckFalse, words::NOT_CONFIRMED_TEXT),
        (Branch::CheckErr, GENERIC_TEXT),
        (Branch::Busy, words::BUSY_TEXT),
        (Branch::RoundsExhausted, words::CODE_REJECTED_TEXT),
        (Branch::CodeNeverComplete, words::CODE_INCOMPLETE_TEXT),
    ];
    for (b, text) in want {
        assert_eq!(go(b).1, text, "{b:?}");
    }
}

#[test]
fn 本機自己的固定句子原樣通過_沒登記的原文一律變通用句() {
    for t in words::OWN {
        assert_eq!(words::for_failure(t), *t);
    }
    assert_eq!(words::for_failure(&format!("等不到指令結束：{POISON}")), GENERIC_TEXT);
    assert_eq!(words::for_failure(""), GENERIC_TEXT);
    assert_eq!(words::for_failure(crate::agent_setup::login::NOT_DONE), words::REFUSED_TEXT);
    assert_eq!(words::for_failure(crate::agent_setup::claude_login::NO_NETWORK), words::NO_NETWORK_TEXT, "不叫人重貼授權碼");
    assert_eq!(words::for_failure(crate::agent_setup::claude_login::SERVICE_BUSY), words::SERVICE_BUSY_TEXT);
}

#[test]
fn 所有固定句子都是白話_沒有登入_沒有數字碼_每句有能做的事() {
    let mut all: Vec<&str> = vec![words::GENERIC_TEXT, words::INTERRUPTED_TEXT, run::WRONG_HOME_TEXT, run::KEEP_FAILED_TEXT];
    all.extend(words::SHARED.iter().map(|(_, t)| *t));
    all.extend(words::OWN);
    for t in all {
        assert_plain("const", t);
        assert!(!t.chars().any(|c| c.is_ascii_alphabetic()) || t.contains("Claude") || t.contains("asn-bridge login"), "{t}");
    }
}

#[test]
fn 共用程式現在的失敗字樣都有登記_不會悄悄掉進通用句() {
    let shared = [
        "已經有一個登入在進行，請等它結束",
        "授權碼無效或已過期，重試後仍然失敗",
        "無法啟動登入程序：x",
        "無法把授權碼交給登入程序",
        "登入程序沒有在時限內結束",
        "登入程序結束了，但確認不到已登入",
        crate::agent_setup::login::NOT_DONE,
        crate::agent_setup::claude_login::NO_NETWORK,
        crate::agent_setup::claude_login::SERVICE_BUSY,
        crate::agent_setup::proc::EXE_SWAPPED,
    ];
    for s in shared {
        assert_ne!(words::for_failure(s), GENERIC_TEXT, "{s}");
    }
    let src = include_str!("../../agent_setup/login.rs");
    assert!(src.contains("這次登入停掉了。請重新登入一次"), "共用字改了：登記表要跟著改");
    assert_ne!(words::for_failure("授權碼一直沒有貼完整，這次登入停掉了。請重新登入一次，把登入頁上的授權碼整串複製（中間的 # 也要）"), GENERIC_TEXT);
}

#[test]
fn 節點直接回手機的句子_全都以能做的事結尾_也沒有登入字樣() {
    use crate::login_phone::{agent, binary, verify};
    let pinned = [
        (agent::REPLAYED_TEXT, "這個要求已經處理過了，請在手機按重來"),
        (agent::STORE_FAILED_TEXT, "那台讀不到或記不下處理紀錄，沒有開始授權。請到那台檢查 ASN 資料夾的權限和剩餘空間，再按重來"),
        (agent::KEY_UNREADABLE_TEXT, "那台讀不到設備金鑰，沒有開始授權。請到那台檢查 ASN 資料夾的權限，再按重來"),
        (agent::KNOWN_UNREADABLE_TEXT, "那台讀不到認得的設備紀錄，沒有開始授權。請到那台檢查 ASN 資料夾的權限，再按重來"),
        (agent::REMEMBER_FAILED_TEXT, "那台記不下這支手機，沒有開始授權。請到那台檢查 ASN 資料夾的權限和剩餘空間，再按重來"),
        (verify::BAD_FORMAT, "要求的格式不對，那台沒有開始授權。請按重來；一直不行，請把手機和那台的 ASN 都更新到最新版"),
        (verify::NOT_FOR_ME, "這個要求不是給這台的，那台沒有開始授權。請確認選對了設備，再按重來"),
        (verify::BAD_SIGNATURE, "要求的簽章驗不過，那台沒有開始授權。請按重來；一直不行，請到那台執行 asn-bridge remote pair 重新配對"),
        (binary::NOT_SERVICE, "那台的 Claude Code 不是用那台的服務帳號安裝的，為了安全沒有開始授權。請用那台的服務帳號重新安裝，再按重來"),
        (binary::WRITABLE, "那台的 Claude Code 檔案別人也能改寫，為了安全沒有開始授權。請到那台收緊檔案權限，再按重來"),
        (binary::MISSING, "那台還沒安裝 Claude Code，請先在那台安裝，再按重來"),
    ];
    for (got, want) in pinned {
        assert_eq!(got, want);
    }
    let mut all: Vec<&str> = pinned.iter().map(|(g, _)| *g).collect();
    all.extend([agent::NOT_MANAGED_TEXT, agent::NO_KEY_TEXT, verify::NEED_PAIR, verify::OLD_KEY, binary::SCRIPT_INSTALL, run::GONE_TEXT, crate::device_relay::Refuse::Expired.text()]);
    for t in all {
        assert!(!t.contains("登入") && !t.contains("結束碼"), "{t}");
        let acts = ["請按重來", "，再按重來", "請在手機", "asn-bridge remote", "請先在那台安裝", "請用服務帳號", "請改用官方安裝方式", "請在手機上重新發起", "的「設定 → 安全性」打開"];
        assert!(acts.iter().any(|a| t.contains(a)), "沒有能做的事：{t}");
    }
}
