//! 程序→終端的測試（#2479 L1a）。程序表用假的；包裝殼命令列用正式的組法產生。不讀本機的程序與紀錄（讀自己這支測試程序除外）。
use super::*;
use crate::launch::term::TermState;
use crate::launch::local;
use crate::launch::wezterm::{RealFs, RealRunner, WezTermDir, Window};
use std::collections::BTreeMap;

type Svc = TermService<RealRunner, RealFs>;

/// 假的程序來源：程序編號 →（父程序, 程序名, 命令列, 建立時間）
#[derive(Default)]
struct Fake(BTreeMap<u32, (u32, String, Option<String>, Option<u64>)>);

/// 一般程序預設的建立時間：晚於測試裡每一個終端程序
const CHILD_STARTED: u64 = 10_000;

impl Fake {
    fn add(&mut self, pid: u32, ppid: u32, exe: &str, line: Option<&str>) -> &mut Self {
        self.0.insert(pid, (ppid, exe.to_string(), line.map(String::from), Some(CHILD_STARTED)));
        self
    }
    /// 改掉某個程序的建立時間
    fn started(&mut self, pid: u32, at: Option<u64>) -> &mut Self {
        self.0.get_mut(&pid).unwrap().3 = at;
        self
    }
    /// 終端服務或自己視窗的程序
    fn host(&mut self, pid: u32, started: u64) -> &mut Self {
        self.0.insert(pid, (1, "wezterm".to_string(), None, Some(started)));
        self
    }
    fn wrapper(&mut self, pid: u32, ppid: u32, line: &str) -> &mut Self {
        self.add(pid, ppid, "wrapper", Some(line))
    }
}

