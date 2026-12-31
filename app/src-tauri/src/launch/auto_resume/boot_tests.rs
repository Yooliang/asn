use super::pending::{self, Pending, PENDING_FILE};
use super::tests::{entry, sid};
use super::*;
use crate::bridge::known::{test_id, Known};
use std::cell::{Cell, RefCell};

const BOOT: u64 = 100_000_000_000;
const NOW: u64 = BOOT + 600_000;
const HOUR: u64 = 3_600_000;

fn seed_known(dir: &Path, names: &[&str], saved_boot: u64) {
    let mut k = Known::default();
    for n in names {
        let e = entry(n);
        k.touch(&test_id(n), n, "claude", NOW);
        k.set_facts(&test_id(n), e.facts);
    }
    k.set_boot(Some(saved_boot));
    k.save_if_dirty(&dir.join(crate::bridge::known::KNOWN_FILE), NOW).unwrap();
}

fn prepare(dir: &Path, now: u64, boot: u64, log: &dyn Fn(&str)) -> Option<BootPlan> {
    let projects = tempfile::tempdir().unwrap();
    prepare_boot(dir, dir, projects.path(), now, Some(boot), log)
}

fn names(plan: &BootPlan) -> Vec<String> {
    plan.entries.iter().map(|e| e.name.clone()).collect()
}

fn pending_of(dir: &Path) -> Option<Pending> {
    serde_json::from_str(&std::fs::read_to_string(dir.join(PENDING_FILE)).ok()?).ok()
}

#[test]
fn _3681_整台重開機後起一份待接回紀錄_只放開機時間_起算時間_對話編號() {
    let d = tempfile::tempdir().unwrap();
    seed_known(d.path(), &["甲", "乙", "丙"], 1);
    let plan = prepare(d.path(), NOW, BOOT, &|_| ()).expect("換了開機就接");
    assert_eq!((plan.entries.len(), plan.started), (3, NOW));
    let p = pending_of(d.path()).expect("寫了待接回紀錄");
    assert_eq!((p.boot_ms, p.started_at), (BOOT, NOW));
    let mut want = vec![sid("甲"), sid("乙"), sid("丙")];
    want.sort();
    let mut got = p.sessions.clone();
    got.sort();
    assert_eq!(got, want);
    let text = std::fs::read_to_string(d.path().join(PENDING_FILE)).unwrap();
    assert!(!text.contains("甲") && !text.contains("token") && !text.contains("@"), "不放名字、信件內容與帳號：{text}");
}

#[test]
fn _3681_橋中途重啟後接著剩下的_不重新起算_不重複開() {
    let d = tempfile::tempdir().unwrap();
    seed_known(d.path(), &["甲", "乙", "丙"], 1);
    let first = prepare(d.path(), NOW, BOOT, &|_| ()).unwrap();
    pending::done(d.path(), &sid("甲"), &|_| ());
    seed_known(d.path(), &["甲", "乙", "丙"], BOOT);
    let later = NOW + 3 * HOUR;
    let again = prepare(d.path(), later, BOOT, &|_| ()).expect("還有沒接回的，接著做");
    assert_eq!(again.started, first.started, "起算時間沿用，不重新算 12 小時");
    let mut left = names(&again);
    left.sort();
    let mut want = vec!["乙".to_string(), "丙".to_string()];
    want.sort();
    assert_eq!(left, want, "做完的甲不再開");
    assert_eq!(pending_of(d.path()).unwrap().started_at, NOW);
    seed_known(d.path(), &["甲", "乙", "丙"], 1);
    let crashed_before_boot_saved = prepare(d.path(), later, BOOT, &|_| ()).expect("橋還沒來得及存開機時間就又重啟");
    assert_eq!(crashed_before_boot_saved.started, NOW, "有待接回紀錄就照紀錄，不當成全新的一波重新起算");
    assert_eq!(names(&crashed_before_boot_saved).len(), 2);
}

