use super::*;

#[test]
fn partner_sync_回應的_dropped_只收字串_沒有或壞格式就是空() {
    assert!(parse_dropped(&json!({"ok": true, "partners": []})).is_empty());
    assert!(parse_dropped(&json!({"dropped": "x"})).is_empty());
    assert_eq!(parse_dropped(&json!({"dropped": ["甲", 3, null, "", "乙"]})), vec!["甲".to_string(), "".to_string(), "乙".to_string()]);
}

#[test]
fn 名單頂層帶_used_legacy_env_而且是陣列() {
    let body = with_legacy_env(roster_body(&[], None, Value::Null), vec![]);
    assert_eq!(body["used_legacy_env"], json!([]), "沒用到舊名也要送空陣列");
    let body = with_legacy_env(roster_body(&[], None, Value::Null), vec!["IRORI_RELAY_ID".into(), "IRORI_RELAY_URL".into()]);
    assert_eq!(body["used_legacy_env"], json!(["IRORI_RELAY_ID", "IRORI_RELAY_URL"]));
    assert!(body["agents"].as_array().unwrap().iter().all(|a| a.get("used_legacy_env").is_none()), "不放在每位代理");
}

#[test]
fn 名單說明與舊版逐字相同() {
    let 對照: [(&str, &str); 10] = [
        ("permission", "等你回答：權限"),
        ("trust", "等你回答：信任資料夾"),
        ("bypass_warning", "卡在略過權限警告"),
        ("login", "需要登入"),
        ("usage_limit", "額度用完"),
        ("usage_menu", "額度用完：等你選"),
        ("question", "等你回答：問題"),
        ("question_view", "等你回答：問題"),
        ("attention", "需要人工確認"),
        ("held_message", "等你確認：外來訊息"),
    ];
    for (代號, 字) in 對照 {
        assert_eq!(screen_label(代號), Some(字), "代號 {代號} 的說明跟舊版不同");
    }
    assert_eq!(screen_label(""), None);
    assert_eq!(screen_label("unknown_code"), None);
}

fn put(d: &Path, pid: u32, v: Value) {
    std::fs::write(d.join(format!("{pid}.json")), v.to_string()).unwrap();
}

#[test]
fn 最後活動時間_在忙記成現在_收信時間保留_離開名單的不留_不改原表() {
    let id = |n: u8| format!("p_{n:020x}").parse::<PartnerId>().unwrap();
    let mut ws = [Window::claude("甲", Some("busy".into()), "", 1, 0, None), Window::claude("乙", Some("idle".into()), "", 2, 0, None), Window::claude("丙", Some("waiting".into()), "", 3, 0, None)];
    for (n, w) in ws.iter_mut().enumerate() {
        w.partner_id = Some(id(n as u8));
    }
    let prev: HashMap<PartnerId, u64> = [(id(0), 50), (id(1), 70), (id(9), 90)].into();
    let m = active_marks(&prev, &ws, 100);
    assert_eq!(m, [(id(0), 100), (id(1), 70)].into(), "等人回答（waiting）不算忙");
    assert_eq!(prev.len(), 3, "原表不動");
    let body = json!({"agents":[{"name":"甲"},{"name":"乙"},{"name":"丙"},{"name":"pi · MiniMax #9"}],"launcher":null});
    let marked = with_active(body, &ws, &m);
    assert_eq!(marked, json!({"agents":[{"name":"甲","active_at":100},{"name":"乙","active_at":70},{"name":"丙"},{"name":"pi · MiniMax #9"}],"launcher":null}));
    assert_eq!(with_active(json!({"x":1}), &ws, &m), json!({"x":1}), "沒有 agents 不動");
}

#[test]
fn 只留活著的互動式_cli_視窗_排除收發室與壞檔() {
    let d = tempfile::tempdir().unwrap();
    put(d.path(), 101, json!({"pid":101,"name":"T-甲","cwd":"D:\\x\\proj","status":"idle","kind":"interactive","entrypoint":"cli","updatedAt":50}));
    put(d.path(), 102, json!({"pid":102,"name":"T-乙","cwd":"/home/u/work/","status":"busy","entrypoint":"cli"}));
    put(d.path(), 103, json!({"pid":103,"name":"T-死了","entrypoint":"cli"}));
    put(d.path(), 104, json!({"pid":104,"name":"T-背景","kind":"background","entrypoint":"cli"}));
    put(d.path(), 105, json!({"pid":105,"name":"T-sdk","entrypoint":"sdk-cli"}));
    put(d.path(), 106, json!({"pid":106,"name":"","entrypoint":"cli"}));
    put(d.path(), 107, json!({"pid":999,"name":"T-檔名對不上","entrypoint":"cli"}));
    put(d.path(), 108, json!({"pid":108,"name":"T-收發室","entrypoint":"cli"}));
    put(d.path(), 109, json!({"pid":109,"name":"worker","entrypoint":"cli"}));
    std::fs::write(d.path().join("110.json"), "{壞").unwrap();
    std::fs::write(d.path().join("notes.txt"), "x").unwrap();
    let alive = |p: u32| p != 103;
    let ws = read_sessions(d.path(), alive, 109, "T-收發室").unwrap();
    assert_eq!(ws.iter().map(|w| w.name.as_str()).collect::<Vec<_>>(), vec!["T-乙", "T-甲"]);
    assert_eq!(ws[1].cwd_label(), "proj");
    assert_eq!(ws[0].cwd_label(), "work");
    assert!(ws[0].is_busy() && !ws[1].is_busy());
    assert_eq!(ws[1].updated_at, 50);
}

