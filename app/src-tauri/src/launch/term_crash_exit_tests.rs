// #2578 S0：夥伴以當掉類結束碼結束時走中斷流程，不當「自己結束」。測試用假的 cli 執行器（term.rs 的 FakeRunner），不碰真的 WezTerm。
// 這支檔案由 term.rs 用 include! 放進 mux_mode::crash_exit（所以不能有 //! 內層註解）

use super::*;
use crate::env_table::EnvVars;
use crate::launch::mux_round::{run_round_stuck, Round, Sink, StuckGuard};
use crate::launch::mux_watch::{exited_members, pending_split, read_notice, Incident, Member, ProcHandle, Tracker, Watch, STATE_FILE, TICK_MS};

const CRASH: i32 = -1_073_740_791;
const KILLED: i32 = if cfg!(windows) { CRASH } else { 137 };
const KILLS: [i32; 2] = if cfg!(windows) { [CRASH, 0x4001_0004] } else { [137, 139] };

fn dead_screen(code: i32) -> String {
    format!("畫面\n[asn-exit {NONCE} {code}]\n")
}

fn names(list: &[&str]) -> Vec<Member> {
    list.iter().map(|n| Member::from(*n)).collect()
}

fn crashes(list: &[&str]) -> Vec<(Member, i32)> {
    names(list).into_iter().map(|m| (m, CRASH)).collect()
}

/// 接收端：只記紀錄與接回
#[derive(Default)]
struct Out {
    records: std::cell::RefCell<Vec<String>>,
    resumes: std::cell::RefCell<Vec<(Vec<Member>, bool)>>,
}

impl Sink for Out {
    fn open(&self, _pid: u32) -> Option<Box<dyn ProcHandle>> {
        None
    }
    fn event_text(&self, _pid: Option<u32>) -> Option<String> {
        None
    }
    fn record(&self, line: &str) {
        self.records.borrow_mut().push(line.to_string());
    }
    fn resume(&self, inc: &Incident) {
        self.resumes.borrow_mut().push((inc.partners.clone(), inc.resume));
    }
}

/// 監看：和 `mux_watch::start` 同一步（快照 → 取走兩份名單 → 一輪）
struct Mon {
    dir: tempfile::TempDir,
    w: Watch,
    tr: Tracker,
    guard: StuckGuard,
    out: Out,
    now: u64,
}

impl Mon {
    fn new() -> Mon {
        Mon { dir: tempfile::tempdir().unwrap(), w: Watch::default(), tr: Tracker::new(false), guard: StuckGuard::default(), out: Out::default(), now: 1_000_000 }
    }
    fn round(&mut self, svc: &TermService<FakeRunner, FakeFs>) {
        let o = snap(svc).unwrap();
        let (exited, crashed) = (svc.take_exited(), svc.take_crashed());
        let file = self.dir.path().join(STATE_FILE);
        let ctx = Round { state_file: &file, work_dir: self.dir.path(), uptime_secs: 60 };
        self.now += TICK_MS;
        run_round_stuck(&mut self.w, &mut self.tr, &mut self.guard, &o, &exited, &crashed, self.now, &ctx, &self.out);
    }
    /// 收發室讀到的（確定中斷還沒接回的, 確定自己結束的）
    fn mail_view(&self) -> (Vec<Member>, Vec<Member>) {
        let file = self.dir.path().join(STATE_FILE);
        (pending_split(&file, self.now).0, exited_members(&file, self.now))
    }
}

/// 讓假環境裡的終端服務收得掉：執行檔路徑對得上
fn stoppable(rig: &Rig) {
    let server = PathBuf::from("W/wezterm.exe").with_file_name(mux::MUX_EXE);
    rig.runner.inner.exes.borrow_mut().insert(MUX_PID, server);
}

/// 兩格的窗格清單：小乙（窗格 9）與第二個視窗（窗格 10）
fn both_panes() -> String {
    let (a, b) = (one_pane("asn-1", "ASN:1", 9, 0), one_pane("asn-2", "ASN:2", 10, 0));
    format!("[{},{}]", &a[1..a.len() - 1], &b[1..b.len() - 1])
}

/// 開第二個夥伴視窗（窗格 10）
fn open_second(rig: &Rig, name: &str) {
    *rig.runner.inner.spawn_out.borrow_mut() = "10\n".into();
    // 對照表標題的名字取自第一個參數（`spec_for` 的視窗名），啟動參數不用帶名字
    let args: Vec<String> = vec!["--resume".into(), "sid-2".into()];
    let env: EnvVars =[("PATH".to_string(), "C:/bin".to_string())].into();
    let spec = crate::launch::win_term::spec_for(name, "C:/bin/claude.exe", &args, false, env);
    rig.svc.start_window(Path::new(&rig.cwd), &spec).unwrap();
    rig.svc.test_tag_rows();
    *rig.runner.inner.list_json.borrow_mut() = both_panes();
}

