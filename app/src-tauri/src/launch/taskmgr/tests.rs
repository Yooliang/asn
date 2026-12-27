use super::*;
use crate::bridge::known::WindowFacts;
use std::collections::HashMap;
use crate::launch::live_process;

const NOW: u64 = 1_800_000_000_000;

pub(super) fn p(pid: u32, ppid: u32, exe: &str) -> Proc {
    Proc { pid, ppid, name: exe.into() }
}

/// 假的作業系統：程序表、記憶體、建立時間都是寫死的；任何「動手」的方法都不該被呼叫
pub(super) struct FakeOs {
    table: Vec<Proc>,
    mem: HashMap<u32, u64>,
    started: HashMap<u32, u64>,
    cmd: HashMap<u32, String>,
    /// 對照表認得的終端服務窗格（pid）
    pub(super) mux_known: Vec<u32>,
}

impl Os for FakeOs {
    fn cmdline(&self, pid: u32) -> Option<String> {
        self.cmd.get(&pid).cloned()
    }
    fn processes(&self) -> Vec<Proc> {
        self.table.clone()
    }
    fn mux_session_of(&self, pid: u32) -> Option<String> {
        self.mux_known.contains(&pid).then(|| "t-mux".to_string())
    }
    fn alive(&self, pid: u32) -> bool {
        self.table.iter().any(|p| p.pid == pid)
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        self.started.get(&pid).copied()
    }
    fn memory_bytes(&self, pid: u32) -> Option<u64> {
        self.mem.get(&pid).copied()
    }
    fn close_window(&self, _pid: u32) -> bool {
        panic!("工作管理員的清單不能送關閉訊息")
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        panic!("工作管理員的清單不能結束程序")
    }
}

pub(super) fn os(table: Vec<Proc>, mem: &[(u32, u64)], started: &[(u32, u64)]) -> FakeOs {
    FakeOs { table, mem: mem.iter().copied().collect(), started: started.iter().copied().collect(), cmd: HashMap::new(), mux_known: vec![] }
}

pub(super) fn src(claude: Vec<Window>) -> Sources {
    Sources { claude, claude_ok: true, pi: vec![], procs: vec![], terms: vec![], partners: vec![], all_sessions: Some(vec![]), known: vec![], protected: vec![], own_pid: 0, now_ms: NOW }
}

pub(super) fn claude(name: &str, pid: u32) -> Window {
    Window::claude(name, Some("idle".into()), "G:/work", pid, NOW, Some(format!("sess-{pid}")))
}

#[test]
fn 記憶體是整棵程序樹的合計() {
    // 100 是 claude，底下 node 子程序 101、孫程序 102；200 是別的程序，不能算進來
    let o = os(vec![p(100, 1, "claude.exe"), p(101, 100, "node.exe"), p(102, 101, "node.exe"), p(200, 1, "other.exe")], &[(100, 400), (101, 300), (102, 30), (200, 9_999)], &[]);
    assert_eq!(tree_memory(&o, &o.table, 100), Some(730));
}

#[test]
fn 根程序拿不到記憶體就是none_不猜() {
    let o = os(vec![p(100, 1, "claude.exe"), p(101, 100, "node.exe")], &[(101, 300)], &[]);
    assert_eq!(tree_memory(&o, &o.table, 100), None, "根拿不到不能拿子程序湊數");
}

#[test]
fn 底下拿不到的子程序略過_不影響合計() {
    let o = os(vec![p(100, 1, "claude.exe"), p(101, 100, "node.exe")], &[(100, 400)], &[]);
    assert_eq!(tree_memory(&o, &o.table, 100), Some(400));
}

#[test]
fn 比父程序更早建立的孤兒不算後代() {
    // 102 的 ppid 指到 100，但它比 100 還早建立：是舊 pid 的孤兒，記憶體不能算給 100
    let o = os(vec![p(100, 1, "claude.exe"), p(101, 100, "node.exe"), p(102, 100, "node.exe")], &[(100, 10), (101, 20), (102, 5_000)], &[(100, 2_000), (101, 2_500), (102, 1_000)]);
    assert_eq!(tree_memory(&o, &o.table, 100), Some(30));
}

#[test]
fn 程序樹有環也不會無限走() {
    let o = os(vec![p(100, 101, "a.exe"), p(101, 100, "b.exe")], &[(100, 1), (101, 2)], &[]);
    assert_eq!(tree_memory(&o, &o.table, 100), Some(3));
}

#[test]
fn 兩個同名的視窗各一列_都標活著() {
    let o = os(vec![p(10, 1, "claude.exe"), p(11, 1, "claude.exe")], &[(10, 1_000), (11, 2_000)], &[(10, NOW - 600_000), (11, NOW - 60_000)]);
    let snap = build(&o, &src(vec![claude("asn真", 10), claude("asn真", 11)]));
    let rows: Vec<&TaskRow> = snap.rows.iter().filter(|r| r.name == "asn真").collect();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|r| r.live && r.kind == "claude"));
    assert_eq!(rows[0].memory_bytes, Some(1_000));
    assert_eq!(rows[1].started_ms, Some(NOW - 60_000));
}