#[test]
fn 讀得到_session_編號_沒有或空白就是_none() {
    let d = tempfile::tempdir().unwrap();
    put(d.path(), 201, json!({"pid":201,"name":"T-有","entrypoint":"cli","sessionId":" 11111111-aaaa "}));
    put(d.path(), 202, json!({"pid":202,"name":"T-無","entrypoint":"cli"}));
    put(d.path(), 203, json!({"pid":203,"name":"T-空","entrypoint":"cli","sessionId":"  "}));
    let ws = read_sessions(d.path(), |_| true, 0, "x").unwrap();
    let by = |n: &str| ws.iter().find(|w| w.name == n).unwrap().session_id.clone();
    assert_eq!(by("T-有").as_deref(), Some("11111111-aaaa"));
    assert_eq!(by("T-無"), None);
    assert_eq!(by("T-空"), None);
}

fn put_status(d: &Path, sid: &str, v: Value) {
    std::fs::write(d.join(format!("{sid}.json")), v.to_string()).unwrap();
}

fn win(sid: &str, status: &str) -> Window {
    Window::claude("T-甲", Some(status.into()), "", 1, 0, Some(sid.into()))
}

// ---- 主控台視窗是否隱藏（hidden）：假的視窗與程序表，沿用 find_for ----
use crate::launch::console_resolve::{ConsoleOs, ConsoleWin};
use crate::launch::switch::Proc;

struct FakeOs {
    console: Vec<(u32, bool)>,
    wt: Vec<(u32, bool)>,
    procs: Vec<Proc>,
}
impl ConsoleOs for FakeOs {
    fn find_console(&self, pid: u32) -> Option<ConsoleWin> {
        let v: Vec<_> = self.console.iter().filter(|(p, _)| *p == pid).collect();
        (v.len() == 1).then(|| ConsoleWin { hwnd: 0, visible: v[0].1 })
    }
    fn find_wt_windows(&self, wt_pid: u32) -> Vec<ConsoleWin> {
        self.wt.iter().filter(|(p, _)| *p == wt_pid).map(|(_, v)| ConsoleWin { hwnd: 0, visible: *v }).collect()
    }
    fn table(&self) -> Vec<Proc> {
        self.procs.clone()
    }
    fn own_pid(&self) -> u32 {
        900
    }
}
fn pr(pid: u32, ppid: u32, exe: &str) -> Proc {
    Proc { pid, ppid, name: exe.into() }
}
fn base_procs() -> Vec<Proc> {
    vec![
        pr(4, 0, "system"),
        pr(100, 4, "explorer.exe"),
        pr(900, 100, "asn.exe"),
        // 自己擁有視窗：claude.exe(10)；ASN 開窗：powershell.exe(20) 包著 claude.exe(21)，視窗是殼的
        pr(10, 100, "claude.exe"),
        pr(20, 100, "powershell.exe"),
        pr(21, 20, "claude.exe"),
        // Windows Terminal(30)：一個分頁（OpenConsole 40）裡的 claude.exe(31)；另一個 WT(50) 有兩個分頁（OpenConsole 60、61）
        pr(30, 100, "windowsterminal.exe"),
        pr(40, 30, "openconsole.exe"),
        pr(31, 40, "claude.exe"),
        pr(50, 100, "windowsterminal.exe"),
        pr(60, 50, "openconsole.exe"),
        pr(61, 50, "openconsole.exe"),
        pr(51, 60, "claude.exe"),
        pr(52, 61, "claude.exe"),
        pr(70, 100, "claude.exe"),
    ]
}

#[test]
fn hidden_沿用_find_for_自己或往上的殼擁有視窗_隱藏或顯示() {
    let os = FakeOs { console: vec![(10, false), (20, true)], wt: vec![], procs: base_procs() };
    assert_eq!(hidden_of(&os, 10), Some(true), "自己擁有視窗且隱藏");
    assert_eq!(hidden_of(&os, 21), Some(false), "父殼（powershell）擁有視窗：ASN 開的視窗也找得到，顯示中");
    let os2 = FakeOs { console: vec![(20, false)], wt: vec![], procs: base_procs() };
    assert_eq!(hidden_of(&os2, 21), Some(true), "父殼擁有的視窗被隱藏");
}