fn told(m: &Mon) -> Option<(Vec<String>, bool)> {
    crate::launch::mux_watch::read_crash_notice(m.dir.path()).map(|n| (n.names, n.resumed))
}

#[test]
fn _2578_當掉類結束碼_不算自己結束_要求接回_服務不停_對照碼零停了服務() {
    for (code, crashed) in [(CRASH, true), (0, false)] {
        fix_nonce();
        let (rig, _) = mux_rig();
        stoppable(&rig);
        open_partner(&rig);
        let mut m = Mon::new();
        m.round(&rig.svc);
        assert!(rig.runner.killed().is_empty(), "還活著");
        *rig.runner.inner.screen.borrow_mut() = dead_screen(code);
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        m.round(&rig.svc);
        assert_eq!(kill_panes(&rig.runner), 1, "死窗格照舊收掉");
        if crashed {
            assert_eq!(m.mail_view(), (names(&["小乙"]), vec![]), "信先留著，不當成自己結束");
            assert_eq!(*m.out.resumes.borrow(), vec![(names(&["小乙"]), true)]);
            assert!(rig.runner.killed().is_empty(), "服務不能停：要接回到現有的服務");
            assert_eq!(told(&m), Some((vec!["小乙".into()], true)), "通知要講是哪一位的程式關閉了");
            assert_eq!(read_notice(m.dir.path()), None, "終端服務沒斷，不寫成服務中斷");
        } else {
            assert_eq!(m.mail_view(), (vec![], names(&["小乙"])));
            assert!(m.out.resumes.borrow().is_empty());
            assert_eq!(rig.runner.killed(), vec![MUX_PID], "對照組：正常結束、沒有夥伴了，空服務收掉");
        }
    }
}

#[test]
fn _2578_不是當掉類的結束碼照舊拿掉() {
    for code in [0, 1, -1, 0xC000_013Au32 as i32] {
        fix_nonce();
        let (rig, _) = mux_rig();
        open_partner(&rig);
        *rig.runner.inner.screen.borrow_mut() = dead_screen(code);
        snap(&rig.svc);
        assert_eq!(rig.svc.take_exited(), names(&["小乙"]), "結束碼 {code}");
        assert!(rig.svc.take_crashed().is_empty(), "結束碼 {code}");
    }
}

#[test]
fn _2578_兩位同時當掉_一位當掉一位正常結束各走各的_服務都不停() {
    for second in [CRASH, 0] {
        fix_nonce();
        let (rig, _) = mux_rig();
        stoppable(&rig);
        open_partner(&rig);
        open_second(&rig, "小丙");
        // 監看照對照表的順序讀畫面：先小乙、再小丙
        *rig.runner.inner.screens.borrow_mut() = vec![dead_screen(CRASH), dead_screen(second)];
        *rig.runner.inner.list_json.borrow_mut() = "[]".into();
        snap(&rig.svc);
        assert!(rig.runner.killed().is_empty(), "這一輪有當掉的：服務不停");
        let (exited, crashed) = (rig.svc.take_exited(), rig.svc.take_crashed());
        if second == CRASH {
            assert_eq!((exited, crashed), (vec![], crashes(&["小乙", "小丙"])));
        } else {
            assert_eq!((exited, crashed), (names(&["小丙"]), crashes(&["小乙"])));
        }
    }
}

#[test]
fn _2578_啟動認領遇到當掉類碼_不進已結束_啟動時不收空服務() {
    fix_nonce();
    let (rig, _) = mux_rig();
    open_partner(&rig);
    *rig.runner.inner.screen.borrow_mut() = dead_screen(CRASH);
    let mut svc2 = restarted(&rig, true);
    svc2.set_hold_config(true);
    svc2.reclaim().unwrap();
    assert!(svc2.take_exited().is_empty());
    assert!(svc2.has_crashed());
    assert!(svc2.has_crashed(), "只讀不取走");
    assert!(!collect_at_start(true, true, false, svc2.has_crashed()));
    assert_eq!(svc2.take_crashed(), crashes(&["小乙"]));
    assert!(!svc2.has_crashed());
}