#[test]
fn _3681_做完就刪待接回紀錄_之後重啟什麼都不接() {
    let d = tempfile::tempdir().unwrap();
    seed_known(d.path(), &["甲", "乙"], 1);
    prepare(d.path(), NOW, BOOT, &|_| ()).unwrap();
    pending::done(d.path(), &sid("甲"), &|_| ());
    assert!(d.path().join(PENDING_FILE).exists());
    pending::done(d.path(), &sid("乙"), &|_| ());
    assert!(!d.path().join(PENDING_FILE).exists(), "做完就刪");
    seed_known(d.path(), &["甲", "乙"], BOOT);
    assert!(prepare(d.path(), NOW + HOUR, BOOT, &|_| ()).is_none());
}

#[test]
fn _3681_壞檔當成沒有_寫_log_不擋啟動() {
    let d = tempfile::tempdir().unwrap();
    seed_known(d.path(), &["甲", "乙"], 1);
    std::fs::write(d.path().join(PENDING_FILE), "{壞掉").unwrap();
    let got = RefCell::new(Vec::<String>::new());
    let plan = prepare(d.path(), NOW, BOOT, &|l| got.borrow_mut().push(l.to_string())).expect("壞檔不擋：照一般的換了開機接");
    assert_eq!(plan.entries.len(), 2);
    assert!(got.borrow().iter().any(|l| l.contains("壞了")), "{:?}", got.borrow());
    assert!(pending_of(d.path()).is_some(), "壞檔換成新的");
    std::fs::write(d.path().join(PENDING_FILE), "[]").unwrap();
    seed_known(d.path(), &["甲", "乙"], BOOT);
    assert!(prepare(d.path(), NOW, BOOT, &|_| ()).is_none(), "同一次開機、壞檔：沒有東西可接，也不當掉");
    assert!(!d.path().join(PENDING_FILE).exists());
}

#[test]
fn _3681_逾十二小時刪掉_不再接() {
    let d = tempfile::tempdir().unwrap();
    seed_known(d.path(), &["甲"], BOOT);
    let old = Pending { boot_ms: BOOT, started_at: NOW, sessions: vec![sid("甲")] };
    pending::save(d.path(), &old, &|_| ());
    assert!(prepare(d.path(), NOW + 12 * HOUR - 1, BOOT, &|_| ()).is_some(), "差一毫秒就滿十二小時：還在");
    let got = RefCell::new(Vec::<String>::new());
    assert!(prepare(d.path(), NOW + 12 * HOUR, BOOT, &|l| got.borrow_mut().push(l.to_string())).is_none());
    assert!(!d.path().join(PENDING_FILE).exists(), "逾 12 小時刪除");
    assert!(got.borrow().iter().any(|l| l.contains("12 小時")));
}

#[test]
fn _3681_上一次開機的待接回紀錄刪掉_新的一波照常起() {
    let d = tempfile::tempdir().unwrap();
    seed_known(d.path(), &["甲"], BOOT);
    pending::save(d.path(), &Pending { boot_ms: BOOT - 10 * HOUR, started_at: NOW - HOUR, sessions: vec![sid("甲")] }, &|_| ());
    seed_known(d.path(), &["甲"], BOOT - 10 * HOUR);
    let plan = prepare(d.path(), NOW, BOOT, &|_| ()).expect("新的開機，新的一波");
    assert_eq!(plan.started, NOW);
    assert_eq!(pending_of(d.path()).unwrap().boot_ms, BOOT);
}