#[test]
fn 受保護的視窗列出來但只能看() {
    let o = os(vec![p(10, 1, "claude.exe")], &[], &[]);
    let mut s = src(vec![claude("辦公室-收發室", 10)]);
    s.protected = vec!["辦公室-收發室".into()];
    let snap = build(&o, &s);
    assert_eq!(snap.rows[0].kind, "asn");
}

#[test]
fn 記憶體拿不到時整列照樣出現() {
    let o = os(vec![p(10, 1, "claude.exe")], &[], &[]);
    let snap = build(&o, &src(vec![claude("小東", 10)]));
    assert_eq!(snap.rows.len(), 1);
    assert_eq!(snap.rows[0].memory_bytes, None);
}

#[test]
fn 終端面板開在共用服務裡_不把整個服務的記憶體算給它() {
    let o = os(vec![p(500, 1, switch::MUX_SERVER), p(501, 500, "wezterm.exe")], &[(500, 9_000), (501, 100)], &[]);
    let mut s = src(vec![]);
    s.terms = vec![TermIn { id: "t1".into(), profile: "agy".into(), pid: 500, started_ms: Some(1), cwd: "G:/w".into(), adopted: false }];
    let snap = build(&o, &s);
    let term = snap.rows.iter().find(|r| r.kind == "terminal").unwrap();
    assert_eq!(term.memory_bytes, None);
    assert_eq!(term.term_id.as_deref(), Some("t1"));
    let mux = snap.rows.iter().find(|r| r.kind == "mux").unwrap();
    assert_eq!(mux.inside, Some(1));
    assert_eq!(mux.memory_bytes, Some(9_100));
}

#[test]
fn 接手來的終端窗格標成不是asn開的() {
    let o = os(vec![p(600, 1, "wezterm-gui.exe")], &[], &[]);
    let mut s = src(vec![]);
    s.terms = vec![TermIn { id: "t2".into(), profile: "grok".into(), pid: 600, started_ms: None, cwd: String::new(), adopted: true }];
    let snap = build(&o, &s);
    assert_eq!(snap.rows[0].by_asn, Some(false));
}

#[test]
fn 認得但沒在跑的名字放進折疊區_在跑的不重複列() {
    let o = os(vec![p(10, 1, "claude.exe")], &[], &[]);
    let mut s = src(vec![claude("小東", 10)]);
    s.known = vec![
        KnownEntry { id: None, name: "小東".into(), engine: "claude".into(), facts: WindowFacts::default(), seen: 0 },
        KnownEntry { id: Some(crate::bridge::known::test_id("西川")), name: "西川".into(), engine: "claude".into(), facts: WindowFacts { cwd: "G:/x".into(), ..Default::default() }, seen: 0 },
    ];
    let want = serde_json::json!([{"partner_id": crate::bridge::known::test_id("西川").to_string(), "name": "西川", "engine": "claude", "cwd": "G:/x"}]);
    assert_eq!(serde_json::to_value(build(&o, &s)).unwrap()["known"], want);
}

#[test]
fn asn本體列出來_程序編號是自己() {
    let o = os(vec![p(77, 1, "asn.exe")], &[(77, 5)], &[]);
    let mut s = src(vec![]);
    s.own_pid = 77;
    let snap = build(&o, &s);
    let me = snap.rows.iter().find(|r| r.kind == "asn").unwrap();
    assert_eq!((me.pid, me.memory_bytes), (77, Some(5)));
}

// ---- 卡在接回中的夥伴視窗 ----

const SID: &str = "11111111-2222-4333-8444-555555555555";

fn partner(id: &str) -> PartnerRef {
    PartnerRef { id: id.into(), name: "小乙".into(), session_id: SID.into(), mux: true, gui_pid: 500, started_ms: Some(1_000), cwd: "G:/w".into() }
}

/// 終端服務 500 ← 包裝殼 501 ← claude 502（帶 --resume）← claude 503；另有一個掃描到的「自己開的」程序就是 502
fn resuming_os(age_ms: u64) -> FakeOs {
    let mut o = os(
        vec![p(500, 1, switch::MUX_SERVER), p(501, 500, "powershell.exe"), p(502, 501, "claude.exe"), p(503, 502, "claude.exe")],
        &[(500, 9_000), (502, 400), (503, 30)],
        &[(500, 1_000), (501, NOW - age_ms), (502, NOW - age_ms), (503, NOW - age_ms + 5)],
    );
    let cmd = format!("claude.exe --resume {SID}");
    o.cmd = HashMap::from([(502, cmd.clone()), (503, cmd)]);
    o
}

fn resuming_src() -> Sources {
    let mut s = src(vec![]);
    s.partners = vec![partner("7")];
    s
}

#[test]
fn 四條都成立_列出卡在接回的視窗() {
    let o = resuming_os(60_000);
    let snap = build(&o, &resuming_src());
    let r = snap.rows.iter().find(|r| r.kind == "resuming").expect("要列出來");
    assert_eq!((r.name.as_str(), r.pid, r.by_asn, r.term_id.as_deref()), ("小乙", 502, Some(true), Some("7")));
    assert_eq!(r.started_ms, Some(NOW - 60_000));
    assert_eq!(r.memory_bytes, Some(430), "整棵程序樹合計");
    assert_eq!(r.session_id.as_deref(), Some(SID));
    let mux = snap.rows.iter().find(|r| r.kind == "mux").unwrap();
    assert_eq!(mux.inside, Some(1), "算在終端服務底下");
}