#[test]
fn hidden_找不到或不確定一律不帶() {
    let os = FakeOs { console: vec![(10, false)], wt: vec![], procs: base_procs() };
    assert_eq!(hidden_of(&os, 70), None, "找不到視窗");
    assert_eq!(hidden_of(&os, 0), None, "沒有程序編號（ACP、Codex）");
    assert_eq!(hidden_of(&os, 900), None, "自己（ASN）與祖先不碰");
    let dup = FakeOs { console: vec![(10, false), (10, true)], wt: vec![], procs: base_procs() };
    assert_eq!(hidden_of(&dup, 10), None, "同一個程序有兩個視窗，不猜");
    // Windows Terminal：整個程序有兩個分頁＝共用，不能單獨隱藏
    let shared = FakeOs { console: vec![], wt: vec![(50, true)], procs: base_procs() };
    assert_eq!(hidden_of(&shared, 51), None);
    assert_eq!(hidden_of(&shared, 52), None);
    // 空快照（非 Windows、測試環境）
    let empty = FakeOs { console: vec![], wt: vec![], procs: vec![] };
    assert_eq!(hidden_of(&empty, 10), None);
}

#[test]
fn hidden_windows_terminal_只有單一分頁才算專屬_和切換功能一致() {
    let one = FakeOs { console: vec![], wt: vec![(30, false)], procs: base_procs() };
    assert_eq!(hidden_of(&one, 31), Some(true), "單一分頁的 Windows Terminal 視窗被隱藏");
    let one_shown = FakeOs { console: vec![], wt: vec![(30, true)], procs: base_procs() };
    assert_eq!(hidden_of(&one_shown, 31), Some(false));
}

#[test]
fn hidden_只填_claude_與_pi_視窗_acp_與_codex_維持沒有() {
    let os = FakeOs { console: vec![(10, false), (20, true)], wt: vec![], procs: base_procs() };
    let mk = |engine: &str, pid: u32| {
        let mut w = Window::claude("名", None, "", pid, 0, None);
        w.engine = engine.into();
        w
    };
    let mut ws = vec![mk("claude", 10), mk("claude", 21), mk("claude", 70), mk("pi", 10), mk("acp", 10), mk("codex", 10)];
    apply_hidden(&mut ws, &os);
    assert_eq!(ws.iter().map(|w| w.hidden).collect::<Vec<_>>(), vec![Some(true), Some(false), None, Some(true), None, None]);
    // 名單 JSON：有值才帶 hidden，沒有就不帶這個欄位（舊後台、舊用戶端不受影響）
    let b = roster_body(&ws, None, Value::Null);
    let a = b["agents"].as_array().unwrap();
    assert_eq!(a[0]["hidden"], json!(true));
    assert_eq!(a[1]["hidden"], json!(false));
    assert!(a[2].get("hidden").is_none() && a[4].get("hidden").is_none() && a[5].get("hidden").is_none(), "{a:?}");
    // 重新套用會洗掉舊值（視窗後來被顯示出來）
    let os2 = FakeOs { console: vec![(10, true), (20, true)], wt: vec![], procs: base_procs() };
    apply_hidden(&mut ws, &os2);
    assert_eq!(ws[0].hidden, Some(false));
}