#[test]
fn _3681_沿用同一個自動接回開關_關了就不接也不留紀錄() {
    let d = tempfile::tempdir().unwrap();
    seed_known(d.path(), &["甲"], 1);
    std::fs::write(d.path().join("bridge.json"), r#"{"enabled":true,"auto_resume_off":true}"#).unwrap();
    assert!(prepare(d.path(), NOW, BOOT, &|_| ()).is_none());
    assert!(!d.path().join(PENDING_FILE).exists());
    std::fs::write(d.path().join("bridge.json"), r#"{"enabled":true}"#).unwrap();
    assert!(prepare(d.path(), NOW, BOOT, &|_| ()).is_some(), "沒關就照規則接（預設開）");
    std::fs::write(d.path().join("bridge.json"), r#"{"enabled":true,"auto_resume_off":true}"#).unwrap();
    seed_known(d.path(), &["甲"], BOOT);
    assert!(prepare(d.path(), NOW + HOUR, BOOT, &|_| ()).is_none(), "做到一半被關掉：不再接");
    assert!(!d.path().join(PENDING_FILE).exists());
}

#[test]
fn _3681_同一次開機只是重啟橋_不接() {
    let d = tempfile::tempdir().unwrap();
    seed_known(d.path(), &["甲"], BOOT + 30_000);
    assert!(prepare(d.path(), NOW, BOOT, &|_| ()).is_none(), "開機時間差在 60 秒內算同一次");
}

struct Wave {
    now: Cell<u64>,
    began: Option<u64>,
    login: Login,
    free: Option<u64>,
    broken: Vec<String>,
    finished: RefCell<Vec<String>>,
}

impl Wave {
    fn new() -> Wave {
        Wave { now: Cell::new(NOW), began: None, login: Login::In, free: None, broken: vec![], finished: RefCell::new(vec![]) }
    }
}

impl Deps for Wave {
    fn now(&self) -> u64 {
        self.now.get()
    }
    fn sleep(&self, ms: u64) {
        self.now.set(self.now.get() + ms);
    }
    fn free_bytes(&self) -> Option<u64> {
        self.free
    }
    fn login(&self) -> Login {
        self.login
    }
    fn live(&self, _e: &KnownEntry) -> bool {
        false
    }
    fn launch(&self, e: &KnownEntry) -> Result<(), String> {
        if self.broken.contains(&e.facts.session) { Err("壞了".into()) } else { Ok(()) }
    }
    fn appeared(&self, _e: &KnownEntry) -> bool {
        true
    }
    fn reveal(&self, _e: &KnownEntry) -> bool {
        false
    }
    fn report(&self, _s: &Status) {}
    fn began_at(&self) -> Option<u64> {
        self.began
    }
    fn finished(&self, e: &KnownEntry) {
        self.finished.borrow_mut().push(e.name.clone());
    }
}

#[test]
fn _3681_每位做完都通知記一筆_順序照名單_最後一位也有() {
    let w = Wave::new();
    run(vec![entry("甲"), entry("乙"), entry("丙")], &w);
    assert_eq!(*w.finished.borrow(), ["甲", "乙", "丙"]);
    let skipped = Wave { broken: vec![sid("甲")], ..Wave::new() };
    run(vec![entry("甲")], &skipped);
    assert_eq!(*skipped.finished.borrow(), ["甲"], "失敗的也算處理過");
}

#[test]
fn _3681_十二小時從第一次起算_重啟後接著的那一輪只剩下剩下的時間() {
    let w = Wave { began: Some(NOW - 12 * HOUR + 130_000), login: Login::Out, ..Wave::new() };
    let st = run(vec![entry("甲")], &w);
    assert_eq!(st.failed.len(), 1);
    assert!(w.now.get() - NOW < 5 * 60_000, "只再等兩三分鐘就放棄，不是再等十二小時：{}", w.now.get() - NOW);
    let fresh = Wave { login: Login::Out, ..Wave::new() };
    run(vec![entry("甲")], &fresh);
    assert!(fresh.now.get() - NOW >= 12 * HOUR, "對照：沒有起算時間就是從現在起算十二小時");
}

#[test]
fn _3681_沒登入_記憶體不足_開不起來_各有白話原因種類() {
    assert_eq!(reason_kind(NO_LOGIN), "login");
    assert_eq!(reason_kind(NO_MEMORY), "memory");
    assert_eq!(reason_kind("開不起來：壞了"), "launch");
    assert_eq!(reason_kind(NOT_SEEN), "launch");
    let f = |r: &str| Failed { name: "x".into(), reason: r.into() };
    assert_eq!(reason_kinds(&[f(NO_LOGIN), f("開不起來：甲"), f(NO_LOGIN), f(NO_MEMORY)]), ["login", "launch", "memory"]);
}

#[test]
fn _3681_接回做完排一則通知_帶接回的名字與沒接回的名字與原因種類_畫面結果檔不變() {
    let d = tempfile::tempdir().unwrap();
    let w = Wave { broken: vec![sid("乙")], ..Wave::new() };
    let got = RefCell::new(Vec::<String>::new());
    let st = resume_entries_why(d.path(), vec![entry("甲"), entry("乙"), entry("丙")], true, WHY_BOOT, &w, || (), &|l| got.borrow_mut().push(l.to_string()));
    assert_eq!(st.cause, "", "畫面上的結果檔照舊不帶原因");
    let n = crate::launch::mux_round::read_resume_notice_full(d.path()).expect("排了通知");
    assert_eq!(n.cause, "reboot");
    assert_eq!((n.count, n.resumed), (3, 2));
    assert_eq!(n.resumed_names, ["甲", "丙"]);
    assert_eq!(n.failed, ["乙"]);
    assert_eq!(n.reasons, ["launch"]);
    assert_eq!(n.at, st.at);
    assert_eq!(*got.borrow(), ["auto-resume total=3 resumed=2 failed=1", "auto-resume 沒接回：乙（開不起來：壞了）"]);
    let raw = std::fs::read_to_string(d.path().join(crate::launch::mux_round::RESUME_NOTICE_FILE)).unwrap();
    assert!(!raw.contains("壞了"), "通知檔只記名字與原因種類，不記原因全文：{raw}");
}

#[test]
fn _3681_沒有人要接回_不排通知() {
    let d = tempfile::tempdir().unwrap();
    resume_entries_why(d.path(), vec![], true, WHY_BOOT, &Wave::new(), || (), &|_| ());
    assert!(crate::launch::mux_round::read_resume_notice_full(d.path()).is_none());
}

#[test]
fn _3681_沒登入與記憶體不夠等到上限_通知寫原因種類() {
    let d = tempfile::tempdir().unwrap();
    let w = Wave { began: Some(NOW - 12 * HOUR + 100_000), login: Login::Out, ..Wave::new() };
    resume_entries_why(d.path(), vec![entry("甲")], true, WHY_BOOT, &w, || (), &|_| ());
    assert_eq!(crate::launch::mux_round::read_resume_notice_full(d.path()).unwrap().reasons, ["login"]);
    let m = Wave { began: Some(NOW - 12 * HOUR + 100_000), free: Some(1), ..Wave::new() };
    resume_entries_why(d.path(), vec![entry("甲")], true, WHY_BOOT, &m, || (), &|_| ());
    assert_eq!(crate::launch::mux_round::read_resume_notice_full(d.path()).unwrap().reasons, ["memory"]);
}

#[test]
fn _3681_終端服務中斷的通知不受影響_沒有重開機欄位() {
    let d = tempfile::tempdir().unwrap();
    let w = Wave { broken: vec![sid("乙")], ..Wave::new() };
    resume_entries_why(d.path(), vec![entry("甲"), entry("乙")], true, WHY_CRASH, &w, || (), &|_| ());
    let n = crate::launch::mux_round::read_resume_notice_full(d.path()).unwrap();
    assert!(n.cause.is_empty() && n.resumed_names.is_empty() && n.reasons.is_empty());
    assert_eq!((n.count, n.resumed), (2, 1));
    assert_eq!(n.failed, ["乙"]);
}

#[test]
fn _3681_守門_無視窗版啟動流程在監看之後接回_而且在橋建構之前() {
    let headless = crate::settings::src_scan::prod_source(include_str!("../term/headless.rs")).replace("\r\n", "\n");
    let f = headless.split("pub(crate) fn start_headless(").nth(1).unwrap().split("\n}\n").next().unwrap().to_string();
    let watch = f.find("crate::launch::mux_watch::start(").expect("監看");
    let resume = f.find("crate::launch::auto_resume::start(work_dir, work_dir, std::sync::Arc::new(file_log))").expect("無視窗版也要接回，紀錄寫 bridge.log");
    assert!(watch < resume, "{f}");
    let top = crate::settings::src_scan::prod_source(include_str!("../../headless.rs")).replace("\r\n", "\n");
    let connect = top.find("connect_terminal(&work_dir);").expect("接內建終端");
    let bridge = top.find("crate::bridge::start_with(").expect("橋啟動");
    assert!(connect < bridge, "先接終端、起接回（讀開機時間），橋才起來更新開機時間");
}

fn probe_window_gated(src: &str) -> bool {
    crate::settings::src_scan::prod_source(src).replace("\r\n", "\n").contains("#[cfg(term_host)]\npub fn probe_window(")
}

#[test]
fn _3681_守門_視窗探測的原始碼比對不受換行字元影響() {
    let lf = include_str!("../auto_resume.rs").replace("\r\n", "\n");
    assert!(probe_window_gated(&lf));
    assert!(probe_window_gated(&lf.replace('\n', "\r\n")), "簽出成 CRLF 也要過");
}

#[test]
fn _3681_守門_開機時間與視窗探測不再只限電腦版() {
    let construct = crate::settings::src_scan::module_source("bridge/core/construct.rs").replace("\r\n", "\n");
    assert!(construct.contains("#[cfg(all(term_host, not(test)))]\n        c.known.set_boot("), "橋建構時記開機時間：無視窗版也要");
    let probe = crate::settings::src_scan::module_source("bridge/core/windows_known.rs").replace("\r\n", "\n");
    assert!(!probe.contains("feature = \"gui\""), "視窗探測不看有沒有介面");
    assert!(probe.contains("window_probe_when(!cfg!(test))"));
    assert!(probe_window_gated(include_str!("../auto_resume.rs")));
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    assert!(lib.contains("launch::auto_resume::start(&work_dir, &term_data_dir, launch::mux_watch::ui_log_fn(&work_dir))"));
}

#[cfg(term_host)]
mod probe {
    use super::*;
    use crate::launch::switch::{Os, Proc};

    struct MuxOs {
        mux: bool,
    }
    impl Os for MuxOs {
        fn cmdline(&self, _pid: u32) -> Option<String> {
            Some("claude --resume abc --permission-mode auto -n 乙".into())
        }
        fn processes(&self) -> Vec<Proc> {
            Vec::new()
        }
        fn alive(&self, _pid: u32) -> bool {
            true
        }
        fn close_window(&self, _pid: u32) -> bool {
            false
        }
        fn terminate(&self, _pid: u32) -> Result<(), String> {
            Ok(())
        }
        fn mux_session_of(&self, pid: u32) -> Option<String> {
            (self.mux && pid == 4242).then(|| "p_0".to_string())
        }
    }

    #[test]
    fn _3681_終端服務裡的窗格算_asn_開的_權限旗標照命令列() {
        assert_eq!(probe_with(&MuxOs { mux: true }, 4242), (true, vec!["--permission-mode".to_string(), "auto".to_string()]));
        assert!(!probe_with(&MuxOs { mux: true }, 7).0, "不在終端服務裡的視窗不算 ASN 開的");
        assert!(!probe_with(&MuxOs { mux: false }, 4242).0);
    }
}

#[cfg(term_host)]
mod memory {
    use crate::launch::term::mem_available_bytes;

    const MEMINFO: &str = "MemTotal:       16314164 kB\nMemFree:          812340 kB\nMemAvailable:    9876544 kB\nBuffers:          123456 kB\nCached:          7654321 kB\n";

    #[test]
    fn _3681_從_proc_meminfo_讀可用記憶體_換成位元組() {
        assert_eq!(mem_available_bytes(MEMINFO), Some(9_876_544 * 1024));
        assert_eq!(mem_available_bytes("MemAvailable:       0 kB\n"), Some(0));
    }

    #[test]
    fn _3681_讀不懂就回_none_不當成零() {
        assert_eq!(mem_available_bytes(""), None);
        assert_eq!(mem_available_bytes("MemTotal: 1 kB\nMemFree: 2 kB\n"), None);
        assert_eq!(mem_available_bytes("MemAvailable: abc kB\n"), None);
        assert_eq!(mem_available_bytes("MemAvailable: 100\n"), None);
        assert_eq!(mem_available_bytes("MemAvailable: 100 MB\n"), None);
        assert_eq!(mem_available_bytes("MemAvailable: 18446744073709551615 kB\n"), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn _3681_真的這台機器讀得到可用記憶體() {
        let free = crate::launch::term::free_memory_bytes().expect("Linux 有 /proc/meminfo");
        assert!(free > 0);
    }
}