#[test]
fn _2578_背景重試遇到當掉類碼_不進已結束() {
    fix_nonce();
    let (rig, _) = mux_rig();
    open_partner(&rig);
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-1", "ASN:1 小乙", 9, 0);
    let mut svc2 = restarted(&rig, true);
    svc2.set_hold_config(true);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("list".into());
    svc2.reclaim().unwrap();
    assert_eq!(svc2.waiting_count(), 1, "先暫時接不回");
    *rig.runner.inner.fail_substr.borrow_mut() = None;
    *rig.runner.inner.screen.borrow_mut() = dead_screen(CRASH);
    svc2.retry_parked();
    assert_eq!(svc2.waiting_count(), 0);
    assert!(svc2.take_exited().is_empty());
    assert_eq!(svc2.take_crashed(), crashes(&["小乙"]));
}

/// 第二格用同一個標題名字，測試的開窗輔助給的是同一個代號＝同一位又開起來了
#[test]
fn _2578_同一位仍活著_不接回也不通知() {
    fix_nonce();
    let (rig, _) = mux_rig();
    open_partner(&rig);
    open_second(&rig, "小乙");
    let mut m = Mon::new();
    m.round(&rig.svc);
    // 舊的那一格當掉，新的還活著
    *rig.runner.inner.screens.borrow_mut() = vec![dead_screen(CRASH), "畫面一行".into()];
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-2", "ASN:2", 10, 0);
    m.round(&rig.svc);
    assert_eq!(kill_panes(&rig.runner), 1);
    assert!(m.out.resumes.borrow().is_empty());
    assert_eq!(read_notice(m.dir.path()), None);
    assert_eq!(m.mail_view(), (vec![], vec![]));
}

#[test]
fn _2578_接線_啟動收空服務看當掉名單_監看每輪取走() {
    assert!(collect_at_start(true, true, false, false), "對照：沒有當掉照舊收");
    assert!(!collect_at_start(true, true, false, true));
    assert!(!collect_at_start(false, true, false, false));
    assert!(!collect_at_start(true, false, false, false));
    assert!(!collect_at_start(true, true, true, false));
    let term = crate::settings::src_scan::module_source("launch/term.rs").replace("\r\n", "\n");
    assert!(term.contains("if collect_at_start(background, mux, std::env::args().any(|a| a == \"--shot\"), svc.has_crashed()) {"));
    let watch = crate::settings::src_scan::module_source("launch/mux_watch.rs").replace("\r\n", "\n");
    assert!(watch.contains("&terms.take_exited(), &terms.take_crashed(), now,"), "監看每輪要取走當掉名單");
}

/// 監看一輪裡「讀到服務活著」和「收夥伴名單」之間要下 cli；服務剛好在中間沒了、別的操作核對時把列拿掉，
/// 這一輪不能拿空名單蓋掉記住的那份
#[test]
fn _2578_讀清單途中服務沒了_記住的名單不蓋成空的_中斷仍帶得到夥伴() {
    fix_nonce();
    let (rig, _) = mux_rig();
    let rig = std::rc::Rc::new(rig);
    let id = open_partner(&rig);
    let mut w = Watch::default();
    assert!(w.tick(&snap(&rig.svc).unwrap(), 1_000).is_none(), "第一輪記下名單");
    let inside = rig.clone();
    *rig.runner.inner.on_list.borrow_mut() = Some(Box::new(move || {
        *inside.runner.inner.proc_dead.borrow_mut() = true;
        // 讀畫面等操作走的那條核對：服務不在，這一列被拿掉
        assert!(inside.svc.snapshot_p(&id, true).is_err());
    }));
    let o = snap(&rig.svc).unwrap();
    assert!(o.partners.is_empty(), "前提：這一輪收名單時列已經不在");
    assert!(w.tick(&o, 2_000).is_none());
    let inc = (3..=4).find_map(|n| w.tick(&snap(&rig.svc).unwrap(), n * 1_000)).expect("服務沒了要判成中斷");
    assert_eq!(inc.partners, names(&["小乙"]));
}

#[cfg(not(windows))]
#[test]
fn _3681_被信號中止的結束碼算當掉_使用者關閉與正常結束不算() {
    for (code, crashed) in [(137, true), (139, true), (134, true), (143, false), (130, false), (129, false), (1, false), (0, false)] {
        fix_nonce();
        let (rig, _) = mux_rig();
        open_partner(&rig);
        *rig.runner.inner.screen.borrow_mut() = dead_screen(code);
        snap(&rig.svc);
        if crashed {
            assert_eq!(rig.svc.take_crashed(), vec![(Member::from("小乙"), code)], "結束碼 {code}");
            assert!(rig.svc.take_exited().is_empty(), "結束碼 {code}");
        } else {
            assert_eq!(rig.svc.take_exited(), names(&["小乙"]), "結束碼 {code}");
            assert!(rig.svc.take_crashed().is_empty(), "結束碼 {code}");
        }
    }
}