/// 在 FakeOs 外再加「共用終端服務裡的夥伴有沒有看畫面的視窗」
struct MuxOs {
    inner: FakeOs,
    views: Vec<(&'static str, bool)>,
}
impl ConsoleOs for MuxOs {
    fn find_console(&self, pid: u32) -> Option<ConsoleWin> {
        self.inner.find_console(pid)
    }
    fn find_wt_windows(&self, wt_pid: u32) -> Vec<ConsoleWin> {
        self.inner.find_wt_windows(wt_pid)
    }
    fn mux_visible(&self, name: &str) -> Option<bool> {
        self.views.iter().find(|(n, _)| *n == name).map(|(_, v)| *v)
    }
    fn table(&self) -> Vec<Proc> {
        self.inner.table()
    }
    fn own_pid(&self) -> u32 {
        900
    }
}

#[test]
fn hidden_共用終端服務裡的夥伴看畫面的視窗沒開就是隱藏_2307() {
    // 70 號程序找不到任何主控台視窗（mux 裡的 claude 就是這樣）：以前一律 None → 存成 hidden=false → 重開機接回全部跳出視窗
    let os = MuxOs { inner: FakeOs { console: vec![(10, true)], wt: vec![], procs: base_procs() }, views: vec![("藏著", false), ("開著", true)] };
    let mk = |name: &str, pid: u32| Window::claude(name, None, "", pid, 0, None);
    let mut ws = vec![mk("藏著", 70), mk("開著", 70), mk("不在mux", 10), mk("沒人知道", 70)];
    apply_hidden(&mut ws, &os);
    assert_eq!(ws.iter().map(|w| w.hidden).collect::<Vec<_>>(), vec![Some(true), Some(false), Some(false), None]);
}

const NOW: u64 = 10_000_000_000;

#[test]
fn 外掛狀態檔_有效就以它為準_state_對照與預設說明() {
    let d = tempfile::tempdir().unwrap();
    for (state, want, detail) in [
        ("busy", "busy", None),
        ("idle", "idle", None),
        ("waiting_user", "waiting", Some("等你回答")),
        ("background", "busy", Some("背景工作中")),
        ("scheduled", "busy", Some("排程等待中")),
    ] {
        put_status(d.path(), "s1", json!({"sessionId":"s1","state":state,"at":NOW - 1000}));
        let mut ws = [win("s1", "idle")];
        apply_mod_status(&mut ws, d.path(), NOW);
        assert_eq!(ws[0].status.as_deref(), Some(want), "{state}");
        assert_eq!(ws[0].detail.as_deref(), detail, "{state}");
    }
    put_status(d.path(), "s1", json!({"sessionId":"s1","state":"background","detail":"背景工作 2 件\n第二行","at":NOW}));
    let mut ws = [win("s1", "idle")];
    apply_mod_status(&mut ws, d.path(), NOW);
    assert_eq!(ws[0].detail.as_deref(), Some("背景工作 2 件 第二行"));
    assert!(ws[0].is_busy());
    // waiting 不算忙碌（提醒照送）
    put_status(d.path(), "s1", json!({"sessionId":"s1","state":"waiting_user","at":NOW}));
    apply_mod_status(&mut ws, d.path(), NOW);
    assert!(!ws[0].is_busy());
}

#[test]
fn 忙碌類狀態超過_10_分鐘沒心跳就不採用_閒置類仍可到_30_分鐘() {
    let d = tempfile::tempdir().unwrap();
    for state in ["busy", "background", "scheduled"] {
        put_status(d.path(), "s1", json!({"sessionId":"s1","state":state,"at":NOW - MOD_BUSY_MAX_AGE_MS - 1}));
        let mut ws = [win("s1", "idle")];
        apply_mod_status(&mut ws, d.path(), NOW);
        assert!(!ws[0].mod_loaded && ws[0].status.as_deref() == Some("idle"), "{state} 過期要回到原狀態");
        put_status(d.path(), "s1", json!({"sessionId":"s1","state":state,"at":NOW - MOD_BUSY_MAX_AGE_MS}));
        let mut ws = [win("s1", "idle")];
        apply_mod_status(&mut ws, d.path(), NOW);
        assert_eq!(ws[0].status.as_deref(), Some("busy"), "{state} 邊界內仍採用");
    }
    for state in ["idle", "waiting_user"] {
        put_status(d.path(), "s1", json!({"sessionId":"s1","state":state,"at":NOW - MOD_BUSY_MAX_AGE_MS - 1}));
        let mut ws = [win("s1", "busy")];
        apply_mod_status(&mut ws, d.path(), NOW);
        assert!(ws[0].mod_loaded, "{state} 不受忙碌期限影響");
    }
}

#[test]
fn 指紋只看名字_狀態_說明_心跳與上下文不算_順序無關() {
    let mk = |st: &str, d: Option<&str>, pct: Option<u8>| { let mut w = win("s1", st); w.detail = d.map(String::from); w.context_pct = pct; w.updated_at = 5; w };
    let a = vec![mk("idle", None, Some(10)), { let mut w = Window::claude("T-乙", Some("busy".into()), "", 2, 0, None); w.detail = None; w }];
    let mut b = a.clone();
    b.reverse();
    b[1].context_pct = Some(90);
    b[1].updated_at = 99;
    assert_eq!(local_fingerprint(&a), local_fingerprint(&b));
    let mut c = a.clone();
    c[0].status = Some("busy".into());
    assert_ne!(local_fingerprint(&a), local_fingerprint(&c));
    let mut e = a.clone();
    e[0].detail = Some("背景工作中".into());
    assert_ne!(local_fingerprint(&a), local_fingerprint(&e));
    assert_ne!(local_fingerprint(&a), local_fingerprint(&a[..1]));
}

#[test]
fn 立即回報時機_沒變不報_變了且過防抖就報_防抖內等到間隔後補報_沒有基準不報() {
    assert!(!push_due("x", Some("x"), 10_000, 0, 1500));
    assert!(push_due("y", Some("x"), 10_000, 0, 1500));
    assert!(!push_due("y", Some("x"), 10_000, 9_000, 1500));
    assert!(push_due("y", Some("x"), 10_500, 9_000, 1500));
    assert!(!push_due("y", None, 10_000, 0, 1500));
}

#[test]
fn 外掛狀態檔_說明截_80_字() {
    let d = tempfile::tempdir().unwrap();
    put_status(d.path(), "s1", json!({"sessionId":"s1","state":"waiting_user","detail":"問".repeat(200),"at":NOW}));
    let mut ws = [win("s1", "idle")];
    apply_mod_status(&mut ws, d.path(), NOW);
    assert_eq!(ws[0].detail.as_ref().unwrap().chars().count(), 80);
}

#[test]
fn 外掛狀態檔_不存在_半份_壞_過期_不符_全部忽略並保留原狀態() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path();
    put_status(p, "old", json!({"sessionId":"old","state":"busy","at":NOW - MOD_STATUS_MAX_AGE_MS - 1}));
    put_status(p, "mismatch", json!({"sessionId":"other","state":"busy","at":NOW}));
    put_status(p, "badstate", json!({"sessionId":"badstate","state":"flying","at":NOW}));
    put_status(p, "noat", json!({"sessionId":"noat","state":"busy"}));
    put_status(p, "future", json!({"sessionId":"future","state":"busy","at":NOW + MOD_STATUS_MAX_AGE_MS + 1}));
    std::fs::write(p.join("half.json"), "{\"sessionId\":\"half\",\"sta").unwrap();
    std::fs::write(p.join("junk.json"), "不是 json").unwrap();
    std::fs::write(p.join("big.json"), format!("{{\"sessionId\":\"big\",\"state\":\"busy\",\"at\":{NOW},\"detail\":\"{}\"}}", "x".repeat(20_000))).unwrap();
    for sid in ["gone", "old", "mismatch", "badstate", "noat", "future", "half", "junk", "big", "..", "a/b", "a\\b", ""] {
        let mut ws = [win(sid, "idle")];
        apply_mod_status(&mut ws, p, NOW);
        assert_eq!(ws[0].status.as_deref(), Some("idle"), "{sid}");
        assert_eq!(ws[0].detail, None, "{sid}");
    }
    // 沒有 sessionId：不碰
    let mut ws = [Window::claude("T", Some("idle".into()), "", 1, 0, None)];
    apply_mod_status(&mut ws, p, NOW);
    assert_eq!(ws[0].status.as_deref(), Some("idle"));
    // 狀態資料夾不存在
    let mut ws = [win("s1", "busy")];
    apply_mod_status(&mut ws, &p.join("none"), NOW);
    assert_eq!(ws[0].status.as_deref(), Some("busy"));
}