#[test]
fn 視窗名單讀不到時_四條都成立也不列接回中() {
    let o = resuming_os(600_000);
    let mut s = resuming_src();
    assert!(has_resuming(&o, &s), "名單讀到且為空：照常列");
    s.claude_ok = false;
    assert!(!has_resuming(&o, &s), "名單讀不到：不能當成沒有 session 檔");
}

#[test]
fn 狀態依五分鐘門檻() {
    let status = |age| build(&resuming_os(age), &resuming_src()).rows.into_iter().find(|r| r.kind == "resuming").unwrap().status;
    assert_eq!(status(60_000).as_deref(), Some("resuming"));
    assert_eq!(status(live_process::STUCK_AFTER_MS - 1).as_deref(), Some("resuming"));
    assert_eq!(status(live_process::STUCK_AFTER_MS).as_deref(), Some("stuck"));
}

fn has_resuming(o: &FakeOs, s: &Sources) -> bool {
    build(o, s).rows.iter().any(|r| r.kind == "resuming")
}

#[test]
fn 任一條不成立就不列() {
    let o = resuming_os(600_000);
    let mut s = resuming_src();
    assert!(has_resuming(&o, &s));
    s.partners = vec![];
    assert!(!has_resuming(&o, &s), "沒有對照表的列");
    s.partners = vec![partner("7"), partner("8")];
    assert!(!has_resuming(&o, &s), "同一個編號兩列");
    s.partners = vec![PartnerRef { started_ms: Some(999), ..partner("7") }];
    assert!(!has_resuming(&o, &s), "建立時間對不上");
    let mut orphan = resuming_os(600_000);
    orphan.table[2].ppid = 1;
    orphan.table[3].ppid = 1;
    assert!(!has_resuming(&orphan, &resuming_src()), "祖先不是這一列的終端服務");
    let mut s2 = resuming_src();
    s2.claude = vec![Window::claude("小乙", Some("idle".into()), "G:/w", 777, NOW, Some(SID.into()))];
    assert!(!has_resuming(&o, &s2), "session 檔出現：走一般的列");
    let mut none = resuming_os(600_000);
    none.cmd.clear();
    assert!(!has_resuming(&none, &resuming_src()), "沒有帶 --resume 的活程序");
}

#[test]
fn 對話換了新編號_同一個程序不列成接回中() {
    // session 檔記新編號、程序是同一個（命令列仍帶舊編號）：只列成一般視窗
    let o = resuming_os(600_000);
    let mut s = resuming_src();
    s.claude = vec![Window::claude("小乙", Some("idle".into()), "G:/w", 502, NOW, Some("99999999-2222-4333-8444-555555555555".into()))];
    let snap = build(&o, &s);
    assert!(snap.rows.iter().all(|r| r.kind != "resuming"), "不能同一個程序列兩次");
    assert!(snap.rows.iter().any(|r| r.kind == "claude" && r.pid == 502));
}

#[test]
fn 卡住的列不重複_掃描到的程序與折疊區同名都不再出現() {
    let o = resuming_os(600_000);
    let mut s = resuming_src();
    s.procs = vec![ProcAgent { pid: 502, engine: "claude".into(), model: None, label: None, background: false, hidden: None, detail: None, place_unknown: false, partner_id: None, context: None }];
    s.known = vec![KnownEntry { id: None, name: "小乙".into(), engine: "claude".into(), facts: WindowFacts::default(), seen: 0 }];
    let snap = build(&o, &s);
    assert!(snap.rows.iter().all(|r| r.kind != "process"), "502 不能再列成自己開的");
    assert!(snap.known.is_empty(), "同名不再放進折疊區");
}