#[cfg(not(windows))]
#[test]
fn _3681_被記憶體不足中止的夥伴_走監看一輪_要求接回並排通知() {
    fix_nonce();
    let (rig, _) = mux_rig();
    stoppable(&rig);
    open_partner(&rig);
    let mut m = Mon::new();
    m.round(&rig.svc);
    *rig.runner.inner.screen.borrow_mut() = dead_screen(137);
    *rig.runner.inner.list_json.borrow_mut() = "[]".into();
    m.round(&rig.svc);
    assert_eq!(*m.out.resumes.borrow(), vec![(names(&["小乙"]), true)]);
    assert_eq!(told(&m), Some((vec!["小乙".into()], true)));
    let line = m.out.records.borrow().join("\n");
    assert!(line.contains("夥伴程式異常結束（結束碼 137（被強制結束））"), "{line}");
}

#[test]
fn _3681_依夥伴代號查活窗格_服務沒了就不算活() {
    fix_nonce();
    let (rig, _) = mux_rig();
    open_partner(&rig);
    let who = Member::from("小乙").id;
    let mut m = Mon::new();
    m.round(&rig.svc);
    assert!(rig.svc.partner_alive(&who), "窗格在現行服務裡");
    assert!(!rig.svc.partner_alive(&Member::from("別位").id), "別位不算");
    *rig.runner.inner.proc_dead.borrow_mut() = true;
    snap(&rig.svc);
    assert!(!rig.svc.partner_alive(&who), "服務沒了，舊服務的列不算活");
}

struct Closer<'a> {
    rig: &'a Rig,
    row: String,
    code: i32,
    alive: std::cell::Cell<bool>,
    refuse: bool,
}

impl crate::launch::switch::Os for Closer<'_> {
    fn cmdline(&self, _pid: u32) -> Option<String> {
        None
    }
    fn processes(&self) -> Vec<crate::launch::switch::Proc> {
        if self.alive.get() { vec![crate::launch::switch::Proc { pid: 900, ppid: 1, name: "claude".into() }] } else { vec![] }
    }
    fn alive(&self, pid: u32) -> bool {
        pid == 900 && self.alive.get()
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn mux_session_of(&self, _pid: u32) -> Option<String> {
        Some(self.row.clone())
    }
    fn note_closing(&self, id: &str, on: bool) {
        self.rig.svc.set_closing(id, on);
    }
    fn stop_mux_session(&self, id: &str) -> Result<(), String> {
        self.rig.svc.stop_partner(id)
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        if self.refuse {
            return Err("結束不了".into());
        }
        *self.rig.runner.inner.screen.borrow_mut() = dead_screen(self.code);
        snap(&self.rig.svc);
        self.alive.set(false);
        Ok(())
    }
    fn sleep(&self, _ms: u64) {}
}

fn close_now(rig: &Rig, row: &str, code: i32, refuse: bool) -> Result<(), String> {
    let os = Closer { rig, row: row.to_string(), code, alive: std::cell::Cell::new(true), refuse };
    let timing = crate::launch::switch::Timing { close_grace_ms: 0, gone_wait_ms: 50, appear_wait_ms: 0, poll_ms: 1 };
    crate::launch::switch::close_session(&os, &timing, 900, &[900], None, false)
}

#[test]
fn _3681_ASN自己關夥伴_關到一半監看讀到強制結束的結束標記_不算當掉也不接回() {
    for code in KILLS {
        fix_nonce();
        let (rig, _) = mux_rig();
        let row = open_partner(&rig);
        let mut m = Mon::new();
        m.round(&rig.svc);
        assert!(close_now(&rig, &row, code, false).is_ok());
        assert!(rig.svc.take_crashed().is_empty(), "結束碼 {code}：自己關的不進當掉名單");
        m.round(&rig.svc);
        assert!(m.out.resumes.borrow().is_empty(), "結束碼 {code}");
        assert_eq!(read_notice(m.dir.path()), None, "結束碼 {code}");
    }
}

#[test]
fn _3681_ASN自己關夥伴_關閉的結束標記照一般結束處理_信退回() {
    fix_nonce();
    let (rig, _) = mux_rig();
    let row = open_partner(&rig);
    assert!(close_now(&rig, &row, KILLED, false).is_ok());
    assert_eq!(rig.svc.take_exited(), names(&["小乙"]));
}