#[test]
fn 外掛狀態檔_已結束不採用_同輪連寫以最後內容為準() {
    let d = tempfile::tempdir().unwrap();
    put_status(d.path(), "s1", json!({"sessionId":"s1","state":"idle","detail":"已結束","at":NOW}));
    let mut ws = [win("s1", "busy")];
    apply_mod_status(&mut ws, d.path(), NOW);
    assert_eq!((ws[0].status.as_deref(), ws[0].detail.as_deref()), (Some("busy"), None));
    // 連寫兩次：後寫的內容就是現況（即使 at 較小，只要仍在有效期內）
    put_status(d.path(), "s1", json!({"sessionId":"s1","state":"busy","at":NOW}));
    put_status(d.path(), "s1", json!({"sessionId":"s1","state":"waiting_user","at":NOW - 5}));
    apply_mod_status(&mut ws, d.path(), NOW);
    assert_eq!(ws[0].status.as_deref(), Some("waiting"));
}

#[test]
fn 清理過時狀態檔_只刪合法檔名且完整且過期且已結束或_session_不在() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path();
    let old = NOW - MOD_STATUS_MAX_AGE_MS - 1;
    put_status(p, "ended-old", json!({"sessionId":"ended-old","state":"idle","detail":"已結束","at":old}));
    put_status(p, "ended-live", json!({"sessionId":"ended-live","state":"idle","detail":"已結束","at":old}));
    put_status(p, "gone-old", json!({"sessionId":"gone-old","state":"busy","at":old}));
    put_status(p, "live-old", json!({"sessionId":"live-old","state":"busy","at":old}));
    put_status(p, "ended-new", json!({"sessionId":"ended-new","state":"idle","detail":"已結束","at":NOW - 1000}));
    put_status(p, "gone-new", json!({"sessionId":"gone-new","state":"busy","at":NOW - 1000}));
    put_status(p, "mismatch", json!({"sessionId":"other","state":"busy","at":old}));
    std::fs::write(p.join("half.json"), "{\"sessionId\":\"half\",\"sta").unwrap();
    std::fs::write(p.join("bad name.json"), json!({"sessionId":"bad name","at":old}).to_string()).unwrap();
    std::fs::write(p.join("notes.txt"), "x").unwrap();
    let n = cleanup_mod_status(p, &["live-old".to_string(), "ended-live".to_string()], NOW);
    assert_eq!(n, 3);
    let left = |f: &str| p.join(f).exists();
    assert!(!left("ended-old.json") && !left("gone-old.json") && !left("ended-live.json"));
    for f in ["live-old.json", "ended-new.json", "gone-new.json", "mismatch.json", "half.json", "bad name.json", "notes.txt"] {
        assert!(left(f), "{f} 不該被刪");
    }
    assert_eq!(cleanup_mod_status(&p.join("none"), &[], NOW), 0);
}

#[test]
fn 名單回報_有說明才帶_detail_欄位_沒有就和以前一模一樣() {
    let mut w = Window::claude("T-甲", Some("busy".into()), "D:\\a\\b", 1, 0, None);
    assert_eq!(roster_body(&[w.clone()], None, Value::Null)["agents"][0], json!({"name":"T-甲","status":"busy","cwd_label":"b","engine":"claude"}));
    w.detail = Some("背景工作 2 件".into());
    assert_eq!(roster_body(&[w], None, Value::Null)["agents"][0], json!({"name":"T-甲","status":"busy","cwd_label":"b","engine":"claude","detail":"背景工作 2 件"}));
}