#[test]
fn 殘留的工作階段檔不進清單() {
    // 兩個同名的 session 檔：一個程序活著、一個已經不在（殘檔）。清單只會有活著的那個，所以不會被當成重複
    let dir = tempfile::tempdir().unwrap();
    for (pid, name) in [(10u32, "asn真"), (11u32, "asn真")] {
        let body = format!(r#"{{"pid":{pid},"entrypoint":"cli","kind":"interactive","name":"{name}","sessionId":"s{pid}","cwd":"G:/w","startedAt":{NOW}}}"#);
        std::fs::write(dir.path().join(format!("{pid}.json")), body).unwrap();
    }
    let status = dir.path().join("status");
    let live = crate::bridge::roster::read_local_with(dir.path(), &status, |pid, _| pid == 10, 0, "", NOW).unwrap();
    assert_eq!(live.len(), 1);
    assert_eq!(live[0].pid, 10);
}

// ---- 視窗開著、在等你按確認的夥伴（#1635）----

fn awaiting_os(age_ms: u64) -> FakeOs {
    let mut o = os(
        vec![p(500, 1, switch::MUX_SERVER), p(501, 500, "powershell.exe"), p(502, 501, "claude.exe")],
        &[(500, 9_000), (502, 400)],
        &[(500, 1_000), (501, NOW - age_ms), (502, NOW - age_ms)],
    );
    o.cmd = HashMap::from([(502, "claude.exe --dangerously-skip-permissions -n 小乙".to_string())]);
    o
}

fn awaiting_src() -> Sources {
    let mut s = src(vec![]);
    s.partners = vec![PartnerRef { session_id: String::new(), ..partner("7") }];
    s
}

#[test]
fn 在等確認的夥伴列出一列_附終端編號() {
    let snap = build(&awaiting_os(120_000), &awaiting_src());
    let r = snap.rows.iter().find(|r| r.kind == "awaiting").expect("要列出來");
    assert_eq!((r.name.as_str(), r.pid, r.by_asn, r.term_id.as_deref(), r.session_id.as_deref()), ("小乙", 502, Some(true), Some("7"), None));
    assert_eq!(r.memory_bytes, Some(400));
    assert!(snap.rows.iter().all(|r| r.kind != "resuming"));
    assert_eq!(snap.rows.iter().find(|r| r.kind == "mux").unwrap().inside, Some(1));
}

#[test]
fn 在等確認_名單讀不到_剛開不到三十秒_已有session檔_都不列() {
    let has = |o: &FakeOs, s: &Sources| build(o, s).rows.iter().any(|r| r.kind == "awaiting");
    let mut s = awaiting_src();
    s.claude_ok = false;
    assert!(!has(&awaiting_os(120_000), &s));
    assert!(!has(&awaiting_os(10_000), &awaiting_src()));
    let mut live = awaiting_src();
    live.claude = vec![Window::claude("小乙", Some("idle".into()), "G:/w", 502, NOW, Some("s-1".into()))];
    live.all_sessions = Some(vec![stuck_resume::LiveSess { sid: Some("s-1".into()), pid: 502 }]);
    assert!(!has(&awaiting_os(120_000), &live));
    let mut files = awaiting_src();
    files.all_sessions = Some(vec![stuck_resume::LiveSess { sid: Some("s-1".into()), pid: 502 }]);
    assert!(!has(&awaiting_os(120_000), &files));
}

#[test]
fn 在等確認_有檔但被判不活_或讀不到全部檔_都不列() {
    let has = |s: &Sources| build(&awaiting_os(120_000), s).rows.iter().any(|r| r.kind == "awaiting");
    // 活檔清單（claude）是空的＝這個視窗的檔被判不活；但磁碟上有它的檔。舊邏輯只看活檔清單，會把它列成 awaiting
    let mut dead = awaiting_src();
    dead.claude = vec![];
    dead.all_sessions = Some(vec![stuck_resume::LiveSess { sid: Some("s-1".into()), pid: 502 }]);
    assert!(!has(&dead), "有檔但判不活");
    // 讀不到全部檔：不判斷。舊邏輯不看這個欄位，會列出
    let mut unread = awaiting_src();
    unread.all_sessions = None;
    assert!(!has(&unread), "讀不到全部檔");
    assert!(has(&awaiting_src()), "對照：完全沒有檔才列");
}

#[test]
fn 在等確認的程序不再列成自己開的() {
    let mut s = awaiting_src();
    s.procs = vec![ProcAgent { pid: 502, engine: "claude".into(), model: None, label: None, background: false, hidden: None, detail: None, place_unknown: false, partner_id: None, context: None }];
    s.known = vec![KnownEntry { id: None, name: "小乙".into(), engine: "claude".into(), facts: WindowFacts::default(), seen: 0 }];
    let snap = build(&awaiting_os(120_000), &s);
    assert!(snap.rows.iter().all(|r| r.kind != "process"));
    assert!(snap.known.is_empty());
}

#[test]
fn 已經列成接回中的不重複列成等確認() {
    let mut o = resuming_os(600_000);
    let cmd = format!("claude.exe --resume {SID} -n 小乙");
    o.cmd = HashMap::from([(502, cmd.clone()), (503, cmd)]);
    let snap = build(&o, &resuming_src());
    assert_eq!(snap.rows.iter().filter(|r| r.kind == "resuming").count(), 1);
    assert!(snap.rows.iter().all(|r| r.kind != "awaiting"));
}

// ---- #1909 term：視窗開在哪種終端（只回報，畫面不讀）

/// 原生主控台的真實形狀：claude → cmd → conhost 風格殼 → explorer（父程序已結束，ppid 懸空）
fn native_table() -> Vec<Proc> {
    vec![p(40, 999, "explorer.exe"), p(41, 40, "cmd.exe"), p(42, 41, "claude.exe")]
}

fn mux_table() -> Vec<Proc> {
    vec![p(40, 999, "explorer.exe"), p(50, 40, switch::MUX_SERVER), p(51, 50, "openconsole.exe"), p(52, 51, "claude.exe")]
}

#[test]
fn term_終端服務底下而且對照表認得_是mux() {
    let mut o = os(mux_table(), &[], &[]);
    o.mux_known = vec![52];
    assert_eq!(term_of(&o, &o.table, 52), TERM_MUX);
}

#[test]
fn term_終端服務底下但對照表對不上_是不明() {
    let o = os(mux_table(), &[], &[]);
    assert_eq!(term_of(&o, &o.table, 52), TERM_UNKNOWN, "別人開的終端服務、認不回來的，不能算成 mux 也不能算原生");
}

#[test]
fn term_鏈完整而且沒有終端服務_是原生() {
    let o = os(native_table(), &[], &[]);
    assert_eq!(term_of(&o, &o.table, 42), TERM_NATIVE);
}

#[test]
fn term_鏈追到ppid為0也算完整() {
    let o = os(vec![p(10, 0, "init"), p(11, 10, "bash"), p(12, 11, "claude.exe")], &[], &[]);
    assert_eq!(term_of(&o, &o.table, 12), TERM_NATIVE);
}

#[test]
fn term_程序表空_是不明() {
    let o = os(vec![], &[], &[]);
    assert_eq!(term_of(&o, &o.table, 42), TERM_UNKNOWN);
}

#[test]
fn term_pid不在表裡_是不明() {
    let o = os(native_table(), &[], &[]);
    assert_eq!(term_of(&o, &o.table, 4242), TERM_UNKNOWN);
}

#[test]
fn term_鏈中斷_父程序已不在表裡_是不明() {
    // cmd 的父程序消失、而且 cmd 不是已知系統程序：看不出它往上是什麼，不能算原生
    let o = os(vec![p(41, 777, "cmd.exe"), p(42, 41, "claude.exe")], &[], &[]);
    assert_eq!(term_of(&o, &o.table, 42), TERM_UNKNOWN);
}

#[test]
fn term_沒有任何上層_是不明() {
    let o = os(vec![p(42, 777, "claude.exe")], &[], &[]);
    assert_eq!(term_of(&o, &o.table, 42), TERM_UNKNOWN);
}

#[test]
fn term_pid被重用_父程序比子程序晚建立_是不明() {
    // cmd(41) 其實是 claude 之後才用到這個編號的別人：往上的鏈不可信
    let o = os(native_table(), &[], &[(40, 1_000), (41, 9_000), (42, 5_000)]);
    assert_eq!(term_of(&o, &o.table, 42), TERM_UNKNOWN);
    let ok = os(native_table(), &[], &[(40, 1_000), (41, 2_000), (42, 5_000)]);
    assert_eq!(term_of(&ok, &ok.table, 42), TERM_NATIVE, "對照：時間順序正常就是原生");
}

#[test]
fn term_asn自帶的gui底下_不是原生也不是mux_是不明() {
    let o = os(vec![p(40, 999, "explorer.exe"), p(60, 40, crate::launch::old_window::WEZ_GUI), p(61, 60, "claude.exe")], &[], &[]);
    assert_eq!(term_of(&o, &o.table, 61), TERM_UNKNOWN);
}

#[test]
fn term_清單每列都帶值_夥伴列照判斷_其他列是不明() {
    let mut o = os(native_table(), &[], &[]);
    o.table.push(p(70, 999, "asn.exe"));
    let mut s = src(vec![claude("小東", 42)]);
    s.own_pid = 70;
    let snap = build(&o, &s);
    assert_eq!(snap.rows.iter().find(|r| r.kind == "claude").unwrap().term, TERM_NATIVE);
    assert_eq!(snap.rows.iter().find(|r| r.kind == "asn").unwrap().term, TERM_UNKNOWN, "非夥伴列不套用");
    let json = serde_json::to_value(&snap).unwrap();
    assert_eq!(json["rows"][0]["term"], "native", "序列化的欄位名與值是穩定字串");
}

// ---- #1860 mux_pid：每一列在哪個終端服務底下（畫面排樹只看它）

fn mux_pid_of(snap: &Snapshot, name: &str) -> Option<u32> {
    snap.rows.iter().find(|r| r.name == name).unwrap_or_else(|| panic!("找不到 {name}")).mux_pid
}

/// 兩個終端服務：500 底下 502（小東）、512（西川）；600 底下 602（雯）；原生主控台 42（小乙）不在任何服務底下
fn two_mux_os() -> FakeOs {
    os(
        vec![
            p(40, 999, "explorer.exe"),
            p(41, 40, "cmd.exe"),
            p(42, 41, "claude.exe"),
            p(500, 40, switch::MUX_SERVER),
            p(501, 500, "powershell.exe"),
            p(502, 501, "claude.exe"),
            p(511, 500, "powershell.exe"),
            p(512, 511, "claude.exe"),
            p(600, 40, switch::MUX_SERVER),
            p(601, 600, "powershell.exe"),
            p(602, 601, "claude.exe"),
            p(70, 40, "asn.exe"),
        ],
        &[],
        &[],
    )
}

#[test]
fn mux_pid_夥伴視窗帶它所在終端服務的編號_原生的是空() {
    let o = two_mux_os();
    let mut s = src(vec![claude("小東", 502), claude("西川", 512), claude("雯", 602), claude("小乙", 42)]);
    s.own_pid = 70;
    let snap = build(&o, &s);
    assert_eq!(mux_pid_of(&snap, "小東"), Some(500));
    assert_eq!(mux_pid_of(&snap, "西川"), Some(500));
    assert_eq!(mux_pid_of(&snap, "雯"), Some(600), "多個終端服務：各歸各的");
    assert_eq!(mux_pid_of(&snap, "小乙"), None, "原生主控台不在任何終端服務底下");
    assert_eq!(mux_pid_of(&snap, "ASN"), None, "ASN 本體不歸任何終端服務");
}

#[test]
fn mux_pid_終端服務本身是空_終端面板開在服務裡就帶服務編號() {
    let o = two_mux_os();
    let mut s = src(vec![claude("小東", 502)]);
    s.terms = vec![TermIn { id: "t1".into(), profile: "agy".into(), pid: 600, started_ms: Some(1), cwd: "G:/w".into(), adopted: false }];
    let snap = build(&o, &s);
    for r in snap.rows.iter().filter(|r| r.kind == "mux") {
        assert_eq!(r.mux_pid, None, "終端服務自己不算在誰底下");
    }
    let term = snap.rows.iter().find(|r| r.kind == "terminal").unwrap();
    assert_eq!(term.mux_pid, Some(600), "終端面板的編號就是服務本身");
}

#[test]
fn mux_pid_自己開的前景程式不歸屬任何終端服務() {
    let o = two_mux_os();
    let mut s = src(vec![]);
    s.procs = vec![ProcAgent { pid: 502, engine: "claude".into(), model: None, label: None, background: false, hidden: None, detail: None, place_unknown: false, partner_id: None, context: None }];
    let snap = build(&o, &s);
    let proc_row = snap.rows.iter().find(|r| r.kind == "process").unwrap();
    assert_eq!(proc_row.mux_pid, None);
}

#[test]
fn mux_pid_與inside一致_終端服務的視窗數就是同編號的非process列數() {
    let o = two_mux_os();
    let mut s = src(vec![claude("小東", 502), claude("西川", 512), claude("雯", 602), claude("小乙", 42)]);
    s.terms = vec![TermIn { id: "t1".into(), profile: "agy".into(), pid: 600, started_ms: Some(1), cwd: "G:/w".into(), adopted: false }];
    let snap = build(&o, &s);
    let muxes: Vec<&TaskRow> = snap.rows.iter().filter(|r| r.kind == "mux").collect();
    assert_eq!(muxes.len(), 2);
    for m in muxes {
        let members = snap.rows.iter().filter(|r| r.mux_pid == Some(m.pid) && r.kind != "process").count();
        assert_eq!(m.inside, Some(members), "終端服務 {} 的 inside 要等於 mux_pid 歸給它的列數", m.pid);
    }
    let json = serde_json::to_value(&snap).unwrap();
    let first = json["rows"].as_array().unwrap().iter().find(|r| r["name"] == "小東").unwrap();
    assert_eq!(first["mux_pid"], 500, "序列化的欄位名是穩定字串");
}

/// 一審複看 1：清單帶「重啟中」與「還有幾位沒接回」，欄位名是畫面讀的穩定字串
#[cfg(desktop)]
#[test]
fn _1860f_清單帶重啟狀態_與沒接回的人數() {
    let mut out = serde_json::to_value(build(&two_mux_os(), &src(vec![claude("小東", 502)]))).unwrap();
    let pending: [super::super::mux_watch::Member; 3] = ["甲".into(), "乙".into(), "丙".into()];
    add_restart_state(&mut out, false, &pending, true, false);
    assert_eq!(out["restart_pending"], 3);
    assert_eq!(out["restart_pending_names"], serde_json::json!(["甲", "乙", "丙"]), "畫面等這些名字都接回才放掉重啟中");
    assert_eq!(out["mux_restarting"], false);
    assert_eq!(out["mux_expected"], true, "用終端服務、有代理等著接回：列得出佔位");
    add_restart_state(&mut out, true, &[], false, true);
    assert_eq!((out["restart_pending"].clone(), out["mux_restarting"].clone()), (serde_json::json!(0), serde_json::json!(true)));
    assert_eq!(out["mux_expected"], false, "沒開終端服務模式（Linux）不列佔位，即使有失敗記號");
    assert!(out["rows"].is_array(), "原本的欄位不動");
}

/// 西川複看 B1：mux_expected 跟 use_mux／存下的名單／失敗記號的關聯。只是用終端服務、沒名單沒失敗（服務被正常收掉）→ 假，不能永遠掛著佔位
#[cfg(desktop)]
#[test]
fn _1860f_佔位旗標_看用不用服務_名單_失敗記號() {
    let mut out = serde_json::to_value(build(&two_mux_os(), &src(vec![claude("小東", 502)]))).unwrap();
    let one: Vec<super::super::mux_watch::Member> = vec!["甲".into()];
    let cases: [(bool, &[super::super::mux_watch::Member], bool, bool); 6] = [
        (true, &[], false, false),
        (true, &one, false, true),
        (true, &[], true, true),
        (true, &one, true, true),
        (false, &one, true, false),
        (false, &[], false, false),
    ];
    for (use_mux, pending, failed, want) in cases {
        add_restart_state(&mut out, false, pending, use_mux, failed);
        assert_eq!(out["mux_expected"], want, "use_mux={use_mux} 名單={} 失敗={failed}", pending.len());
    }
}

/// 2470：重啟走完流程後，快照帶這一次的接回結果：接回 甲、乙，沒接回 丙（附原因），識別是這一次（比上一次新）；
/// 上一次留下的結果檔（時間早於這次識別、或別的原因寫的）不算這次
#[cfg(desktop)]
#[test]
fn _2470_重啟後快照帶這一次的接回結果() {
    use super::super::auto_resume::{Failed, Status};
    use super::super::mux_restart::{resume_id, run_steps, Stash};
    let before = resume_id().unwrap_or(0);
    let stale = Status { state: "done", total: 1, resumed: vec!["舊".into()], failed: vec![], at: 1, cause: "重啟", native: vec![], reset: vec![], skipped: vec![] };
    let status_of = std::cell::RefCell::new(serde_json::Value::Null);
    let r = run_steps(
        true,
        &Stash::new(),
        || Some(vec!["甲".into(), "乙".into(), "丙".into()]),
        || Ok(()),
        || Ok(()),
        || Ok(()),
        |_names| {
            // 假的接回：照真的結果檔格式寫「接回 甲、乙；丙沒接回」，時間在識別之後
            let id = resume_id().expect("開始接回前要先蓋識別");
            let st = Status { state: "done", total: 3, resumed: vec!["甲".into(), "乙".into()], failed: vec![Failed { name: "丙".into(), reason: "視窗名不能用，請手動喚醒".into() }], at: id + 5, cause: "重啟", native: vec![], reset: vec![], skipped: vec![] };
            *status_of.borrow_mut() = serde_json::to_value(st).unwrap();
        },
        |_| {},
        &|_| {},
    );
    assert!(r.is_ok());
    let id = resume_id().expect("重啟後有識別");
    assert!(id > before, "識別是這一次的（比上一次新）");
    let mut out = serde_json::json!({});
    add_restart_result(&mut out, Some(id), &status_of.borrow());
    let res = &out["restart_result"];
    assert_eq!((res["id"].clone(), res["state"].clone()), (serde_json::json!(id), serde_json::json!("done")));
    assert_eq!(res["resumed"], serde_json::json!(["甲", "乙"]));
    assert_eq!(res["failed"], serde_json::json!([{ "name": "丙", "reason": "視窗名不能用，請手動喚醒" }]));
    // 上一次留下的結果檔：不能當成這一次
    let mut out2 = serde_json::json!({});
    add_restart_result(&mut out2, Some(id), &serde_json::to_value(stale).unwrap());
    assert_eq!(out2["restart_result"]["state"], "running", "舊結果不算");
    assert_eq!(out2["restart_result"]["resumed"], serde_json::json!([]));
    // 別的原因寫的結果（終端服務中斷）也不算
    let other = Status { state: "done", total: 1, resumed: vec!["丁".into()], failed: vec![], at: id + 9, cause: "共用的終端服務中斷了", native: vec![], reset: vec![], skipped: vec![] };
    let mut out3 = serde_json::json!({});
    add_restart_result(&mut out3, Some(id), &serde_json::to_value(other).unwrap());
    assert_eq!(out3["restart_result"]["resumed"], serde_json::json!([]));
    // 這次執行沒重啟過：不放欄位，畫面照舊判斷
    let mut out4 = serde_json::json!({});
    add_restart_result(&mut out4, None, &status_of.borrow());
    assert!(out4.get("restart_result").is_none());
}

/// 2470：接回結果檔的 at 和重啟識別同單位（都是毫秒，heartbeat::now_ms）。
/// 正式的接回用 RealDeps::now 寫 at，iso_secs 收的也是毫秒；改成別的單位這條會紅，add_restart_result 的 `at >= id` 才不會永遠判成接回中
#[cfg(desktop)]
#[test]
fn _2470_接回結果的時間與重啟識別同單位() {
    let ar = include_str!("../auto_resume.rs");
    let now_fn = ar.split("impl Deps for RealDeps").nth(1).unwrap().split("fn sleep").next().unwrap();
    assert!(now_fn.contains("crate::heartbeat::now_ms()"), "接回結果的 at 要取自毫秒時鐘");
    let mr = include_str!("../mux_restart.rs");
    assert!(mr.contains("begin_resume(crate::heartbeat::now_ms())"), "重啟識別要取自同一個毫秒時鐘");
    assert!(include_str!("../../util/timeutil.rs").contains("pub(crate) fn iso_secs(ms: i64)"), "iso_secs 收的是毫秒，不是秒");
}

/// 2470：collect 讀的是「資料資料夾」裡通知頁用的那份接回結果檔：用接回真的寫檔路徑寫進資料資料夾，讀得到；
/// 傳工作資料夾（或別的資料夾）就讀不到。指令也要把資料資料夾（不是工作資料夾）傳給 collect
#[cfg(desktop)]
#[test]
fn _2470_collect_讀資料資料夾的接回結果檔() {
    use super::super::auto_resume::{write_status, Status};
    let (data, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let id = 1_000;
    let st = Status { state: "done", total: 1, resumed: vec!["甲".into()], failed: vec![], at: id + 1, cause: "重啟", native: vec![], reset: vec![], skipped: vec![] };
    write_status(data.path(), &st);
    let mut ok = serde_json::json!({});
    add_restart_result_from_dir(&mut ok, Some(id), data.path());
    assert_eq!(ok["restart_result"]["state"], "done");
    assert_eq!(ok["restart_result"]["resumed"], serde_json::json!(["甲"]), "資料資料夾讀得到");
    let mut wrong = serde_json::json!({});
    add_restart_result_from_dir(&mut wrong, Some(id), work.path());
    assert_eq!(wrong["restart_result"]["state"], "running", "傳到別的資料夾讀不到，停在接回中");
    assert_eq!(wrong["restart_result"]["resumed"], serde_json::json!([]));
    let src_text = crate::settings::src_scan::prod_source(include_str!("../taskmgr.rs"));
    let c = src_text.split("pub(crate) fn collect(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(c.contains("resume_id()") && c.contains("add_restart_result_from_dir(&mut out, super::mux_restart::resume_id(), data_dir)"), "collect 要讀資料資料夾");
    let lib = crate::settings::src_scan::module_source("lib.rs");
    let cmd = lib.split("async fn task_manager_list").nth(1).unwrap().split("async fn ").next().unwrap();
    assert!(cmd.contains("data_dir) = ") || cmd.contains("data_dir, node)"), "指令要取 data_dir");
    assert!(cmd.contains("app.data_dir.clone()") && cmd.contains("collect(&work_dir, &data_dir,"), "指令要把資料資料夾傳給 collect");
}

/// 2470：這一次、接回還沒做完（state=running）：帶出已接回的名字、狀態是接回中，不能一律當完成
#[cfg(desktop)]
#[test]
fn _2470_這一次接回中_狀態是接回中() {
    use super::super::auto_resume::Status;
    let id = 5_000;
    let st = Status { state: "running", total: 3, resumed: vec!["甲".into()], failed: vec![], at: id + 3, cause: "重啟", native: vec![], reset: vec![], skipped: vec![] };
    let mut out = serde_json::json!({});
    add_restart_result(&mut out, Some(id), &serde_json::to_value(st).unwrap());
    assert_eq!(out["restart_result"]["state"], "running");
    assert_eq!(out["restart_result"]["resumed"], serde_json::json!(["甲"]), "這一次的內容有帶出來，不是空的");
    // 等重新登入、等記憶體也都算還在接回
    for s in ["waiting_login", "paused_memory"] {
        let st = Status { state: if s == "waiting_login" { "waiting_login" } else { "paused_memory" }, total: 1, resumed: vec![], failed: vec![], at: id, cause: "重啟", native: vec![], reset: vec![], skipped: vec![] };
        let mut o = serde_json::json!({});
        add_restart_result(&mut o, Some(id), &serde_json::to_value(st).unwrap());
        assert_eq!(o["restart_result"]["state"], "running", "{s}");
    }
}

/// 2470：沒有重開的夥伴（已經開著、別條路正在開、本人封存）名字與原因一起帶出；舊結果檔沒有這欄也要讀得了
#[cfg(desktop)]
#[test]
fn _2470_沒有重開的夥伴一起帶出() {
    use super::super::auto_resume::{Skipped, Status};
    let id = 7_000;
    let sk = |n: &str, r: &str| Skipped { name: n.into(), reason: r.into() };
    let st = Status { state: "done", total: 1, resumed: vec![], failed: vec![], at: id + 1, cause: "重啟", native: vec![], reset: vec![], skipped: vec![sk("小東", "已經開著"), sk("封存的", "本人封存")] };
    let mut out = serde_json::json!({});
    add_restart_result(&mut out, Some(id), &serde_json::to_value(st).unwrap());
    assert_eq!(out["restart_result"]["skipped"], serde_json::json!([{ "name": "小東", "reason": "已經開著" }, { "name": "封存的", "reason": "本人封存" }]));
    // 舊結果檔沒有 skipped 欄：照常讀，給空陣列
    let old = serde_json::json!({ "state": "done", "total": 1, "resumed": ["甲"], "failed": [], "at": id + 1, "cause": "重啟" });
    let mut o2 = serde_json::json!({});
    add_restart_result(&mut o2, Some(id), &old);
    assert_eq!(o2["restart_result"]["skipped"], serde_json::json!([]));
    assert_eq!(o2["restart_result"]["resumed"], serde_json::json!(["甲"]));
}

/// 西川複看：collect 讀的是真正的存下名單與失敗記號（拿掉就永遠只靠 use_mux，佔位會永久掛著）
#[cfg(desktop)]
#[test]
fn _1860f_collect_用存下的名單與失敗記號() {
    let src_text = crate::settings::src_scan::prod_source(include_str!("../taskmgr.rs"));
    let c = src_text.split("pub(crate) fn collect(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(c.contains("STASH.get()") && c.contains("last_failed()"), "佔位旗標要看名單與失敗記號");
}
