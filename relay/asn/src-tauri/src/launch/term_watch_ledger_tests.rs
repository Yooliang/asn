// #2578 P1b-1：關夥伴前記關閉意圖、沒關掉撤銷。測試用 term.rs 的假 cli 執行器，不碰真的 WezTerm。
// 這支檔案由 term.rs 用 include! 放進 mux_mode::ledger_events（所以不能有 //! 內層註解）

use super::*;
use crate::launch::switch::{close_session, Os, Proc, Timing};
use crate::launch::watch_ledger::{Basis, WatchLedger};

/// 開著 mux 模式的假環境，依據事件掛到暫存資料夾（真的落檔）
fn ledger_rig() -> (Rig, mux::MuxPaths, tempfile::TempDir) {
    fix_nonce();
    let (mut rig, paths) = mux_rig();
    let dir = tempfile::tempdir().unwrap();
    rig.svc.set_watch_ledger(std::sync::Arc::new(WatchLedger::load(dir.path(), None)));
    (rig, paths, dir)
}

/// 另外載入一次（等於 ASN 重開後讀回來），回（序號, 依據）
fn saved(dir: &Path) -> Vec<(u64, Basis)> {
    WatchLedger::load(dir, None).events().into_iter().map(|e| (e.seq, e.basis)).collect()
}

fn closed(id: &str) -> Basis {
    Basis::Closed { row: id.to_string(), name: "小乙".to_string() }
}

fn set_title(rig: &Rig, id: &str, title: String) {
    let mut g = rig.svc.inner.lock().unwrap();
    g.sessions.iter_mut().find(|s| s.id == id).expect("對照表有這一列").title = title;
}

/// 假的結束程序要怎麼回
#[derive(Clone, Copy)]
enum Kill {
    /// 結束了
    Done,
    /// 回錯、程序還在
    Refused,
    /// 回成功、程序還在
    Ignored,
}

/// 代關用的假作業系統：程序是假的；找窗格、記意圖、撤銷、關窗格都轉到真的終端服務。
/// 程序樹：explorer(100) → 終端服務(700) → claude(702) → node(703)
struct Proxy<'a> {
    svc: &'a TermService<FakeRunner, FakeFs>,
    ledger_dir: &'a Path,
    kill: Kill,
    alive: std::cell::RefCell<std::collections::HashSet<u32>>,
    /// 每次要結束程序的那一刻，紀錄檔裡有的事件
    seen: std::cell::RefCell<Vec<Vec<(u64, Basis)>>>,
}

impl<'a> Proxy<'a> {
    fn new(svc: &'a TermService<FakeRunner, FakeFs>, ledger_dir: &'a Path, kill: Kill) -> Proxy<'a> {
        Proxy { svc, ledger_dir, kill, alive: std::cell::RefCell::new([100, 700, 702, 703].into_iter().collect()), seen: Default::default() }
    }

    /// 走真的代關順序
    fn close(&self) -> Result<(), String> {
        let t = Timing { close_grace_ms: 0, gone_wait_ms: 0, appear_wait_ms: 0, poll_ms: 1 };
        close_session(self, &t, 702, &[703, 702], None, false)
    }
}

impl Os for Proxy<'_> {
    fn cmdline(&self, _pid: u32) -> Option<String> {
        None
    }
    fn processes(&self) -> Vec<Proc> {
        [(100, 1, "explorer.exe"), (700, 100, "wezterm-mux-server.exe"), (702, 700, "claude.exe"), (703, 702, "node.exe")]
            .into_iter()
            .map(|(pid, ppid, name)| Proc { pid, ppid, name: name.to_string() })
            .collect()
    }
    fn alive(&self, pid: u32) -> bool {
        self.alive.borrow().contains(&pid)
    }
    fn close_window(&self, _pid: u32) -> bool {
        false
    }
    fn mux_session_of(&self, _pid: u32) -> Option<String> {
        self.svc.partner_in_mux((MUX_PID, 1000), "小乙")
    }
    fn mux_closing(&self, id: &str) -> Option<u64> {
        self.svc.note_closing(id)
    }
    fn mux_close_failed(&self, ticket: u64) {
        self.svc.cancel_closing(ticket)
    }
    fn stop_mux_session(&self, id: &str) -> Result<(), String> {
        self.svc.stop_partner(id)
    }
    fn terminate(&self, pid: u32) -> Result<(), String> {
        self.seen.borrow_mut().push(saved(self.ledger_dir));
        match self.kill {
            Kill::Done => {
                self.alive.borrow_mut().remove(&pid);
                Ok(())
            }
            Kill::Refused => Err("假的拒絕".to_string()),
            Kill::Ignored => Ok(()),
        }
    }
    fn own_pid(&self) -> u32 {
        300
    }
    fn sleep(&self, _ms: u64) {}
}