#[test]
fn _3681_關閉沒成功_自己關的記號要清掉_之後真的被強制結束照常算當掉() {
    fix_nonce();
    let (rig, _) = mux_rig();
    let row = open_partner(&rig);
    assert!(close_now(&rig, &row, KILLED, true).is_err());
    *rig.runner.inner.screen.borrow_mut() = dead_screen(KILLED);
    snap(&rig.svc);
    assert_eq!(rig.svc.take_crashed(), vec![(Member::from("小乙"), KILLED)]);
}

#[test]
fn _3681_重開這位_先關再開_只開一個_不是接回造成的() {
    fix_nonce();
    let (rig, _) = mux_rig();
    stoppable(&rig);
    let row = open_partner(&rig);
    let mut m = Mon::new();
    m.round(&rig.svc);
    assert!(close_now(&rig, &row, KILLED, false).is_ok());
    *rig.runner.inner.screen.borrow_mut() = "畫面一行".into();
    open_second(&rig, "小乙");
    *rig.runner.inner.list_json.borrow_mut() = one_pane("asn-2", "ASN:2", 10, 0);
    m.round(&rig.svc);
    m.round(&rig.svc);
    assert!(m.out.resumes.borrow().is_empty(), "重開不經接回");
    assert_eq!(rig.svc.partner_refs().len(), 1, "只有一個視窗");
    assert!(rig.svc.partner_alive(&Member::from("小乙").id));
}

#[test]
fn _3681_直接關夥伴窗格也先記自己關的_換班與遠端關閉都走這兩條() {
    fix_nonce();
    let (rig, _) = mux_rig();
    let row = open_partner(&rig);
    rig.svc.stop_partner(&row).unwrap();
    assert!(rig.svc.inner.lock().unwrap().closing.contains_key(&row));
}

#[test]
fn _3681_直接關夥伴窗格失敗_自己記的記號要清掉_之後真的被強制結束照常算當掉() {
    fix_nonce();
    let (rig, _) = mux_rig();
    let row = open_partner(&rig);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("kill-pane".into());
    assert!(rig.svc.stop_partner(&row).is_err());
    *rig.runner.inner.fail_substr.borrow_mut() = None;
    assert!(!rig.svc.inner.lock().unwrap().closing.contains_key(&row));
    *rig.runner.inner.screen.borrow_mut() = dead_screen(KILLED);
    snap(&rig.svc);
    assert_eq!(rig.svc.take_crashed(), vec![(Member::from("小乙"), KILLED)]);
}

#[test]
fn _3681_直接關夥伴窗格失敗_進來前就有的記號要保留_之後的強制結束不接回() {
    fix_nonce();
    let (rig, _) = mux_rig();
    let row = open_partner(&rig);
    rig.svc.set_closing(&row, true);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("kill-pane".into());
    assert!(rig.svc.stop_partner(&row).is_err());
    *rig.runner.inner.fail_substr.borrow_mut() = None;
    assert!(rig.svc.inner.lock().unwrap().closing.contains_key(&row));
    *rig.runner.inner.screen.borrow_mut() = dead_screen(KILLED);
    snap(&rig.svc);
    assert!(rig.svc.take_crashed().is_empty());
    assert_eq!(rig.svc.take_exited(), names(&["小乙"]));
}

#[test]
fn _3681_自己關的記號超過一百二十秒就過期_強制結束照舊算當掉() {
    fix_nonce();
    let (rig, _) = mux_rig();
    let row = open_partner(&rig);
    let old = std::time::Instant::now().checked_sub(CLOSING_HOLD + std::time::Duration::from_secs(1)).unwrap();
    rig.svc.inner.lock().unwrap().closing.insert(row.clone(), old);
    *rig.runner.inner.screen.borrow_mut() = dead_screen(KILLED);
    snap(&rig.svc);
    assert_eq!(rig.svc.take_crashed(), vec![(Member::from("小乙"), KILLED)]);
}

#[test]
fn _3681_自己關的記號記新的時候順手清掉過期的_表不會一直長() {
    fix_nonce();
    let (rig, _) = mux_rig();
    let row = open_partner(&rig);
    let old = std::time::Instant::now().checked_sub(CLOSING_HOLD + std::time::Duration::from_secs(1)).unwrap();
    {
        let mut g = rig.svc.inner.lock().unwrap();
        for stale in ["舊一", "舊二", "舊三"] {
            g.closing.insert(stale.to_string(), old);
        }
    }
    rig.svc.set_closing(&row, true);
    let g = rig.svc.inner.lock().unwrap();
    let mut keys: Vec<&String> = g.closing.keys().collect();
    keys.sort();
    assert_eq!(keys, vec![&row]);
}