#[test]
fn 夥伴同步的請求內容_名字_session_引擎_不含節點_asn_視窗不重複() {
    let a = Window::claude("T-甲", None, "", 1, 0, Some("sess-0001-aaaa".into()));
    let b = Window::claude("T-乙", None, "", 2, 0, None);
    let mut known = a.clone();
    known.partner_id = Some("p_0123456789abcdef0123".parse().unwrap());
    let own: PartnerId = "p_ffeeddccbbaa99887766".parse().unwrap();
    let body = partner_body(&[known, b.clone()], Some(("T-ASN", Some(&own))));
    assert_eq!(body, json!({"windows": [
        {"name":"T-甲","engine":"claude","session_id":"sess-0001-aaaa","partner_id":"p_0123456789abcdef0123"},
        {"name":"T-乙","engine":"claude"},
        {"name":"T-ASN","engine":"asn","partner_id":"p_ffeeddccbbaa99887766"},
    ]}));
    assert!(body.get("node").is_none());
    assert_eq!(partner_body(&[a, b], Some(("T-乙", None)))["windows"].as_array().unwrap().len(), 2);
    assert_eq!(partner_body(&[], None), json!({"windows": []}));
}

#[test]
fn 夥伴同步的回應_只收格式正確的代號_併掉的與不收的分開() {
    let (ok, old, no) = ("p_0123456789abcdef0123", "p_ffeeddccbbaa99887766", "p_00112233445566778899");
    let r = json!({"ok": true, "partners": [
        {"name":"T-甲","partner_id": ok},
        {"name":"T-乙","partner_id": no, "replaced": old},
        {"name":"T-壞1","partner_id":"p_XYZ"},
        {"name":"T-壞2","partner_id":"q_0123456789abcdef0123", "replaced": old},
        "x",
    ], "refused": [old, "p_XYZ", 7]});
    let a = parse_partner_answer(&r);
    let id = |s: &str| s.parse::<PartnerId>().unwrap();
    assert_eq!(a.accepted, [id(ok), id(no)]);
    assert_eq!(a.replaced, [(id(old), id(no))]);
    assert_eq!(a.refused, [id(old)]);
    assert_eq!(parse_partner_answer(&json!({"ok": true})), PartnerAnswer::default());
    assert!(valid_partner_id(ok) && !valid_partner_id("p_0123456789ABCDEF0123") && !valid_partner_id("p_0123"));
}

#[test]
fn 資料夾不存在是空名單_讀不了才是_none() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(read_sessions(&d.path().join("none"), |_| true, 0, "x"), Some(vec![]));
    // 把檔案當資料夾：讀不了
    let f = d.path().join("file");
    std::fs::write(&f, "x").unwrap();
    assert_eq!(read_sessions(&f, |_| true, 0, "x"), None);
}

#[test]
fn 回報內容格式_含_asn_視窗名_launcher_摘要或_null() {
    let w = Window::claude("T-甲", Some("idle".into()), "D:\\a\\b", 1, 0, None);
    let b = roster_body(&[w.clone()], Some("T-ASN"), Value::Null);
    assert_eq!(b["launcher"], Value::Null);
    assert_eq!(roster_body(&[w.clone()], None, json!({"profiles": []}))["launcher"], json!({"profiles": []}));
    assert_eq!(b["agents"][0], json!({"name":"T-甲","status":"idle","cwd_label":"b","engine":"claude"}));
    assert_eq!(b["agents"][1], json!({"name":"T-ASN","status":"idle","cwd_label":"","engine":"asn"}));
    // 不給 ASN 視窗名就只有 Claude 視窗；與視窗同名不重複列
    assert_eq!(roster_body(&[w], None, Value::Null)["agents"].as_array().unwrap().len(), 1);
    let w2 = Window::claude("T-ASN", None, "", 2, 0, None);
    assert_eq!(roster_body(&[w2], Some("T-ASN"), Value::Null)["agents"].as_array().unwrap().len(), 1);
    assert!(is_busy_status(Some("Working")) && !is_busy_status(Some("idle")) && !is_busy_status(None));
}

#[test]
fn 外掛狀態檔_上下文百分比_合格才收_小數四捨五入_其餘當沒有() {
    let d = tempfile::tempdir().unwrap();
    let mut ws = [win("s1", "busy")];
    for (ctx, want) in [
        (json!({"used":1,"limit":2,"percent":85}), Some(85u8)),
        (json!({"percent":92.6}), Some(93)),
        (json!({"percent":0}), Some(0)),
        (json!({"percent":100}), Some(100)),
        (json!({"percent":-1}), None),
        (json!({"percent":101}), None),
        (json!({"percent":"80"}), None),
        (json!({"used":5}), None),
        (json!(7), None),
    ] {
        put_status(d.path(), "s1", json!({"sessionId":"s1","state":"busy","at":NOW,"context":ctx}));
        ws[0].context_pct = Some(1);
        apply_mod_status(&mut ws, d.path(), NOW);
        assert_eq!(ws[0].context_pct, want, "{ctx}");
    }
    // 狀態檔沒有 context 欄位＝None
    put_status(d.path(), "s1", json!({"sessionId":"s1","state":"idle","at":NOW}));
    apply_mod_status(&mut ws, d.path(), NOW);
    assert_eq!(ws[0].context_pct, None);
}