#[test]
fn _2578_p1_關夥伴記關閉意圖_重開讀得回來() {
    let (rig, _, dir) = ledger_rig();
    let id = open_partner(&rig);
    assert!(saved(dir.path()).is_empty(), "前提：開窗不記");
    rig.svc.stop_partner(&id).unwrap();
    assert_eq!(kill_panes(&rig.runner), 1);
    assert_eq!(saved(dir.path()), vec![(1, closed(&id))]);
}

#[test]
fn _2578_p1_非夥伴列與沒有名字的列不記_stop_打夥伴列被拒不留事件() {
    let (rig, _, dir) = ledger_rig();
    let panel = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    let id = open_partner(&rig);
    assert!(rig.svc.stop(&id).is_err(), "前提：終端面板的關閉打夥伴列被拒");
    assert!(saved(dir.path()).is_empty());
    // 終端面板的列就算標題長得像夥伴列也不記
    set_title(&rig, &panel, format!("ASN:{panel} 面板"));
    assert_eq!(rig.svc.note_closing(&panel), None);
    rig.svc.stop(&panel).unwrap();
    // 沒有名字的夥伴列
    set_title(&rig, &id, format!("ASN:{id}"));
    rig.svc.stop_partner(&id).unwrap();
    assert_eq!(kill_panes(&rig.runner), 2, "前提：兩扇都真的關了");
    assert!(saved(dir.path()).is_empty());
}

#[test]
fn _2578_p1_服務已換掉_關夥伴照樣記_名字正確() {
    let (rig, paths, dir) = ledger_rig();
    let id = open_partner(&rig);
    std::fs::write(&paths.pid, "4002 1000").unwrap();
    rig.svc.stop_partner(&id).unwrap();
    assert_eq!(kill_panes(&rig.runner), 0, "前提：走的是服務換過那一條");
    assert_eq!(saved(dir.path()), vec![(1, closed(&id))]);
}

#[test]
fn _2578_p1_關窗格失敗撤銷_通訊檔不在不撤() {
    let (rig, paths, dir) = ledger_rig();
    let id = open_partner(&rig);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("kill-pane".into());
    assert!(rig.svc.stop_partner(&id).is_err(), "前提：沒關掉");
    assert!(saved(dir.path()).is_empty());
    // 通訊檔不在＝服務已經沒了：視為關好，意圖留著
    rig.files.borrow_mut().remove(&paths.sock);
    rig.svc.stop_partner(&id).unwrap();
    assert_eq!(saved(dir.path()), vec![(2, closed(&id))], "序號 2：上一次記過又撤掉了");
}

#[test]
fn _2578_p1_關之前的核對出錯_列還在就撤銷() {
    let (mut rig, _, dir) = ledger_rig();
    let id = open_partner(&rig);
    let base = rig.svc.mux_base.take();
    assert!(rig.svc.stop_partner(&id).is_err(), "前提：核對那一步就出錯");
    assert_eq!(kill_panes(&rig.runner), 0);
    assert!(saved(dir.path()).is_empty());
    rig.svc.mux_base = base;
    rig.svc.stop_partner(&id).unwrap();
    assert_eq!(saved(dir.path()), vec![(2, closed(&id))], "序號 2：上一次記過又撤掉了");
}

#[test]
fn _2578_p1_代關_結束程序那一刻紀錄裡已經有關閉意圖() {
    let (rig, _, dir) = ledger_rig();
    let id = open_partner(&rig);
    let os = Proxy::new(&rig.svc, dir.path(), Kill::Done);
    os.close().unwrap();
    assert_eq!(os.seen.borrow().first(), Some(&vec![(1, closed(&id))]));
    assert_eq!(kill_panes(&rig.runner), 1);
    // 同一次關閉經 stop_p 再記一筆：號碼不同、不去重
    assert_eq!(saved(dir.path()), vec![(1, closed(&id)), (2, closed(&id))]);
}

#[test]
fn _2578_p1_代關沒關掉_兩個失敗出口都撤銷() {
    for (kill, want) in [(Kill::Refused, "結束程序失敗"), (Kill::Ignored, "原視窗沒有關掉")] {
        let (rig, _, dir) = ledger_rig();
        let id = open_partner(&rig);
        let os = Proxy::new(&rig.svc, dir.path(), kill);
        let e = os.close().unwrap_err();
        assert!(e.starts_with(want), "{e}");
        assert_eq!(os.seen.borrow().first(), Some(&vec![(1, closed(&id))]), "前提：失敗之前已經記了");
        assert!(saved(dir.path()).is_empty(), "{want}");
        assert_eq!(kill_panes(&rig.runner), 0);
    }
}