impl Os for Fake {
    fn cmdline(&self, pid: u32) -> Option<String> {
        self.0.get(&pid)?.2.clone()
    }
    fn processes(&self) -> Vec<Proc> {
        self.0.iter().map(|(pid, p)| Proc { pid: *pid, ppid: p.0, name: p.1.clone() }).collect()
    }
    fn alive(&self, pid: u32) -> bool {
        self.0.contains_key(&pid)
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        self.0.get(&pid)?.3
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn terminate(&self, _pid: u32) -> Result<(), String> {
        Err("測試不結束程序".into())
    }
}

fn argv() -> Vec<String> {
    vec!["claude".to_string(), "--model".to_string(), "opus".to_string()]
}

fn ps_line(nonce: &str) -> String {
    local::win_cmdline(&local::mux_wrapped_argv_env(&argv(), nonce, None, &[]))
}

fn sh_line(nonce: &str) -> String {
    local::win_cmdline(&local::mux_wrapped_argv_sh(&argv(), nonce, &[]))
}

fn service() -> (tempfile::TempDir, Svc) {
    let d = tempfile::tempdir().unwrap();
    let dir = WezTermDir { gui: Some("g".into()), cli: "c".into() };
    let svc = TermService::fixed(dir, d.path().join("cfg.lua"), d.path().join("t.json"), d.path().into(), RealRunner, RealFs);
    (d, svc)
}

/// 放一列進對照表；`host`＝（終端服務或自己視窗的程序編號, 建立時間, 是不是共用服務）。標題故意全部同名
fn add_row(svc: &Svc, id: &str, host: (u32, Option<u64>, bool), nonce: Option<&str>) {
    let (gui_pid, started_ms, mux) = host;
    svc.inner.lock().unwrap().sessions.push(Session {
        id: id.to_string(),
        profile: "claude".to_string(),
        window: Window { gui_pid, sock: "sock".into(), started_ms, mux },
        pane_id: 1,
        workspace: format!("asn-{id}"),
        title: format!("ASN:{id} 小乙"),
        cwd: String::new(),
        send_granted: true,
        kind: "claude".to_string(),
        engine: String::new(),
        session_id: None,
        exit_nonce: nonce.map(String::from),
        partner_id: None,
    });
}

fn key(text: &str) -> Option<TermId> {
    Some(TermId(text.to_string()))
}

#[test]
fn _2479_l1_程序對到終端看暗號與服務_兩個同名窗格各認各的_對不到回none() {
    for wrap in [ps_line as fn(&str) -> String, sh_line] {
        let (_d, svc) = service();
        add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
        add_row(&svc, "2", (100, Some(1000), true), Some("bbbb"));
        let mut os = Fake::default();
        os.host(100, 1000).host(500, 5000);
        os.wrapper(200, 100, &wrap("aaaa")).add(201, 200, "claude.exe", Some("claude"));
        os.wrapper(300, 100, &wrap("bbbb")).add(301, 300, "claude.exe", Some("claude"));
        assert_eq!(svc.term_of_process(&os, 201), key("1:100:1000"));
        assert_eq!(svc.term_of_process(&os, 301), key("2:100:1000"));
        assert_eq!(svc.term_of_process(&os, 200), key("1:100:1000"), "包裝殼自己也算在那一格");
        // 暗號不在表上
        os.wrapper(400, 100, &wrap("cccc")).add(401, 400, "claude.exe", Some("claude"));
        assert_eq!(svc.term_of_process(&os, 401), None);
        // 暗號對、但掛在別的服務底下
        os.wrapper(510, 500, &wrap("aaaa")).add(511, 510, "claude.exe", Some("claude"));
        assert_eq!(svc.term_of_process(&os, 511), None);
        // 服務底下沒有包裝殼的程序、不存在的程序
        os.add(600, 100, "claude.exe", Some("claude"));
        assert_eq!(svc.term_of_process(&os, 600), None);
        assert_eq!(svc.term_of_process(&os, 999), None);
        // 同一個服務編號、建立時間不同
        os.host(100, 999);
        assert_eq!(svc.term_of_process(&os, 201), None);
    }
}

#[test]
fn _8955_agy_列認得程序_代號寫得進去_但不算夥伴窗格() {
    let (_d, mut svc) = service();
    svc.set_use_mux(true);
    add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
    {
        let mut g = svc.inner.lock().unwrap();
        g.sessions[0].profile = "agy".into();
        g.sessions[0].kind = String::new();
    }
    let mut os = Fake::default();
    os.host(100, 1000);
    os.wrapper(200, 100, &ps_line("aaaa")).add(201, 200, "agy.exe", None);
    let who: PartnerId = "p_00000000000000000001".parse().unwrap();
    svc.note_partners(&os, &[TermSeen { pid: 201, session: None, partner: who.clone(), waiting: false }]).unwrap();
    assert_eq!(svc.row_partners(), [("1".to_string(), who.clone())]);
    assert_eq!(svc.mux_row_of_process(&os, 201), None);
    assert!(!svc.in_service_of_partner(Some(&who)));
    assert_eq!(svc.partner_term_state(Some(&who)).state, TermState::Gone);
    assert_eq!(svc.partner_term_counts(), (0, 0));
    assert_eq!(svc.list().len(), 1, "終端面板照舊列著");
}

#[test]
fn _2479_認到的代號記到程序所在的那一列_一位只記一列_有存檔() {
    let (d, svc) = service();
    add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
    add_row(&svc, "2", (100, Some(1000), true), Some("bbbb"));
    let mut os = Fake::default();
    os.host(100, 1000);
    os.wrapper(200, 100, &ps_line("aaaa")).add(201, 200, "claude.exe", Some("claude"));
    os.wrapper(300, 100, &ps_line("bbbb")).add(301, 300, "claude.exe", Some("claude"));
    let who: PartnerId = "p_00000000000000000001".parse().unwrap();
    let held = |svc: &Svc| svc.inner.lock().unwrap().sessions.iter().map(|s| s.partner_id.clone()).collect::<Vec<_>>();
    let at = |pid: u32, session: Option<&str>, partner: &PartnerId| TermSeen { pid, session: session.map(String::from), partner: partner.clone(), waiting: false };
    svc.note_partners(&os, &[at(201, None, &who), at(999, Some("沒有列帶著它"), &"p_00000000000000000002".parse().unwrap())]).unwrap();
    assert_eq!(held(&svc), [Some(who.clone()), None], "只記到認得出的那一列");
    let saved = std::fs::read_to_string(d.path().join("t.json")).unwrap();
    assert!(saved.contains("p_00000000000000000001") && !saved.contains("p_00000000000000000002"), "{saved}");
    // 同一位換到另一個窗格：舊列清掉
    svc.note_partners(&os, &[at(301, None, &who)]).unwrap();
    assert_eq!(held(&svc), [None, Some(who.clone())]);
    // 沒有程序可看的：照開窗時帶的對話編號
    svc.inner.lock().unwrap().sessions[0].session_id = Some("thread-1".into());
    svc.note_partners(&os, &[at(0, Some("thread-1"), &who)]).unwrap();
    assert_eq!(held(&svc), [Some(who), None]);
}

#[test]
fn _2479_l1_往上最多八層找包裝殼() {
    let (_d, svc) = service();
    add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
    let mut os = Fake::default();
    os.host(100, 1000).wrapper(200, 100, &ps_line("aaaa"));
    // 201 的上一層是包裝殼；208 往上第 8 層是包裝殼，209 是第 9 層
    for pid in 201..=209 {
        os.add(pid, pid - 1, "cmd.exe", Some("cmd.exe"));
    }
    assert_eq!(svc.term_of_process(&os, 208), key("1:100:1000"));
    assert_eq!(svc.term_of_process(&os, 209), None);
}

#[test]
fn _2479_l1_巢狀程序回none_母窗格不算子程序的() {
    let (_d, mut svc) = service();
    add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
    let mut os = Fake::default();
    os.host(100, 1000).wrapper(200, 100, &ps_line("aaaa"));
    os.add(201, 200, "claude.exe", Some("claude"));
    assert_eq!(svc.term_of_process(&os, 201), key("1:100:1000"), "對照：母程序照認");
    // 同一個引擎：claude 底下經殼層再開一個 claude
    os.add(210, 201, "cmd.exe", Some("cmd.exe /c claude")).add(211, 210, "claude.exe", Some("claude -p"));
    assert_eq!(svc.term_of_process(&os, 211), None, "同引擎");
    assert_eq!(svc.term_of_process(&os, 210), None, "子程序開的殼層也不算母窗格的");
    // 別的引擎
    os.add(220, 200, "codex.exe", Some("codex")).add(221, 220, "claude.exe", Some("claude"));
    assert_eq!(svc.term_of_process(&os, 221), None, "別引擎");
    // 執行環境跑引擎腳本；一般腳本照認
    os.add(230, 200, "node.exe", Some("node C:/n/node_modules/@openai/codex/bin/codex.js")).add(231, 230, "claude.exe", Some("claude"));
    assert_eq!(svc.term_of_process(&os, 231), None, "執行環境跑引擎");
    os.add(240, 200, "node.exe", Some("node C:/w/start.js")).add(241, 240, "claude.exe", Some("claude"));
    assert_eq!(svc.term_of_process(&os, 241), key("1:100:1000"), "對照：看得出不是引擎");
    // 執行環境的命令列讀不到：判不出來
    os.add(250, 200, "node.exe", None).add(251, 250, "claude.exe", Some("claude"));
    assert_eq!(svc.term_of_process(&os, 251), None, "判不出是不是引擎");
    // 中途程序有工作階段紀錄
    os.add(260, 200, "cmd.exe", Some("cmd.exe")).add(261, 260, "claude.exe", Some("claude"));
    assert_eq!(svc.term_of_process(&os, 261), key("1:100:1000"), "對照：沒有紀錄時照認");
    svc.session_pids = Arc::new(|| vec![260]);
    assert_eq!(svc.term_of_process(&os, 261), None, "工作階段紀錄");
    // 起點自己有紀錄不影響
    svc.session_pids = Arc::new(|| vec![201]);
    assert_eq!(svc.term_of_process(&os, 201), key("1:100:1000"));
    // 包裝殼那一層不算中途程序
    svc.session_pids = Arc::new(|| vec![200]);
    assert_eq!(svc.term_of_process(&os, 261), key("1:100:1000"), "包裝殼那一層除外");
}

#[test]
fn _2479_l1_起點早於包裝殼回none() {
    let (_d, svc) = service();
    add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
    let mut os = Fake::default();
    os.host(100, 1000).wrapper(200, 100, &ps_line("aaaa")).add(201, 200, "claude.exe", Some("claude"));
    os.started(200, Some(3000)).started(201, Some(2999));
    assert_eq!(svc.term_of_process(&os, 201), None);
    os.started(201, Some(3000));
    assert_eq!(svc.term_of_process(&os, 201), key("1:100:1000"), "對照：同一刻建立照認");
}

#[test]
fn _2479_l1_父子鏈每一段子不早於父_建立時間讀不到回none() {
    let (_d, svc) = service();
    add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
    let mut os = Fake::default();
    // 終端服務 100 → 一般殼層 150 → 包裝殼 200 → 一般殼層 201 → 起點 202
    os.host(100, 1000).add(150, 100, "cmd.exe", Some("cmd.exe")).wrapper(200, 150, &ps_line("aaaa"));
    os.add(201, 200, "cmd.exe", Some("cmd.exe")).add(202, 201, "claude.exe", Some("claude"));
    // 終端服務更上面的程序不在要核對的範圍
    os.add(1, 0, "explorer.exe", None);
    assert_eq!(svc.term_of_process(&os, 202), key("1:100:1000"), "對照：包裝殼上下各有一般殼層照認");
    // （程序, 它父程序的建立時間）
    for (pid, parent) in [(202, CHILD_STARTED), (201, CHILD_STARTED), (200, CHILD_STARTED), (150, 1000)] {
        os.started(pid, Some(parent - 1));
        assert_eq!(svc.term_of_process(&os, 202), None, "子早於父：{pid}");
        os.started(pid, None);
        assert_eq!(svc.term_of_process(&os, 202), None, "建立時間讀不到：{pid}");
        os.started(pid, Some(CHILD_STARTED));
        assert_eq!(svc.term_of_process(&os, 202), key("1:100:1000"), "對照：改回後照認：{pid}");
    }
}

/// 終端服務 → 第一列的包裝殼 200 → 中途程序 201 → 子程序 210（命令列是包裝殼的樣子、帶 `nonce`）→ 起點 211
fn assert_checked_above_marked_child(nonce: &str) {
    for wrap in [ps_line as fn(&str) -> String, sh_line] {
        let (_d, mut svc) = service();
        add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
        add_row(&svc, "2", (100, Some(1000), true), Some("bbbb"));
        let mut os = Fake::default();
        os.host(100, 1000).wrapper(200, 100, &wrap("aaaa")).add(201, 200, "claude.exe", Some("claude"));
        os.wrapper(210, 201, &wrap(nonce)).add(211, 210, "claude.exe", Some("claude"));
        assert_eq!(svc.term_of_process(&os, 201), key("1:100:1000"), "對照：起點是夥伴程序照認");
        assert_eq!(svc.term_of_process(&os, 211), None, "中途有引擎程序");
        os.add(201, 200, "node.exe", None);
        assert_eq!(svc.term_of_process(&os, 211), None, "中途有判不出來的執行環境程序");
        os.add(201, 200, "cmd.exe", Some("cmd.exe"));
        svc.session_pids = Arc::new(|| vec![201]);
        assert_eq!(svc.term_of_process(&os, 211), None, "中途程序有工作階段紀錄");
    }
}

#[test]
fn _2479_l1_中途子程序帶別列暗號字樣_往上到終端服務都要核對() {
    assert_checked_above_marked_child("bbbb");
}

#[test]
fn _2479_l1_中途子程序帶自己列暗號字樣_往上到終端服務都要核對() {
    assert_checked_above_marked_child("aaaa");
}

#[test]
fn _2479_l1_sh包裝殼腳本後要接固定參數() {
    let (_d, svc) = service();
    add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
    let full = local::mux_wrapped_argv_sh(&argv(), "aaaa", &[]);
    let other = [&full[..3], &["other".to_string()], &full[4..]].concat();
    let mut os = Fake::default();
    os.host(100, 1000).add(201, 200, "claude.exe", Some("claude"));
    for (args, want) in [(&full[..], key("1:100:1000")), (&other[..], None), (&full[..3], None)] {
        os.wrapper(200, 100, &local::win_cmdline(args));
        assert_eq!(svc.term_of_process(&os, 201), want, "第 4 個參數：{:?}", args.get(3));
    }
}

#[test]
fn _2479_l1_自己視窗多開分頁各認各的_沒暗號回none_多列不猜() {
    let (_d, svc) = service();
    add_row(&svc, "9", (600, Some(2000), false), Some("aaaa"));
    let mut os = Fake::default();
    os.host(600, 2000);
    os.wrapper(610, 600, &ps_line("aaaa")).add(611, 610, "claude.exe", Some("claude"));
    os.wrapper(620, 600, &ps_line("bbbb")).add(621, 620, "claude.exe", Some("claude"));
    // 使用者自己在同一個視窗多開的分頁
    os.add(630, 600, "powershell.exe", Some("powershell.exe")).add(631, 630, "claude.exe", Some("claude"));
    assert_eq!(svc.term_of_process(&os, 611), key("9:600:2000"));
    assert_eq!(svc.term_of_process(&os, 621), None, "別的分頁（表上沒有它的暗號）不得對到這一列");
    assert_eq!(svc.term_of_process(&os, 631), None, "沒有包裝殼的分頁不得對到這一列");
    assert_eq!(svc.term_of_process(&os, 600), None, "視窗程序本身沒有暗號");
    add_row(&svc, "10", (600, Some(2000), false), Some("bbbb"));
    assert_eq!(svc.term_of_process(&os, 611), key("9:600:2000"));
    assert_eq!(svc.term_of_process(&os, 621), key("10:600:2000"), "同一個視窗的兩個分頁各認各的");
    assert_eq!(svc.term_of_process(&os, 631), None);
    // 兩列同暗號同視窗：不猜
    add_row(&svc, "11", (600, Some(2000), false), Some("aaaa"));
    assert_eq!(svc.term_of_process(&os, 611), None);
    // 舊列沒有暗號：認不到
    let (_d2, old) = service();
    add_row(&old, "9", (600, Some(2000), false), None);
    assert_eq!(old.term_of_process(&os, 611), None);
    assert_eq!(old.term_of_process(&os, 631), None);
}

#[test]
fn _2479_l1_終端代號等於term_key_沒建立時間回none() {
    let (_d, svc) = service();
    add_row(&svc, "7", (4100, Some(1000), true), Some("aaaa"));
    add_row(&svc, "8", (4200, None, true), Some("bbbb"));
    let mut os = Fake::default();
    os.host(4100, 1000).host(4200, 3000);
    os.wrapper(200, 4100, &ps_line("aaaa")).wrapper(300, 4200, &ps_line("bbbb"));
    let got = svc.term_of_process(&os, 200).expect("認得到");
    let row = PartnerRef { id: "7".into(), name: "小乙".into(), session_id: String::new(), mux: true, gui_pid: 4100, started_ms: Some(1000), cwd: String::new() };
    assert_eq!(Some(got.clone()), row.term_key());
    assert_eq!(svc.row_of_term(&got), Some("7".to_string()));
    assert_eq!(svc.term_of_process(&os, 300), None, "沒記建立時間");
    // 建立時間查不到、列也沒記：一樣沒有鍵
    os.0.get_mut(&4200).unwrap().3 = None;
    assert_eq!(svc.term_of_process(&os, 300), None);
    assert_eq!(svc.row_of_term(&TermId("7:4100:999".into())), None);
    assert_eq!(svc.row_of_term(&TermId("8:4200:3000".into())), None);
    // 暫時接不回的列不算
    svc.inner.lock().unwrap().parked.push(super::super::StoreTerm {
        id: "12".into(),
        profile: "claude".into(),
        pid: 4100,
        started_ms: Some(1000),
        pane_id: 2,
        workspace: "asn-12".into(),
        title: "ASN:12 小乙".into(),
        cwd: String::new(),
        send_granted: true,
        kind: "claude".into(),
        engine: String::new(),
        session_id: None,
        mux: true,
        exit_nonce: Some("dddd".into()),
        partner_id: None,
    });
    assert_eq!(svc.row_of_term(&TermId("12:4100:1000".into())), None);
}

/// 切換、關閉、工作管理員找共用終端窗格（`switch::RealOs::mux_session_of`）問的就是這一支
#[test]
fn _2479_l1_共用終端窗格照程序認_自己視窗與非夥伴的列_開關關著都不算() {
    let (_d, mut svc) = service();
    add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
    add_row(&svc, "2", (100, Some(1000), true), Some("bbbb"));
    add_row(&svc, "3", (600, Some(2000), false), Some("cccc"));
    add_row(&svc, "4", (100, Some(1000), true), Some("dddd"));
    svc.inner.lock().unwrap().sessions[3].kind = String::new();
    let mut os = Fake::default();
    os.host(100, 1000).host(600, 2000);
    for (shell, nonce, host) in [(200, "aaaa", 100), (300, "bbbb", 100), (610, "cccc", 600), (400, "dddd", 100)] {
        os.wrapper(shell, host, &ps_line(nonce)).add(shell + 1, shell, "claude.exe", Some("claude"));
    }
    assert_eq!(svc.mux_row_of_process(&os, 201), None, "沒開共用終端模式");
    svc.set_use_mux(true);
    assert_eq!(svc.mux_row_of_process(&os, 201), Some("1".to_string()));
    assert_eq!(svc.mux_row_of_process(&os, 301), Some("2".to_string()), "兩個同標題的窗格各認各的");
    assert_eq!(svc.mux_row_of_process(&os, 611), None, "自己視窗的列不是共用終端窗格");
    assert_eq!(svc.mux_row_of_process(&os, 401), None, "不是夥伴視窗的列");
    assert_eq!(svc.mux_row_of_process(&os, 999), None);
    svc.inner.lock().unwrap().sessions[3].profile = "pi".into();
    assert_eq!(svc.mux_row_of_process(&os, 401), Some("4".to_string()), "#8314：pi 的列沒有種類也是夥伴窗格");
}

#[test]
fn _2479_l1_詳情的終端狀態照程序認列_暫時接不回的列也認得() {
    let (_d, mut svc) = service();
    svc.set_use_mux(true);
    add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
    add_row(&svc, "3", (600, Some(2000), false), Some("cccc"));
    svc.inner.lock().unwrap().parked.push(super::super::StoreTerm {
        id: "2".into(),
        profile: "claude".into(),
        pid: 100,
        started_ms: Some(1000),
        pane_id: 2,
        workspace: "asn-2".into(),
        title: "ASN:2 小乙".into(),
        cwd: String::new(),
        send_granted: true,
        kind: "claude".into(),
        engine: String::new(),
        session_id: None,
        mux: true,
        exit_nonce: Some("bbbb".into()),
        partner_id: None,
    });
    let mut os = Fake::default();
    os.host(100, 1000).host(600, 2000);
    for (shell, nonce, host) in [(200, "aaaa", 100), (300, "bbbb", 100), (610, "cccc", 600), (400, "dddd", 100)] {
        os.wrapper(shell, host, &ps_line(nonce)).add(shell + 1, shell, "claude.exe", Some("claude"));
    }
    let state = |pid| svc.partner_term_state_for_info(svc.term_of_process_with_parked(&os, pid).as_ref()).state;
    assert_eq!(state(201), TermState::Ok);
    assert_eq!(state(301), TermState::Waiting, "暫時接不回");
    assert_eq!(state(611), TermState::Gone, "自己視窗的列不在共用終端服務裡");
    assert_eq!(state(401), TermState::Gone, "對照表認不出");
    assert_eq!(svc.term_of_process(&os, 301), None, "暫時接不回的列只有查狀態認得");
    assert_eq!(svc.mux_row_of_process(&os, 301), None);
}

/// 照程序認（Claude 走的路）：等本人按確認的視窗與暫時接不回的列只記在看畫面那份，列上不寫；同一列進到對話才寫上
#[test]
fn _2479_看畫面_等確認與暫時接不回的列照程序認到_代號不寫到列上() {
    let (_d, mut svc) = service();
    svc.set_use_mux(true);
    add_row(&svc, "1", (100, Some(1000), true), Some("aaaa"));
    let parked = |id: &str, nonce: &str| super::super::StoreTerm {
        id: id.into(),
        profile: "claude".into(),
        pid: 100,
        started_ms: Some(1000),
        pane_id: 2,
        workspace: format!("asn-{id}"),
        title: format!("ASN:{id} 小乙"),
        cwd: String::new(),
        send_granted: true,
        kind: "claude".into(),
        engine: String::new(),
        session_id: None,
        mux: true,
        exit_nonce: Some(nonce.into()),
        partner_id: None,
    };
    svc.inner.lock().unwrap().parked.push(parked("2", "bbbb"));
    let mut os = Fake::default();
    os.host(100, 1000);
    os.wrapper(200, 100, &ps_line("aaaa")).add(201, 200, "claude.exe", Some("claude"));
    os.wrapper(300, 100, &ps_line("bbbb")).add(301, 300, "claude.exe", Some("claude"));
    let first: PartnerId = "p_00000000000000000001".parse().unwrap();
    let second: PartnerId = "p_00000000000000000002".parse().unwrap();
    let at = |pid: u32, partner: &PartnerId, waiting: bool| TermSeen { pid, session: None, partner: partner.clone(), waiting };
    let state = |svc: &Svc, id: &PartnerId| svc.partner_term_state(Some(id)).state;
    svc.note_partners(&os, &[at(201, &first, true), at(301, &second, false)]).unwrap();
    assert_eq!((state(&svc, &first), state(&svc, &second)), (TermState::Ok, TermState::Waiting));
    assert!(svc.in_service_of_partner(Some(&first)));
    assert!(!svc.in_service_of_partner(Some(&second)), "還沒接回，終端鈕不能按");
    let on_rows = |svc: &Svc| {
        let g = svc.inner.lock().unwrap();
        (g.sessions.iter().all(|s| s.partner_id.is_none()), g.parked.iter().all(|t| t.partner_id.is_none()))
    };
    assert_eq!(on_rows(&svc), (true, true), "兩種都不寫到列上");
    svc.note_partners(&os, &[at(201, &first, false)]).unwrap();
    assert_eq!(svc.inner.lock().unwrap().sessions[0].partner_id, Some(first.clone()));
    assert_eq!((state(&svc, &first), state(&svc, &second)), (TermState::Ok, TermState::Gone), "看畫面那份每次整份換掉");
}

#[test]
fn _2479_l1_linux讀proc_注入根路徑() {
    let d = tempfile::tempdir().unwrap();
    let put = |pid: &str, stat: &str, comm: &str, cmdline: &[u8]| {
        let p = d.path().join(pid);
        std::fs::create_dir_all(&p).unwrap();
        std::fs::write(p.join("stat"), stat).unwrap();
        std::fs::write(p.join("comm"), comm).unwrap();
        std::fs::write(p.join("cmdline"), cmdline).unwrap();
    };
    // 空白、引號、空字串、結尾反斜線、換行都要原樣拆得回
    let command: Vec<String> = ["claude", "a b", "say \"hi\"", "", "tail\\", "第一行\n第二行"].iter().map(|s| s.to_string()).collect();
    let wrapped = local::mux_wrapped_argv_sh(&command, "aaaa", &[]);
    let raw: Vec<u8> = wrapped.iter().flat_map(|a| a.bytes().chain(std::iter::once(0))).collect();
    put("100", "100 (wez (mux) server) S 1 100 100 0", "wezterm-mux-ser\n", b"wezterm-mux-server\0");
    put("200", "200 (sh) S 100 200 100 0", "sh\n", &raw);
    put("201", "201 (Claude) S 200 200 100 0", "Claude\n", b"claude\0");
    put("300", "300 (kworker) S 2 0 0 0", "kworker\n", b"");
    std::fs::create_dir_all(d.path().join("self")).unwrap();
    std::fs::write(d.path().join("self").join("stat"), "1 (x) S 0").unwrap();
    let os = ProcOs::at(d.path().to_path_buf());
    let mut table: Vec<(u32, u32, String)> = os.processes().into_iter().map(|p| (p.pid, p.ppid, p.name)).collect();
    table.sort();
    let want = [(100, 1, "wezterm-mux-ser"), (200, 100, "sh"), (201, 200, "claude"), (300, 2, "kworker")];
    assert_eq!(table, want.map(|(a, b, c)| (a, b, c.to_string())));
    assert_eq!(switch::parse_cmdline(&os.cmdline(200).unwrap()), wrapped);
    assert_eq!(wrapper_script(&os.cmdline(200).unwrap()).as_ref(), Some(&wrapped[2]), "包裝腳本整段拿得回來");
    assert_eq!(os.cmdline(300), None, "空的命令列＝讀不到");
    assert_eq!(os.cmdline(999), None);
    let own = std::process::id();
    assert!(os.alive(own));
    assert!(!os.alive(0));
    // 只有這兩種系統查得到建立時間
    #[cfg(any(windows, target_os = "linux"))]
    {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
        let started = os.started_ms(own).expect("自己的建立時間查得到");
        assert!(started <= now && now - started < 86_400_000, "建立時間落在最近一天內：{started}／{now}");
    }
    assert_eq!(os.started_ms(0), None);
}

mod pi { include!("term_ident_pi_tests.rs"); }
