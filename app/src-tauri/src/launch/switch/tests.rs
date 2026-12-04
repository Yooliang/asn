use super::*;
use std::cell::RefCell;

fn v(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

// ---- 命令列解析

#[test]
fn 命令列_引號與空白路徑() {
    let a = parse_cmdline(r#""C:\Program Files\Claude Code\claude.exe" --model opus -n "擁有者 1""#);
    assert_eq!(a, v(&[r"C:\Program Files\Claude Code\claude.exe", "--model", "opus", "-n", "擁有者 1"]));
}

#[test]
fn 命令列_沒有引號的程式路徑與多餘空白() {
    assert_eq!(parse_cmdline(r"  claude.exe   --continue  "), v(&["claude.exe", "--continue"]));
    assert!(parse_cmdline("   ").is_empty());
    assert_eq!(parse_cmdline(r"C:\x\claude.exe"), v(&[r"C:\x\claude.exe"]));
}

#[test]
fn 命令列_反斜線與跳脫引號() {
    // 引號前奇數個反斜線＝字面引號；偶數個＝反斜線減半、引號當開關
    assert_eq!(parse_cmdline(r#"x "a\"b" c"#), v(&["x", "a\"b", "c"]));
    assert_eq!(parse_cmdline(r#"x "C:\dir with space\\" y"#), v(&["x", r"C:\dir with space\", "y"]));
    assert_eq!(parse_cmdline(r#"x C:\a\b --k"#), v(&["x", r"C:\a\b", "--k"]));
    assert_eq!(parse_cmdline(r#"x "he said ""hi"" ok""#), v(&["x", "he said \"hi\" ok"]));
}

#[test]
fn 命令列_空字串參數保留() {
    assert_eq!(parse_cmdline(r#"x "" y"#), v(&["x", "", "y"]));
}

// ---- 判斷是不是 Claude、目前模型

#[test]
fn 看起來是不是claude() {
    assert!(looks_like_claude(&v(&[r"C:\Users\a\.local\bin\claude.exe", "--model", "opus"])));
    assert!(looks_like_claude(&v(&["claude"])));
    assert!(looks_like_claude(&v(&["node.exe", r"C:\x\node_modules\@anthropic-ai\claude-code\cli.js", "-n", "a"])));
    assert!(!looks_like_claude(&v(&["node.exe", "server.js", "--claude"])), "旗標裡有 claude 不算");
    assert!(!looks_like_claude(&v(&["notepad.exe"])));
    assert!(!looks_like_claude(&[]));
}

#[test]
fn 外殼包著的_claude_只認第一個指令是_claude() {
    // PowerShell 包裝（工作機 default 啟動設定的樣子）：-Command 後面一整串、或拆成多個參數
    assert!(wraps_claude(&v(&["powershell", "-NoExit", "-Command", "claude --resume abc -n 小乙"])));
    assert!(wraps_claude(&v(&["pwsh.exe", "-NoLogo", "-c", r"& 'C:\Users\a b\.local\bin\claude.exe' --model opus"])));
    assert!(wraps_claude(&v(&["powershell.exe", "-Command", "claude", "--resume", "abc"])));
    // cmd 包裝
    assert!(wraps_claude(&v(&["cmd.exe", "/c", "claude --resume abc"])));
    assert!(wraps_claude(&v(&["CMD", "/K", r#""C:\bin\claude.exe" -n x"#])));
    // 第一個指令不是 claude：不算（cd x; claude、claude 只是參數、其他程式）
    assert!(!wraps_claude(&v(&["powershell", "-NoExit", "-Command", "cd x; claude --resume abc"])));
    assert!(!wraps_claude(&v(&["cmd.exe", "/c", "echo claude"])));
    assert!(!wraps_claude(&v(&["powershell", "-Command", "codex resume t1"])));
    assert!(!wraps_claude(&v(&["powershell", "-Command", "claudette run"])), "名字只是開頭相同不算");
    // 沒有 -Command／/c、不是外殼、空的
    assert!(!wraps_claude(&v(&["powershell", "-NoExit"])));
    assert!(!wraps_claude(&v(&["claude.exe", "-c", "claude"])), "claude 本身的 -c 不是外殼");
    assert!(!wraps_claude(&[]));
    // 守門不放寬：包著的不算 looks_like_claude（切模型等守門仍不碰這種程序）
    assert!(!looks_like_claude(&v(&["powershell", "-Command", "claude"])));
}

#[test]
fn 目前模型_沒指定就是none() {
    assert_eq!(current_model(&v(&["claude.exe"])), None);
    assert_eq!(current_model(&v(&["claude.exe", "--model", "opus"])), Some("opus".into()));
    assert_eq!(current_model(&v(&["claude.exe", "--model=claude-sonnet-4-5", "-n", "a"])), Some("claude-sonnet-4-5".into()));
    assert_eq!(current_model(&v(&["claude.exe", "--model", "haiku", "--model", "opus"])), Some("opus".into()), "取最後一個");
    assert_eq!(current_model(&v(&["claude.exe", "--model"])), None, "缺值");
    assert_eq!(current_model(&v(&["claude.exe", "--", "--model", "x"])), None, "-- 之後不算");
    // 程式路徑本身長得像旗標值也不誤判
    assert_eq!(current_model(&v(&["node.exe", "cli.js", "-n", "--model"])), None);
}

#[test]
fn 模型名稱檢查() {
    for ok in ["opus", "sonnet", "haiku", "claude-opus-4-5", "opus[1m]", "sonnet-4.5"] {
        assert!(valid_model(ok), "{ok}");
    }
    for bad in ["", "-x", "a b", "a;b", "a&b", "$(x)", "a\"b", "中文"] {
        assert!(!valid_model(bad), "{bad}");
    }
}

// ---- 參數改寫

#[test]
fn 改寫_各種舊參數組合() {
    let sid = "11111111-2222";
    let cases: Vec<(Vec<&str>, Vec<&str>)> = vec![
        // 什麼都沒有
        (vec!["claude.exe"], vec!["claude.exe", "-n", "甲", "--resume", sid, "--model", "sonnet"]),
        // 舊 --model、--resume、-n 都被換掉，其餘保留順序
        (
            vec!["claude.exe", "--dangerously-skip-permissions", "--model", "opus", "--resume", "old-id", "-n", "舊名", "--remote-control", "甲"],
            vec!["claude.exe", "-n", "甲", "--resume", sid, "--model", "sonnet", "--dangerously-skip-permissions", "--remote-control", "甲"],
        ),
        // 等號寫法
        (vec!["claude.exe", "--model=haiku", "--resume=abc", "--name=乙"], vec!["claude.exe", "-n", "甲", "--resume", sid, "--model", "sonnet"]),
        // --continue／-c／--fork-session／--session-id 都拿掉
        (vec!["claude.exe", "--continue", "-c", "--fork-session", "--session-id", "zzz"], vec!["claude.exe", "-n", "甲", "--resume", sid, "--model", "sonnet"]),
        // -r 不帶值（後面接旗標）
        (vec!["claude.exe", "-r", "--verbose"], vec!["claude.exe", "-n", "甲", "--resume", sid, "--model", "sonnet", "--verbose"]),
        // -r 帶值
        (vec!["claude.exe", "-r", "abc", "--verbose"], vec!["claude.exe", "-n", "甲", "--resume", sid, "--model", "sonnet", "--verbose"]),
        // 結尾缺值的 --model
        (vec!["claude.exe", "--verbose", "--model"], vec!["claude.exe", "-n", "甲", "--resume", sid, "--model", "sonnet", "--verbose"]),
        // -- 之後原樣保留（連同裡面長得像旗標的）
        (vec!["claude.exe", "--model", "opus", "--", "--model", "x"], vec!["claude.exe", "-n", "甲", "--resume", sid, "--model", "sonnet", "--", "--model", "x"]),
        // 路徑有空白、中文參數值
        (
            vec![r"C:\Program Files\Claude Code\claude.exe", "--add-dir", r"D:\我的 專案", "--model", "opus"],
            vec![r"C:\Program Files\Claude Code\claude.exe", "-n", "甲", "--resume", sid, "--model", "sonnet", "--add-dir", r"D:\我的 專案"],
        ),
        // node 腳本形式：程式佔兩個參數
        (
            vec!["node.exe", r"C:\x\claude-code\cli.js", "--model", "opus"],
            vec!["node.exe", r"C:\x\claude-code\cli.js", "-n", "甲", "--resume", sid, "--model", "sonnet"],
        ),
    ];
    for (input, want) in cases {
        assert_eq!(rewrite_args(&v(&input), sid, "甲", "sonnet"), v(&want), "輸入：{input:?}");
    }
}

#[test]
fn 改寫_名字是空的就不加n_也不帶回舊的() {
    let out = rewrite_args(&v(&["claude.exe", "-n", "舊"]), "sid", "", "opus");
    assert_eq!(out, v(&["claude.exe", "--resume", "sid", "--model", "opus"]));
}

#[test]
fn 改寫_結果再解析模型是新的() {
    let out = rewrite_args(&v(&["claude.exe", "--model", "opus"]), "sid", "甲", "haiku");
    assert_eq!(current_model(&out), Some("haiku".into()));
    // 冪等：再改一次不會累積重複旗標
    let again = rewrite_args(&out, "sid", "甲", "sonnet");
    assert_eq!(again.iter().filter(|a| *a == "--resume").count(), 1);
    assert_eq!(again.iter().filter(|a| *a == "--model").count(), 1);
    assert_eq!(current_model(&again), Some("sonnet".into()));
}

#[test]
fn 手動指令_路徑空白與單引號() {
    let m = manual_command(r"D:\my proj", &v(&[r"C:\Program Files\c\claude.exe", "-n", "it's", "--model", "opus"]));
    assert_eq!(m, r"Set-Location -LiteralPath 'D:\my proj'; & 'C:\Program Files\c\claude.exe' '-n' 'it''s' '--model' 'opus'");
}

// ---- 閒置判斷

#[test]
fn 閒置判斷() {
    assert!(is_idle(Some("idle")));
    assert!(is_idle(Some(" Idle ")));
    for s in ["busy", "waiting", "running", ""] {
        assert!(!is_idle(Some(s)), "{s}");
    }
    assert!(!is_idle(None), "沒有 status 欄位不能當閒置");
}

// ---- ASN 承載殼辨識

#[test]
fn 承載殼辨識() {
    let args = v(&["--dangerously-skip-permissions"]);
    let host = format!("powershell.exe {}", local::window_launcher_args("甲", r"C:\x y\claude.exe", &args));
    assert!(is_asn_host_cmdline(&host));
    assert!(!is_asn_host_cmdline("powershell.exe -NoLogo"));
    assert!(!is_asn_host_cmdline("powershell.exe -EncodedCommand AAAA"));
    assert!(!is_asn_host_cmdline("powershell.exe -EncodedCommand"));
}

// ---- 守門：只殺指定 PID

fn p(pid: u32, ppid: u32, name: &str) -> Proc {
    Proc { pid, ppid, name: name.into() }
}

fn table() -> Vec<Proc> {
    vec![
        p(4, 0, "system"),
        p(100, 4, "explorer.exe"),
        p(200, 100, "windowsterminal.exe"),
        p(210, 200, "pwsh.exe"),       // 使用者的殼
        p(220, 210, "claude.exe"),     // 目標
        p(221, 220, "node.exe"),       // 目標底下的 MCP 子程序
        p(222, 221, "cmd.exe"),
        p(230, 200, "pwsh.exe"),       // 同一個 WT 的另一個分頁
        p(231, 230, "claude.exe"),     // 別的 Claude（不能碰）
        p(300, 100, "asn.exe"),        // ASN 自己
        p(310, 300, "powershell.exe"), // ASN 的子程序
    ]
}

#[test]
fn 守門_pid_被重用_比父程序早建立的孤兒不算後代() {
    let t = table();
    // 222（cmd）其實是舊 221 留下的孤兒：建立時間比現在的 221 早
    let st = |pid: u32| match pid {
        220 => Some(1000),
        221 => Some(2000),
        222 => Some(1500),
        _ => None,
    };
    assert_eq!(kill_set_with(&t, 220, None, 300, &st), vec![221, 220]);
    // 查不到建立時間：維持原樣（不多殺也不少殺）
    assert_eq!(kill_set_with(&t, 220, None, 300, &|_| None), vec![222, 221, 220]);
    // 只有一邊查得到：維持原樣
    assert_eq!(kill_set_with(&t, 220, None, 300, &|p| if p == 222 { Some(1) } else { None }), vec![222, 221, 220]);
    // 正常順序（子比父晚）：全部算後代
    assert_eq!(kill_set_with(&t, 220, None, 300, &|p| Some(p as u64)), vec![222, 221, 220]);
    // 被排除的節點底下的孫子也不算
    let st2 = |pid: u32| match pid {
        220 => Some(1000),
        221 => Some(500),
        222 => Some(3000),
        _ => None,
    };
    assert_eq!(kill_set_with(&t, 220, None, 300, &st2), vec![220]);
}

#[test]
fn 守門_只含目標與它的後代_子先孫後() {
    let set = kill_set(&table(), 220, None, 300);
    assert_eq!(set, vec![222, 221, 220]);
    assert!(!set.contains(&231) && !set.contains(&210) && !set.contains(&200));
}

#[test]
fn 守門_父殼只有是直接父親才算() {
    let t = table();
    assert_eq!(kill_set(&t, 220, Some(210), 300), vec![222, 221, 220, 210]);
    assert_eq!(kill_set(&t, 220, Some(230), 300), vec![222, 221, 220], "別人的殼不收");
    assert_eq!(kill_set(&t, 220, Some(200), 300), vec![222, 221, 220], "祖父不收");
}

#[test]
fn 守門_絕不碰自己與自己的祖先() {
    let t = table();
    assert!(kill_set(&t, 300, None, 300).is_empty(), "不能殺自己");
    assert!(kill_set(&t, 100, None, 300).is_empty(), "不能殺自己的祖先 explorer");
    assert!(kill_set(&t, 0, None, 300).is_empty());
    assert!(kill_set(&t, 4, None, 300).is_empty());
    // 目標底下若剛好有 ASN 自己（開發時從目標啟動），也要被排除
    let mut t2 = table();
    t2.push(p(400, 220, "asn.exe"));
    let set = kill_set(&t2, 220, None, 400);
    assert!(set.is_empty(), "自己的祖先是目標：不動");
}

#[test]
fn 在wt分頁判斷() {
    let t = table();
    assert!(in_windows_terminal(&t, 220));
    assert!(!in_windows_terminal(&t, 310));
    assert!(!in_windows_terminal(&t, 99999));
}

#[test]
fn 程序表有環不會無限迴圈() {
    let t = vec![p(1, 2, "a"), p(2, 1, "b")];
    let _ = ancestors(&t, 1);
    assert!(kill_set(&t, 1, None, 9).len() <= 2);
}

// ---- 流程（假的作業系統）

struct Fake {
    alive: RefCell<HashSet<u32>>,
    cmd: RefCell<std::collections::HashMap<u32, String>>,
    table: Vec<Proc>,
    terminated: RefCell<Vec<u32>>,
    closed: RefCell<Vec<u32>>,
    /// 送關閉訊息後視窗是否真的關掉（模擬 conhost 視窗關閉連同殼一起收）
    close_works: bool,
    /// 結束時要連帶消失的（殼）
    close_takes: Vec<u32>,
}

impl Os for Fake {
    fn cmdline(&self, pid: u32) -> Option<String> {
        self.cmd.borrow().get(&pid).cloned()
    }
    fn processes(&self) -> Vec<Proc> {
        self.table.clone()
    }
    fn alive(&self, pid: u32) -> bool {
        self.alive.borrow().contains(&pid)
    }
    fn close_window(&self, pid: u32) -> bool {
        self.closed.borrow_mut().push(pid);
        if self.close_works {
            self.alive.borrow_mut().remove(&pid);
            for h in &self.close_takes {
                self.alive.borrow_mut().remove(h);
            }
        }
        self.close_works
    }
    fn terminate(&self, pid: u32) -> Result<(), String> {
        self.terminated.borrow_mut().push(pid);
        self.alive.borrow_mut().remove(&pid);
        Ok(())
    }
    fn own_pid(&self) -> u32 {
        300
    }
    fn sleep(&self, _ms: u64) {}
}

fn quick() -> Timing {
    Timing { close_grace_ms: 0, gone_wait_ms: 0, appear_wait_ms: 0, poll_ms: 1 }
}

// ---- 0.2.0：自帶終端裡的視窗（設計 1.2、1.3）

/// 程序樹：explorer(100) → wezterm-gui(500) → openconsole(501) → claude(502) → node(503)；另有舊式 conhost(600) → powershell(601) → claude(602)
struct WezFake {
    table: Vec<Proc>,
    alive: RefCell<HashSet<u32>>,
    own: Vec<(u32, u64)>,
    started: std::collections::HashMap<u32, u64>,
    cmd: std::collections::HashMap<u32, String>,
    trace: RefCell<Vec<String>>,
    stop_result: Result<(), String>,
}
impl Os for WezFake {
    fn cmdline(&self, pid: u32) -> Option<String> {
        self.cmd.get(&pid).cloned()
    }
    fn processes(&self) -> Vec<Proc> {
        self.table.clone()
    }
    fn alive(&self, pid: u32) -> bool {
        self.alive.borrow().contains(&pid)
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        self.started.get(&pid).copied()
    }
    fn close_window(&self, pid: u32) -> bool {
        self.trace.borrow_mut().push(format!("close_window:{pid}"));
        false
    }
    fn own_wez(&self) -> Vec<(u32, u64)> {
        self.own.clone()
    }
    fn stop_wez(&self, gui: u32) -> Result<(), String> {
        self.trace.borrow_mut().push(format!("stop_wez:{gui}"));
        self.stop_result.clone()
    }
    fn terminate(&self, pid: u32) -> Result<(), String> {
        self.trace.borrow_mut().push(format!("terminate:{pid}"));
        self.alive.borrow_mut().remove(&pid);
        Ok(())
    }
    fn own_pid(&self) -> u32 {
        300
    }
    fn sleep(&self, _ms: u64) {}
}
fn wez_fake(own: Vec<(u32, u64)>, gui_now: Option<u64>) -> WezFake {
    let table = vec![p(100, 1, "explorer.exe"), p(300, 100, "asn.exe"), p(500, 100, "wezterm-gui.exe"), p(501, 500, "openconsole.exe"), p(502, 501, "claude.exe"), p(503, 502, "node.exe"), p(600, 100, "conhost.exe"), p(601, 600, "powershell.exe"), p(602, 601, "claude.exe")];
    let mut started = std::collections::HashMap::new();
    if let Some(t) = gui_now {
        started.insert(500, t);
    }
    let script = super::local::window_launcher_args("舊", "claude.exe", &[]);
    WezFake {
        table,
        alive: RefCell::new([100, 300, 500, 501, 502, 503, 600, 601, 602].into_iter().collect()),
        own,
        started,
        cmd: [(601, format!("powershell.exe {script}"))].into_iter().collect(),
        trace: RefCell::new(vec![]),
        stop_result: Ok(()),
    }
}

#[test]
fn asn_開的判斷_對照表命中且建立時間相符才算() {
    let f = wez_fake(vec![(500, 1_000)], Some(1_000));
    assert_eq!(asn_wez_of(&f, &f.table, 502), Some(500), "claude 往上找到對照表裡的 GUI（中間隔一層 OpenConsole）");
    assert_eq!(asn_wez_of(&f, &f.table, 503), Some(500), "claude 底下的子程序也一樣");
    assert!(opened_by_asn(&f, &f.table, 502));
    // 建立時間不符：編號被別的程序拿去用了
    let f = wez_fake(vec![(500, 1_000)], Some(2_000));
    assert_eq!(asn_wez_of(&f, &f.table, 502), None);
    assert!(!opened_by_asn(&f, &f.table, 502));
    // 查不到建立時間也不算
    let f = wez_fake(vec![(500, 1_000)], None);
    assert_eq!(asn_wez_of(&f, &f.table, 502), None);
    // 不在對照表：使用者自己開的 WezTerm
    let f = wez_fake(vec![], Some(1_000));
    assert_eq!(asn_wez_of(&f, &f.table, 502), None);
    assert!(!opened_by_asn(&f, &f.table, 502), "不認得的一律當外部");
}

#[test]
fn asn_開的判斷_舊式主控台照舊認得() {
    let f = wez_fake(vec![], None);
    assert_eq!(asn_host_of(&f, &f.table, 602), Some(601), "升級前開的舊視窗：承載 PowerShell");
    assert!(opened_by_asn(&f, &f.table, 602));
    assert_eq!(asn_wez_of(&f, &f.table, 602), None);
}

#[test]
fn 關閉自帶終端裡的視窗_先結束_claude_那棵再收_gui_不送關閉訊息() {
    let f = wez_fake(vec![(500, 1_000)], Some(1_000));
    let host = asn_host_of(&f, &f.table, 502);
    assert_eq!(host, None, "沒有承載殼");
    let allowed = kill_set_with(&f.table, 502, host, 300, &|_| None);
    assert_eq!(allowed, vec![503, 502], "只有 claude 與子程序，不含 GUI 與 OpenConsole");
    // 呼叫端照舊傳 polite=host.is_some()（false）；就算傳 true，自帶終端裡的也不送關閉訊息
    close_session(&f, &quick(), 502, &allowed, host, true).unwrap();
    assert_eq!(*f.trace.borrow(), vec!["terminate:503".to_string(), "terminate:502".into(), "stop_wez:500".into()], "先結束 claude 那棵，再收 GUI");
}

#[test]
fn 關閉時_gui_建立時間不符就不收_也不送關閉訊息() {
    let f = wez_fake(vec![(500, 1_000)], Some(2_000));
    let allowed = kill_set_with(&f.table, 502, None, 300, &|_| None);
    close_session(&f, &quick(), 502, &allowed, None, false).unwrap();
    assert_eq!(*f.trace.borrow(), vec!["terminate:503".to_string(), "terminate:502".into()], "不認得的 GUI 不動");
}

#[test]
fn 收_gui_之前_底下還有別的程序就不收() {
    // 使用者在那扇 WezTerm 多開了一個分頁：openconsole(505) → pwsh(506)
    let mut f = wez_fake(vec![(500, 1_000)], Some(1_000));
    f.table.extend([p(505, 500, "openconsole.exe"), p(506, 505, "pwsh.exe")]);
    f.alive.borrow_mut().extend([505, 506]);
    let allowed = kill_set_with(&f.table, 502, None, 300, &|_| None);
    close_session(&f, &quick(), 502, &allowed, None, false).unwrap();
    assert_eq!(*f.trace.borrow(), vec!["terminate:503".to_string(), "terminate:502".into()], "別的分頁還在：只結束 claude 那棵，不收 GUI");
    // 只剩窗格宿主與已結束的 claude：收
    let f = wez_fake(vec![(500, 1_000)], Some(1_000));
    let allowed = kill_set_with(&f.table, 502, None, 300, &|_| None);
    close_session(&f, &quick(), 502, &allowed, None, false).unwrap();
    assert!(f.trace.borrow().contains(&"stop_wez:500".to_string()));
    assert!(!wez_has_others(&f, 500, &allowed));
    // 底下的程序已經結束（程序表殘留）不算
    let mut f = wez_fake(vec![(500, 1_000)], Some(1_000));
    f.table.push(p(507, 500, "cmd.exe"));
    assert!(!wez_has_others(&f, 500, &[502, 503]), "507 不在活著的清單裡");
    f.alive.borrow_mut().insert(507);
    assert!(wez_has_others(&f, 500, &[502, 503]));
}

#[test]
fn 關閉時_收_gui_失敗不算關閉失敗() {
    let mut f = wez_fake(vec![(500, 1_000)], Some(1_000));
    f.stop_result = Err("這個程式編號現在是別的程序".into());
    let allowed = kill_set_with(&f.table, 502, None, 300, &|_| None);
    assert!(close_session(&f, &quick(), 502, &allowed, None, false).is_ok(), "claude 已經結束，視窗停在最後畫面");
}

// ---- B2c：開在共用終端服務（mux）裡的夥伴視窗

/// 程序樹：explorer(100) → asn(300)；mux(700) → openconsole(701)；mux(700) → claude(702) → node(703)
struct MuxFake {
    table: Vec<Proc>,
    alive: RefCell<HashSet<u32>>,
    sess: Option<String>,
    stop_result: Result<(), String>,
    trace: RefCell<Vec<String>>,
}
impl Os for MuxFake {
    fn cmdline(&self, _pid: u32) -> Option<String> {
        None
    }
    fn processes(&self) -> Vec<Proc> {
        self.table.clone()
    }
    fn alive(&self, pid: u32) -> bool {
        self.alive.borrow().contains(&pid)
    }
    fn close_window(&self, pid: u32) -> bool {
        self.trace.borrow_mut().push(format!("close_window:{pid}"));
        false
    }
    fn stop_wez(&self, gui: u32) -> Result<(), String> {
        self.trace.borrow_mut().push(format!("stop_wez:{gui}"));
        Ok(())
    }
    fn mux_session_of(&self, pid: u32) -> Option<String> {
        if pid != 702 {
            return None;
        }
        self.sess.clone()
    }
    fn stop_mux_session(&self, id: &str) -> Result<(), String> {
        self.trace.borrow_mut().push(format!("stop_mux:{id}"));
        self.stop_result.clone()
    }
    fn terminate(&self, pid: u32) -> Result<(), String> {
        self.trace.borrow_mut().push(format!("terminate:{pid}"));
        self.alive.borrow_mut().remove(&pid);
        Ok(())
    }
    fn own_pid(&self) -> u32 {
        300
    }
    fn sleep(&self, _ms: u64) {}
}
fn mux_fake(sess: Option<&str>) -> MuxFake {
    let table = vec![p(100, 1, "explorer.exe"), p(300, 100, "asn.exe"), p(700, 100, "wezterm-mux-server.exe"), p(701, 700, "openconsole.exe"), p(702, 700, "claude.exe"), p(703, 702, "node.exe")];
    MuxFake { table, alive: RefCell::new([100, 300, 700, 701, 702, 703].into_iter().collect()), sess: sess.map(String::from), stop_result: Ok(()), trace: RefCell::new(vec![]) }
}

#[test]
fn asn_開的判斷_共用終端裡對照表認得的窗格也算_認不得的不算() {
    // 關閉時的回覆靠它：mux 窗格會整個收掉，不能說「原本的終端機分頁會留下」（B4 工作機實測）
    let f = mux_fake(Some("7"));
    assert!(opened_by_asn(&f, &f.table, 702));
    let f = mux_fake(None);
    assert!(!opened_by_asn(&f, &f.table, 702), "在某個 mux 底下但對照表沒記：當外部");
}

#[test]
fn 找_mux_祖先_往上八層內_要查得到建立時間() {
    let f = mux_fake(None);
    assert_eq!(mux_ancestor(&f.table, 702, &|p| Some(u64::from(p) * 10)), Some((700, 7000)));
    assert_eq!(mux_ancestor(&f.table, 703, &|p| Some(u64::from(p) * 10)), Some((700, 7000)), "子程序也一樣");
    assert_eq!(mux_ancestor(&f.table, 702, &|_| None), None, "查不到建立時間就不認");
    assert_eq!(mux_ancestor(&f.table, 300, &|_| Some(1)), None, "ASN 自己不在任何 mux 底下");
}

#[test]
fn 關閉共用終端裡的視窗_先結束_claude_那棵_再關窗格_不碰_mux_與自帶_gui() {
    let f = mux_fake(Some("7"));
    let allowed = kill_set_with(&f.table, 702, None, 300, &|_| None);
    assert_eq!(allowed, vec![703, 702], "mux 是 claude 的祖先，不在可結束的清單裡");
    close_session(&f, &quick(), 702, &allowed, None, false).unwrap();
    assert_eq!(*f.trace.borrow(), vec!["terminate:703".to_string(), "terminate:702".into(), "stop_mux:7".into()], "先結束 claude，再關那一個窗格");
    assert!(f.alive(700), "mux 還活著");
}

#[test]
fn 關閉共用終端裡的視窗_認不出窗格或關窗格失敗_不算關閉失敗() {
    let f = mux_fake(None);
    let allowed = kill_set_with(&f.table, 702, None, 300, &|_| None);
    close_session(&f, &quick(), 702, &allowed, None, false).unwrap();
    assert_eq!(*f.trace.borrow(), vec!["terminate:703".to_string(), "terminate:702".into()], "對照表認不出這個窗格：不下任何關窗格指令");
    let mut f = mux_fake(Some("7"));
    f.stop_result = Err("沒有這個終端".into());
    let allowed = kill_set_with(&f.table, 702, None, 300, &|_| None);
    assert!(close_session(&f, &quick(), 702, &allowed, None, false).is_ok(), "claude 已經結束，窗格停在最後畫面");
}

#[test]
fn 關閉舊式主控台視窗_照舊先送關閉訊息_不碰自帶終端() {
    let f = wez_fake(vec![(500, 1_000)], Some(1_000));
    let host = asn_host_of(&f, &f.table, 602);
    let allowed = kill_set_with(&f.table, 602, host, 300, &|_| None);
    close_session(&f, &quick(), 602, &allowed, host, host.is_some()).unwrap();
    let tr = f.trace.borrow();
    assert_eq!(tr.first().map(String::as_str), Some("close_window:602"), "舊式視窗照舊先送關閉訊息");
    assert!(!tr.iter().any(|x| x.starts_with("stop_wez")));
}

fn write_session(dir: &Path, pid: u32, sid: &str, name: &str, status: &str, cwd: &str) {
    let j = json!({ "pid": pid, "sessionId": sid, "name": name, "status": status, "cwd": cwd, "kind": "interactive", "startedAt": 1000 + pid });
    std::fs::write(dir.join(format!("{pid}.json")), serde_json::to_string(&j).unwrap()).unwrap();
}

struct Env {
    _tmp: tempfile::TempDir,
    dir: PathBuf,
    work: PathBuf,
}

fn env(status: &str) -> (Env, Fake) {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("sessions");
    std::fs::create_dir_all(&dir).unwrap();
    let work = tmp.path().join("work dir 中文");
    std::fs::create_dir_all(&work).unwrap();
    write_session(&dir, 220, "sid-220", "擁有者", status, work.to_str().unwrap());
    // 別的視窗，名字不同
    write_session(&dir, 231, "sid-231", "別人", "idle", work.to_str().unwrap());
    let mut cmd = std::collections::HashMap::new();
    cmd.insert(220, r#""C:\Program Files\Claude\claude.exe" --dangerously-skip-permissions --model opus -n "擁有者" --remote-control "擁有者""#.to_string());
    cmd.insert(231, r#"claude.exe --model haiku"#.to_string());
    let fake = Fake {
        alive: RefCell::new([220, 221, 222, 210, 230, 231, 300].into_iter().collect()),
        cmd: RefCell::new(cmd),
        table: table(),
        terminated: RefCell::new(vec![]),
        closed: RefCell::new(vec![]),
        close_works: false,
        close_takes: vec![],
    };
    (Env { _tmp: tmp, dir, work }, fake)
}

fn run_req() -> SwitchRunReq {
    SwitchRunReq { partner_id: crate::bridge::alert_key::test_partner("擁有者"), pid: 220, session_id: "sid-220".into(), model: "sonnet".into(), window: Some(Ok(220)) }
}

/// 入口照代號認出 `pid` 這個程序之後的查詢請求；`None`＝入口沒認到這一位
fn query_req(pid: Option<u32>) -> SwitchQueryReq {
    SwitchQueryReq { partner_id: crate::bridge::alert_key::test_partner("擁有者"), window: pid.map(Ok) }
}

#[test]
fn 查詢_讀到模型與閒置() {
    let (e, f) = env("idle");
    let q = query_with(&f, &e.dir, &query_req(Some(220)));
    assert!(q.ok && q.can_switch && q.idle);
    assert_eq!(q.pid, Some(220));
    assert_eq!(q.session_id.as_deref(), Some("sid-220"));
    assert_eq!(q.model.as_deref(), Some("opus"));
    let j = serde_json::to_value(&q).unwrap();
    assert_eq!(j["canSwitch"], true, "回給前端的是 camelCase");
    assert_eq!(j["sessionId"], "sid-220");
}

/// #2479：同名的兩扇視窗，查詢只看入口認出的那一扇，不會挑到同名的另一扇、也不會因為同名回「不確定」
#[test]
fn 查詢_同名兩扇視窗只認被指定那一扇() {
    let (e, f) = env("idle");
    write_session(&e.dir, 232, "sid-232", "擁有者", "idle", e.work.to_str().unwrap());
    f.cmd.borrow_mut().insert(232, "claude.exe --model haiku".into());
    f.alive.borrow_mut().insert(232);
    let first = query_with(&f, &e.dir, &query_req(Some(220)));
    let second = query_with(&f, &e.dir, &query_req(Some(232)));
    assert_eq!((first.pid, first.model.as_deref()), (Some(220), Some("opus")));
    assert_eq!((second.pid, second.model.as_deref()), (Some(232), Some("haiku")));
}

#[test]
fn 查詢_使用者自己開的視窗與承載殼開的視窗分得出來() {
    // 預設的程序表：父殼是使用者的 pwsh，不是 ASN 承載殼
    let (e, f) = env("idle");
    let q = query_with(&f, &e.dir, &query_req(Some(220)));
    assert!(q.can_switch && q.own_window, "使用者自己開的視窗");
    assert_eq!(serde_json::to_value(&q).unwrap()["ownWindow"], true);
    // 父殼是 ASN 的承載殼
    let (e, mut f) = env("idle");
    f.cmd.borrow_mut().insert(210, format!("powershell.exe {}", local::window_launcher_args("擁有者", "claude.exe", &v(&["--model", "opus"]))));
    f.table = vec![p(4, 0, "system"), p(100, 4, "explorer.exe"), p(210, 100, "powershell.exe"), p(220, 210, "claude.exe"), p(300, 100, "asn.exe")];
    let q = query_with(&f, &e.dir, &query_req(Some(220)));
    assert!(q.can_switch && !q.own_window, "ASN 開的視窗");
}

/// 使用者自己開的視窗（沒有 ASN 的承載殼）也能切：只結束 claude 那棵，不碰使用者的殼，並照原參數接續重開
#[test]
fn 切換_使用者自己開的視窗_不碰使用者的殼() {
    let (e, f) = env("idle");
    let dir = e.dir.clone();
    let work = e.work.clone();
    let r = run_with(&f, &e.dir, &run_req(), &|plan| {
        assert!(plan.argv.windows(2).any(|w| w == ["--resume", "sid-220"]));
        write_session(&dir, 503, "sid-220", &plan.name, "idle", work.to_str().unwrap());
        f.alive.borrow_mut().insert(503);
        Ok(())
    }, &quick());
    assert_eq!(r["ok"], true, "{r}");
    let killed = f.terminated.borrow().clone();
    assert!(killed.contains(&220) && !killed.contains(&210) && !killed.contains(&200), "{killed:?}");
}

/// 「Gemini審查」審查指出（我核對過成立）：run_with 把 close_session 的 polite 寫死 true，使用者自己開的視窗（沒有 ASN 承載殼）
/// 也會被送 WM_CLOSE，而 close_session 的說明與 partner_ops／codex_ops 都是 host.is_some()——那種視窗不送關閉訊息，免得把使用者的終端機一起關掉
#[test]
fn 切換_使用者自己開的視窗_不送關閉訊息_只結束_claude_那棵() {
    let (e, f) = env("idle");
    let dir = e.dir.clone();
    let work = e.work.clone();
    let r = run_with(&f, &e.dir, &run_req(), &|plan| {
        write_session(&dir, 503, "sid-220", &plan.name, "idle", work.to_str().unwrap());
        f.alive.borrow_mut().insert(503);
        Ok(())
    }, &quick());
    assert_eq!(r["ok"], true, "{r}");
    assert!(f.closed.borrow().is_empty(), "使用者自己開的視窗不能送關閉訊息（會把他的終端機一起關掉）：{:?}", f.closed.borrow());
    assert!(f.terminated.borrow().contains(&220), "要改成直接結束 claude 那棵");
}

#[test]
fn 切換_asn_開的視窗_才先送關閉訊息() {
    let (e, mut f) = env("idle");
    f.cmd.borrow_mut().insert(210, format!("powershell.exe {}", local::window_launcher_args("擁有者", "claude.exe", &v(&["--model", "opus"]))));
    f.table = vec![p(4, 0, "system"), p(100, 4, "explorer.exe"), p(210, 100, "powershell.exe"), p(220, 210, "claude.exe"), p(300, 100, "asn.exe")];
    let dir = e.dir.clone();
    let work = e.work.clone();
    let r = run_with(&f, &e.dir, &run_req(), &|plan| {
        write_session(&dir, 503, "sid-220", &plan.name, "idle", work.to_str().unwrap());
        f.alive.borrow_mut().insert(503);
        Ok(())
    }, &quick());
    assert_eq!(r["ok"], true, "{r}");
    assert!(f.closed.borrow().contains(&220), "ASN 開的視窗（有承載殼）照舊先送關閉訊息：{:?}", f.closed.borrow());
}

#[test]
fn 查詢_沒指定模型_model欄位不出現() {
    let (e, f) = env("idle");
    f.cmd.borrow_mut().insert(220, "claude.exe -n 擁有者".into());
    let q = query_with(&f, &e.dir, &query_req(Some(220)));
    assert!(q.can_switch && q.model.is_none());
    assert!(serde_json::to_value(&q).unwrap().get("model").is_none());
}

#[test]
fn 查詢_忙碌不閒置_有原因() {
    let (e, f) = env("busy");
    let q = query_with(&f, &e.dir, &query_req(Some(220)));
    assert!(q.can_switch && !q.idle);
    assert!(q.reason.unwrap().contains("閒置"));
}

#[test]
fn 查詢_找不到_讀不到命令列_不是claude() {
    let (e, f) = env("idle");
    assert!(!query_with(&f, &e.dir, &query_req(Some(999))).can_switch, "入口認出的程序沒有工作階段記錄");
    let none = query_with(&f, &e.dir, &query_req(None));
    assert!(none.ok && !none.can_switch, "入口沒認到這一位＝找不到，不退回拿名字猜");
    assert_eq!(none.reason.as_deref(), Some("找不到這個夥伴的 Claude 視窗"));
    f.cmd.borrow_mut().remove(&220);
    let q = query_with(&f, &e.dir, &query_req(Some(220)));
    assert!(!q.can_switch && q.reason.unwrap().contains("啟動參數"));
    f.cmd.borrow_mut().insert(220, "notepad.exe".into());
    let q = query_with(&f, &e.dir, &query_req(Some(220)));
    assert!(!q.can_switch && q.reason.unwrap().contains("不是 Claude"));
}

#[test]
fn 切換_忙碌時拒絕_什麼都不殺() {
    let (e, f) = env("busy");
    let r = run_with(&f, &e.dir, &run_req(), &|_| panic!("不該重開"), &quick());
    assert_eq!(r["ok"], false);
    assert_eq!(r["stage"], "check");
    assert!(f.terminated.borrow().is_empty() && f.closed.borrow().is_empty());
}

#[test]
fn 切換_編號或名字或pid對不上_拒絕() {
    let (e, f) = env("idle");
    let mut r = run_req();
    r.session_id = "別的編號".into();
    assert_eq!(run_with(&f, &e.dir, &r, &|_| panic!(), &quick())["stage"], "check");
    let mut r = run_req();
    r.pid = 999;
    assert_eq!(run_with(&f, &e.dir, &r, &|_| panic!(), &quick())["stage"], "check");
    let mut r = run_req();
    r.window = Some(Ok(231)); // 入口認出的是另一位夥伴的程序（前端帶的 220 不是這位現在的視窗）
    assert_eq!(run_with(&f, &e.dir, &r, &|_| panic!(), &quick())["stage"], "check");
    let mut r = run_req();
    r.window = None; // 入口沒認到這一位
    assert_eq!(run_with(&f, &e.dir, &r, &|_| panic!(), &quick())["stage"], "check");
    let mut r = run_req();
    r.model = "opus; rm -rf".into();
    assert_eq!(run_with(&f, &e.dir, &r, &|_| panic!(), &quick())["stage"], "check");
    assert!(f.terminated.borrow().is_empty());
}

#[test]
fn 切換_不碰自己() {
    let (e, f) = env("idle");
    write_session(&e.dir, 300, "sid-300", "ASN", "idle", e.work.to_str().unwrap());
    f.cmd.borrow_mut().insert(300, "claude.exe".into());
    let r = run_with(&f, &e.dir, &SwitchRunReq { partner_id: crate::bridge::alert_key::test_partner("ASN"), pid: 300, session_id: "sid-300".into(), model: "opus".into(), window: Some(Ok(300)) }, &|_| panic!(), &quick());
    assert_eq!(r["ok"], false);
    assert!(f.terminated.borrow().is_empty());
}

#[test]
fn 切換_成功_只殺目標那棵_並照新參數重開() {
    let (e, f) = env("idle");
    let dir = e.dir.clone();
    let launched: RefCell<Option<Vec<String>>> = RefCell::new(None);
    let r = {
        let launch = |plan: &Plan| -> Result<(), String> {
            assert!(plan.in_wt);
            assert_eq!(plan.cwd, e.work);
            *launched.borrow_mut() = Some(plan.argv.clone());
            // 模擬新視窗起來：寫新的工作階段、程序活著
            write_session(&dir, 500, "sid-220", &plan.name, "idle", e.work.to_str().unwrap());
            f.alive.borrow_mut().insert(500);
            Ok(())
        };
        run_with(&f, &e.dir, &run_req(), &launch, &quick())
    };
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(r["newPid"], 500);
    // 只結束 220 底下那棵（222、221、220），沒有碰 210（使用者的殼）、230、231、200
    assert_eq!(*f.terminated.borrow(), vec![222, 221, 220]);
    for keep in [210u32, 230, 231, 200, 300] {
        assert!(!f.terminated.borrow().contains(&keep), "{keep}");
    }
    let argv = launched.borrow().clone().unwrap();
    assert_eq!(argv[0], r"C:\Program Files\Claude\claude.exe");
    assert_eq!(current_model(&argv), Some("sonnet".into()));
    let pos = argv.iter().position(|a| a == "--resume").unwrap();
    assert_eq!(argv[pos + 1], "sid-220");
    assert!(argv.windows(2).any(|w| w == ["-n", "擁有者"]));
    assert!(argv.contains(&"--dangerously-skip-permissions".to_string()));
    assert!(r["manual"].as_str().unwrap().contains("'--model' 'sonnet'"));
}

#[test]
fn 切換_送關閉訊息後視窗走了_就不再強殺() {
    let (e, mut f) = env("idle");
    f.close_works = true;
    // 不在 WT：目標的父殼是 ASN 承載殼 210（改命令列）
    let args = v(&["--model", "opus"]);
    f.cmd.borrow_mut().insert(210, format!("powershell.exe {}", local::window_launcher_args("擁有者", "claude.exe", &args)));
    f.table = vec![p(4, 0, "system"), p(100, 4, "explorer.exe"), p(210, 100, "powershell.exe"), p(220, 210, "claude.exe"), p(231, 100, "claude.exe"), p(300, 100, "asn.exe")];
    f.close_takes = vec![210];
    let dir = e.dir.clone();
    let work = e.work.clone();
    let r = run_with(
        &f,
        &e.dir,
        &run_req(),
        &|plan| {
            assert!(!plan.in_wt);
            write_session(&dir, 501, "sid-220", &plan.name, "idle", work.to_str().unwrap());
            f.alive.borrow_mut().insert(501);
            Ok(())
        },
        &quick(),
    );
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(*f.closed.borrow(), vec![220]);
    assert!(f.terminated.borrow().is_empty(), "視窗關了就不該再強殺：{:?}", f.terminated.borrow());
}

#[test]
fn 切換_父殼是asn承載殼_一起收() {
    let (e, mut f) = env("idle");
    let args = v(&["--model", "opus"]);
    f.cmd.borrow_mut().insert(210, format!("powershell.exe {}", local::window_launcher_args("擁有者", "claude.exe", &args)));
    f.table = vec![p(4, 0, "system"), p(100, 4, "explorer.exe"), p(210, 100, "powershell.exe"), p(220, 210, "claude.exe"), p(231, 100, "claude.exe"), p(300, 100, "asn.exe")];
    let dir = e.dir.clone();
    let work = e.work.clone();
    let r = run_with(
        &f,
        &e.dir,
        &run_req(),
        &|plan| {
            write_session(&dir, 502, "sid-220", &plan.name, "idle", work.to_str().unwrap());
            f.alive.borrow_mut().insert(502);
            Ok(())
        },
        &quick(),
    );
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(*f.terminated.borrow(), vec![220, 210]);
}

#[test]
fn 切換_一般殼不是asn承載殼_不收() {
    let (e, f) = env("idle");
    f.cmd.borrow_mut().insert(210, "pwsh.exe -NoLogo".into());
    let dir = e.dir.clone();
    let work = e.work.clone();
    let r = run_with(
        &f,
        &e.dir,
        &run_req(),
        &|plan| {
            write_session(&dir, 503, "sid-220", &plan.name, "idle", work.to_str().unwrap());
            f.alive.borrow_mut().insert(503);
            Ok(())
        },
        &quick(),
    );
    assert_eq!(r["ok"], true);
    assert!(!f.terminated.borrow().contains(&210));
}

#[test]
fn 切換_重開失敗_給手動指令_並標示原視窗已關() {
    let (e, f) = env("idle");
    let r = run_with(&f, &e.dir, &run_req(), &|_| Err("wt 壞了".into()), &quick());
    assert_eq!(r["ok"], false);
    assert_eq!(r["stage"], "launch");
    assert_eq!(r["closed"], true);
    assert!(r["manual"].as_str().unwrap().contains("--resume"));
    assert!(r["reason"].as_str().unwrap().contains("wt 壞了"));
}

#[test]
fn 切換_新對話一直沒出現_回報驗證失敗() {
    let (e, f) = env("idle");
    let r = run_with(&f, &e.dir, &run_req(), &|_| Ok(()), &quick());
    assert_eq!(r["ok"], false);
    assert_eq!(r["stage"], "verify");
    assert!(!r["manual"].as_str().unwrap().is_empty());
}

#[test]
fn 切換_名字不同的新對話不算成功() {
    let (e, f) = env("idle");
    let dir = e.dir.clone();
    let work = e.work.clone();
    let r = run_with(
        &f,
        &e.dir,
        &run_req(),
        &|_| {
            write_session(&dir, 504, "sid-220", "另一個名字", "idle", work.to_str().unwrap());
            f.alive.borrow_mut().insert(504);
            Ok(())
        },
        &quick(),
    );
    assert_eq!(r["ok"], false);
    assert_eq!(r["stage"], "verify");
}

#[test]
fn 切換_原程序殺不掉_不重開() {
    struct Stubborn(Fake);
    impl Os for Stubborn {
        fn cmdline(&self, pid: u32) -> Option<String> { self.0.cmdline(pid) }
        fn processes(&self) -> Vec<Proc> { self.0.processes() }
        fn alive(&self, pid: u32) -> bool { pid == 220 || self.0.alive(pid) }
        fn close_window(&self, _pid: u32) -> bool { false }
        fn terminate(&self, _pid: u32) -> Result<(), String> { Ok(()) }
        fn own_pid(&self) -> u32 { 300 }
        fn sleep(&self, _ms: u64) {}
    }
    let (e, f) = env("idle");
    let s = Stubborn(f);
    let r = run_with(&s, &e.dir, &run_req(), &|_| panic!("原程序還在，不能重開"), &quick());
    assert_eq!(r["ok"], false);
    assert_eq!(r["stage"], "close");
    assert_eq!(r["closed"], false);
}

#[test]
fn 工作資料夾不存在_拒絕() {
    let (e, f) = env("idle");
    write_session(&e.dir, 220, "sid-220", "擁有者", "idle", r"Z:\ASN-不存在-xyz");
    let r = run_with(&f, &e.dir, &run_req(), &|_| panic!(), &quick());
    assert_eq!(r["stage"], "check");
    assert!(f.terminated.borrow().is_empty());
}

// ---- 真機手動測試（假主控台程式）

/// 真機手動測試：用 ping.exe 當假的 Claude（命令列長得像 claude 的參數），
/// 驗證「Win32 讀別的程序命令列 → 解析 → 只結束指定 PID → 照新參數重開 → 確認新舊 pid」整條路。
/// 全程只結束自己啟動並記下 PID 的程序。
/// 執行：cargo test --manifest-path src-tauri/Cargo.toml -- --ignored 真機_ --nocapture
#[cfg(windows)]
#[test]
#[ignore]
fn 真機_讀命令列_結束_重開() {
    // 會在桌面上開出真的視窗，只准人手動跑
    if std::env::var("ASN_MANUAL_TEST").as_deref() != Ok("1") { eprintln!("略過：要手動跑請設 ASN_MANUAL_TEST=1"); return; }
    use crate::nowin::NoWindow;
    use std::process::Command;
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("sessions");
    std::fs::create_dir_all(&dir).unwrap();
    let work = tmp.path().join("工作 資料夾");
    std::fs::create_dir_all(&work).unwrap();

    struct Reap(Vec<u32>);
    impl Drop for Reap {
        fn drop(&mut self) {
            for p in &self.0 {
                let _ = winapi::terminate(*p);
            }
        }
    }
    let mut reap = Reap(vec![]);

    // 假 Claude：一支只會睡 60 秒的 PowerShell 腳本，命令列帶一串像 claude 的參數（含空白與中文的名字）
    let script = tmp.path().join("fake-claude.ps1");
    std::fs::write(&script, "Start-Sleep -Seconds 60\n").unwrap();
    let child = Command::new("powershell.exe")
        .no_window()
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(&script)
        .args(["--model", "opus", "-n", "假 擁有者", "--resume", "old-sid"])
        .spawn()
        .expect("開假程式");
    let pid = child.id();
    reap.0.push(pid);
    std::mem::forget(child);
    std::thread::sleep(Duration::from_millis(1500));

    // 1. 讀命令列
    let line = winapi::cmdline_of(pid).expect("讀得到命令列");
    println!("命令列：{line}");
    let args = parse_cmdline(&line);
    assert!(args[0].to_lowercase().ends_with("powershell.exe"), "{args:?}");
    assert_eq!(current_model(&args), Some("opus".into()), "{args:?}");
    assert!(args.contains(&"假 擁有者".to_string()));

    // 2. 改寫參數（假程式不是 claude，所以直接測改寫、守門、結束、重開，不經 resolve）
    let new_args = rewrite_args(&args, "sid-real", "假 擁有者", "haiku");
    assert_eq!(current_model(&new_args), Some("haiku".into()));
    assert!(!new_args.contains(&"old-sid".to_string()));

    // 3. 守門：用真的程序表算允許清單，只含這個 pid 與它的後代
    let table = winapi::process_table();
    let own = std::process::id();
    let allowed = kill_set(&table, pid, None, own);
    println!("允許結束：{allowed:?}");
    assert!(allowed.contains(&pid) && !allowed.contains(&own));
    let desc: Vec<u32> = table.iter().filter(|p| p.ppid == pid).map(|p| p.pid).collect();
    for d in &desc {
        assert!(allowed.contains(d), "後代 {d} 要在允許清單");
    }
    for pid_ in &allowed {
        winapi::terminate(*pid_).unwrap();
    }
    std::thread::sleep(Duration::from_millis(500));
    assert!(!console::win::pid_alive(pid), "原程序應該已經消失");
    assert!(console::win::pid_alive(own), "自己不能被殺");

    // 4. 重開：走跟 App 一樣的 powershell -NoExit 承載（程式換成 cmd，帶新參數的 ping 部分）
    let host = local::start_window("假 擁有者", "cmd.exe", &["/d".into(), "/c".into(), "ping -n 60 127.0.0.1 >nul".into()], &work, true).expect("重開");
    reap.0.push(host);
    std::thread::sleep(Duration::from_millis(800));
    assert!(console::win::pid_alive(host), "新承載殼應該活著");
    let host_line = winapi::cmdline_of(host).expect("讀得到承載殼命令列");
    assert!(is_asn_host_cmdline(&host_line), "{host_line}");
    // 5. 收掉自己開的：承載殼底下的整棵
    let table = winapi::process_table();
    for k in kill_set(&table, host, None, own) {
        let _ = winapi::terminate(k);
    }
    std::thread::sleep(Duration::from_millis(400));
    assert!(!console::win::pid_alive(host));
}

// ---- 讀程序的工作資料夾（方案 B：接手使用者自己開的 pi 要靠它找對話）----
#[test]
fn 工作資料夾正規化() {
    assert_eq!(normalize_cwd(r"C:\Users\alice"), r"C:\Users\alice");
    assert_eq!(normalize_cwd(r"C:\Users\alice\"), r"C:\Users\alice", "去尾端斜線");
    assert_eq!(normalize_cwd("D:/x/y/"), "D:/x/y", "正斜線也去");
    assert_eq!(normalize_cwd(r"\\?\C:\work"), r"C:\work", "去 verbatim 前綴");
    assert_eq!(normalize_cwd(r"C:\"), r"C:\", "磁碟根目錄保留一條斜線");
    assert_eq!(normalize_cwd("  C:/  "), r"C:\");
    assert_eq!(normalize_cwd(""), "");
    assert_eq!(normalize_cwd("/"), "", "只有斜線＝空（呼叫端當讀不到）");
}

#[test]
fn os_的_cwd_預設讀不到_現有的假_os_不用改() {
    // 只實作必要的方法、沒寫 cwd 的 Os：照樣編得過，cwd 回 None
    struct Bare;
    impl Os for Bare {
        fn cmdline(&self, _pid: u32) -> Option<String> {
            None
        }
        fn processes(&self) -> Vec<Proc> {
            vec![]
        }
        fn alive(&self, _pid: u32) -> bool {
            false
        }
        fn close_window(&self, _pid: u32) -> bool {
            false
        }
        fn terminate(&self, _pid: u32) -> Result<(), String> {
            Ok(())
        }
    }
    assert_eq!(Bare.cwd(1), None);
}

/// 真的讀：自己、以及自己開的子程序（指定了工作資料夾）。只動自己啟動的程序
#[cfg(windows)]
#[test]
fn 讀自己與子程序的工作資料夾() {
    use crate::nowin::NoWindow;
    let mine = std::env::current_dir().unwrap();
    let got = winapi::cwd_of(std::process::id()).expect("讀得到自己的");
    assert_eq!(normalize_cwd(&mine.to_string_lossy()).to_lowercase(), got.to_lowercase());
    let d = tempfile::tempdir().unwrap();
    let mut child = std::process::Command::new("cmd").args(["/c", "ping", "-n", "30", "127.0.0.1"]).current_dir(d.path()).stdout(std::process::Stdio::null()).no_window().spawn().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(600));
    let want = normalize_cwd(&d.path().to_string_lossy()).to_lowercase();
    let child_cwd = winapi::cwd_of(child.id());
    let _ = child.kill();
    let _ = child.wait();
    assert_eq!(child_cwd.map(|c| c.to_lowercase()), Some(want), "子程序的工作資料夾");
    assert_eq!(winapi::cwd_of(child.id()), None, "程序結束後讀不到");
    assert_eq!(winapi::cwd_of(0), None);
}

/// 守門（#2479）：切換／關閉找「這個程序在哪個窗格」，`RealOs` 照程序認，不讀視窗叫什麼
#[test]
fn 守門_mux_session_of_照程序認窗格() {
    let sw = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/launch/switch.rs")).unwrap().replace("\r\n", "\n");
    let at = sw.find("fn mux_session_of(&self, pid: u32) -> Option<String> {\n        // 照程序認").expect("RealOs::mux_session_of");
    let body = &sw[at..sw[at..].find("\n    }\n").map(|i| at + i).unwrap()];
    assert!(body.contains("mux_row_of_process(self, pid)") && !body.contains("read_sessions("), "RealOs::mux_session_of 要照程序認窗格：{body}");
}