#[test]
fn _2578_p1_代關結束了程序但關窗格失敗_只撤_stop_p_那一筆() {
    let (rig, _, dir) = ledger_rig();
    let id = open_partner(&rig);
    *rig.runner.inner.fail_substr.borrow_mut() = Some("kill-pane".into());
    let os = Proxy::new(&rig.svc, dir.path(), Kill::Done);
    os.close().expect("程序結束了，關窗格失敗只記紀錄");
    assert_eq!(kill_panes(&rig.runner), 1, "前提：真的試著關窗格");
    assert_eq!(saved(dir.path()), vec![(1, closed(&id))]);
    assert_eq!(rig.svc.note_closing(&id), Some(3), "前提：stop_p 那一筆記過（序號 2 用掉了）");
}

/// 測試建置的 `term::global()` 一律回 None、跑不到正式分支，所以看原始碼
#[test]
fn _2578_p1_守門_正式_os_的關閉意圖接到終端服務() {
    let switch = include_str!("switch.rs").replace("\r\n", "\n");
    let real = switch.split("#[cfg(windows)]\nimpl Os for RealOs {").nth(1).expect("Windows 的正式 Os").split("\n}\n").next().unwrap();
    let body = |head: &str| real.split(head).nth(1).expect(head).split("\n    }\n").next().unwrap();
    assert!(body("fn mux_closing(&self, id: &str)").contains("super::term::global().and_then(|t| t.note_closing(id))"), "記意圖要轉到終端服務");
    let failed = body("fn mux_close_failed(&self, ticket: u64)");
    assert!(failed.contains("if let Some(t) = super::term::global() {") && failed.contains("t.cancel_closing(ticket);"), "撤銷要轉到終端服務");
    let term = include_str!("term.rs").replace("\r\n", "\n");
    let global = term.split("pub(crate) fn global() -> Option<std::sync::Arc<LiveTerms>> {").nth(1).expect("取終端服務的全域入口").split("\n}\n").next().unwrap();
    assert!(global.contains("GLOBAL.get().cloned()"), "正式建置回啟動時交進來的那一個");
}

/// 紀錄在自己的鎖裡寫檔、可能卡一下：拿著終端服務的 `inner` 時不能呼叫
#[test]
fn _2578_p1_守門_記與撤銷時沒有拿著_inner() {
    let term = include_str!("term.rs").replace("\r\n", "\n");
    let prod = term.split("\n#[cfg(test)]\nmod tests {").next().unwrap();
    // 新增寫紀錄的地方要一起看鎖、改這支
    assert_eq!((prod.matches("watch_ledger.record(").count(), prod.matches("watch_ledger.cancel(").count()), (1, 1));
    let body = |head: &str| prod.split(head).nth(1).expect(head).split("\n    }\n").next().unwrap();
    let note = body("pub(crate) fn note_closing(");
    assert_eq!(note.matches("self.inner.lock()").count(), 1);
    let lock = note.find("self.inner.lock()").expect("查列要拿鎖");
    let released = note.find("\n        };\n").expect("拿鎖的區塊結尾");
    let record = note.find("self.watch_ledger.record(").expect("寫紀錄");
    assert!(lock < released && released < record, "區塊結束放掉鎖之後才寫");
    assert!(!body("pub(crate) fn cancel_closing(").contains("inner"));
    // 查列的鎖在分號就放掉；列還在才撤
    let stop = body("fn stop_p(");
    assert!(stop.contains("let listed = self.inner.lock().unwrap().sessions.iter().any(|s| s.id == id);\n            if listed {\n                self.cancel_closing(ticket);"), "撤銷的寫法變了");
}

/// mux 的列在 `verify_mux` 裡就先呼叫過一次 `dir()`；要只讓第二次出錯，得在兩次之間換掉終端程式的位置，假環境沒有那個掛鉤，所以看原始碼
#[test]
fn _2578_p1_守門_dir_失敗要撤銷() {
    let term = include_str!("term.rs").replace("\r\n", "\n");
    let stop = term.split("\n    fn stop_p(").nth(1).expect("stop_p").split("\n    }\n").next().unwrap();
    assert!(stop.contains("let dir = self.dir().inspect_err(|_| keep_open())?;"), "找不到終端程式時要撤銷關閉意圖");
}