/// 新版外掛（plugins/claude-mod status.ts）寫出來的狀態檔完整形狀；`ctx_at` 給 None 就是舊版外掛（心跳只換 at，沒有這一欄）
fn plugin_doc(at: u64, ctx_at: Option<Value>) -> Value {
    let mut v = json!({"sessionId":"s1","state":"busy","detail":"","at":at,"turnId":"t1","plugin":"asn@0.3.2","model":"claude-opus-5-5","context":{"used":930000,"limit":1000000,"percent":93.0}});
    if let Some(c) = ctx_at {
        v["ctxAt"] = c;
    }
    v
}

#[test]
fn _2705_壓縮交接用的用量讀數_要有讀取時間才信_舊版外掛的檔當讀不到() {
    let d = tempfile::tempdir().unwrap();
    let at = NOW - 1000;
    // 新版外掛：用量與「那個用量是什麼時候讀的」一起給
    put_status(d.path(), "s1", plugin_doc(at, Some(json!(at - 30_000))));
    assert_eq!(read_mod_context(d.path(), "s1", NOW), Some((93, at - 30_000)), "給讀取時間，不是檔案寫入時間");
    put_status(d.path(), "s1", plugin_doc(at, Some(json!(at))));
    assert_eq!(read_mod_context(d.path(), "s1", NOW), Some((93, at)), "讀取時間等於寫入時間也行");
    // 舊版外掛：心跳只換 at、用量照舊，at 新不代表用量新讀，不能拿它當讀取時間
    put_status(d.path(), "s1", plugin_doc(at, None));
    assert_eq!(read_mod_context(d.path(), "s1", NOW), None, "沒有 ctxAt");
    // 亂填的：比檔案寫入時間還晚（未來）、不是數字、負數
    for bad in [json!(at + 1), json!(u64::MAX), json!("昨天"), json!(-5), json!(null)] {
        put_status(d.path(), "s1", plugin_doc(at, Some(bad.clone())));
        assert_eq!(read_mod_context(d.path(), "s1", NOW), None, "ctxAt={bad}");
    }
    // 名單用的還是照舊：舊版外掛的檔，名單上照樣有用量百分比
    let mut ws = [win("s1", "idle")];
    put_status(d.path(), "s1", plugin_doc(at, None));
    apply_mod_status(&mut ws, d.path(), NOW);
    assert_eq!(ws[0].context_pct, Some(93), "名單的用量百分比不受影響");
}

#[test]
fn 名單回報_有上下文百分比才帶_context_pct_欄位_沒有就和以前一模一樣() {
    let mut w = Window::claude("T-甲", Some("busy".into()), "/a/b", 1, 0, None);
    assert_eq!(roster_body(&[w.clone()], None, Value::Null)["agents"][0], json!({"name":"T-甲","status":"busy","cwd_label":"b","engine":"claude"}));
    w.context_pct = Some(85);
    assert_eq!(roster_body(&[w], None, Value::Null)["agents"][0], json!({"name":"T-甲","status":"busy","cwd_label":"b","engine":"claude","context_pct":85}));
}

#[test]
fn 外掛狀態檔有效才算視窗有載入外掛_名單只在有載入時帶_mod_loaded() {
    let d = tempfile::tempdir().unwrap();
    put_status(d.path(), "s1", json!({"sessionId":"s1","state":"idle","at":NOW}));
    let mut ws = vec![win("s1", "idle"), win("s2", "idle")];
    apply_mod_status(&mut ws, d.path(), NOW);
    assert_eq!([ws[0].mod_loaded, ws[1].mod_loaded], [true, false], "只有狀態檔有效的那個");
    let b = roster_body(&ws, None, Value::Null);
    assert_eq!(b["agents"][0]["mod_loaded"], json!(true));
    assert!(b["agents"][1].get("mod_loaded").is_none(), "沒外掛不帶欄位，和以前一模一樣");
    // 過期的狀態檔不算
    let mut old = vec![win("s1", "idle")];
    apply_mod_status(&mut old, d.path(), NOW + MOD_STATUS_MAX_AGE_MS + 1);
    assert!(!old[0].mod_loaded);
}

#[test]
fn 外掛狀態回報時機_第一次與有變化才報_沒變化超過_30_分鐘補報_沒有狀態不報() {
    let a = json!({"state":"checking"});
    let b = json!({"state":"installed","version":"0.4.2"});
    assert_eq!(mod_report_due(None, None, 1000), None, "沒有在檢查（截圖模式）不報");
    assert_eq!(mod_report_due(Some(a.clone()), None, 1000), Some(a.clone()), "第一次");
    let last = (a.to_string(), 1000);
    assert_eq!(mod_report_due(Some(a.clone()), Some(&last), 1000 + 60_000), None, "沒變化、一分鐘後不重報");
    assert_eq!(mod_report_due(Some(a.clone()), Some(&last), 1000 + MOD_REPORT_REFRESH_MS - 1), None);
    assert_eq!(mod_report_due(Some(a.clone()), Some(&last), 1000 + MOD_REPORT_REFRESH_MS), Some(a.clone()), "滿 30 分鐘補報");
    assert_eq!(mod_report_due(Some(b.clone()), Some(&last), 2000), Some(b), "有變化立刻報");
}

#[test]
fn 程序身分_建立時間晚於_session_開始就是_pid_被重用_查不到或_startedat_不可信一律當同一個() {
    let st = 1_800_000_000_000u64;
    assert!(same_process(st, Some(st - 5_000)), "程序先建立、session 後開始＝同一個");
    assert!(same_process(st, Some(st + SAME_PROC_TOLERANCE_MS)), "誤差內");
    assert!(!same_process(st, Some(st + SAME_PROC_TOLERANCE_MS + 1)), "session 開始之後才建立的程序＝別的程序");
    assert!(same_process(st, None), "查不到建立時間：不誤砍");
    assert!(same_process(0, Some(st)), "沒有 startedAt：不判斷");
    assert!(same_process(1234, Some(st)), "startedAt 不是毫秒時間戳：不判斷");
}

#[test]
fn 名單_pid_被重用的幽靈_session_檔不列_真的視窗與沒有_startedat_的照列() {
    let d = tempfile::tempdir().unwrap();
    let st = 1_800_000_000_000u64;
    put(d.path(), 301, json!({"pid":301,"name":"T-真的","entrypoint":"cli","startedAt":st}));
    put(d.path(), 302, json!({"pid":302,"name":"T-幽靈","entrypoint":"cli","startedAt":st}));
    put(d.path(), 303, json!({"pid":303,"name":"T-舊檔無時間","entrypoint":"cli"}));
    put(d.path(), 304, json!({"pid":304,"name":"T-查不到","entrypoint":"cli","startedAt":st}));
    let created = |p: u32| match p { 301 => Some(st - 1_000), 302 => Some(st + 3_600_000), 303 => Some(st + 3_600_000), _ => None };
    let ws = read_sessions_with(d.path(), |p, s| same_process(s, created(p)), 0, "x").unwrap();
    assert_eq!(ws.iter().map(|w| w.name.as_str()).collect::<Vec<_>>(), vec!["T-查不到", "T-真的", "T-舊檔無時間"]);
    // 舊的介面（只給 pid）行為不變
    assert_eq!(read_sessions(d.path(), |_| true, 0, "x").unwrap().len(), 4);
}

#[test]
fn 畫面代號_只顯示固定字_狀態不變_過期或別的內容不顯示() {
    let root = tempfile::tempdir().unwrap();
    let (status, screen) = (root.path().join("status"), root.path().join(SCREEN_DIR));
    std::fs::create_dir_all(&screen).unwrap();
    let put = |v: Value| std::fs::write(screen.join("s1.json"), v.to_string()).unwrap();
    let run = || {
        let mut ws = [win("s1", "idle")];
        ws[0].status = Some("busy".into());
        apply_mod_status(&mut ws, &status, NOW);
        (ws[0].status.clone(), ws[0].detail.clone())
    };
    assert_eq!(run(), (Some("busy".to_string()), None), "沒有檔案");
    for (code, label) in [("permission", "等你回答：權限"), ("trust", "等你回答：信任資料夾"), ("bypass_warning", "卡在略過權限警告"), ("login", "需要登入"), ("usage_limit", "額度用完"), ("usage_menu", "額度用完：等你選"), ("attention", "需要人工確認"), ("held_message", "等你確認：外來訊息")] {
        put(json!({"sessionId":"s1","code":code,"at":NOW}));
        assert_eq!(run(), (Some("busy".to_string()), Some(label.to_string())), "只改說明，不改狀態");
    }
    for bad in [
        json!({"sessionId":"s1","code":"C:\\Users\\me\\secret","at":NOW}),
        json!({"sessionId":"s1","code":"rm -rf /","at":NOW}),
        json!({"sessionId":"s1","code":"permission","at":NOW - SCREEN_MAX_AGE_MS - 1}),
        json!({"sessionId":"s2","code":"permission","at":NOW}),
        json!({"sessionId":"s1","code":7,"at":NOW}),
    ] {
        put(bad.clone());
        assert_eq!(run().1, None, "{bad}");
    }
    put(json!({"sessionId":"s1","code":"permission","detail":"不該出現","text":"畫面內容","at":NOW}));
    assert_eq!(run().1.as_deref(), Some("等你回答：權限"), "只看代號");
}

