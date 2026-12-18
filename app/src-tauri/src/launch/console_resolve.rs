use super::switch::Proc;
use serde_json::Value;

pub(crate) const NOT_FOUND: &str = "找不到這個夥伴的主控台視窗";

#[derive(Default)]
pub(crate) struct Sources {
    pub sessions: Vec<Value>,
    pub pi_windows: Vec<(String, u32)>,
    pub workers: Vec<String>,
}

/// 一個名單條目的查詢請求
pub(crate) struct Ask<'a> {
    pub engine: &'a str,
    pub name: &'a str,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct ConsoleWin {
    pub hwnd: i64,
    pub visible: bool,
}

pub(crate) trait ConsoleOs {
    fn find_console(&self, pid: u32) -> Option<ConsoleWin>;
    /// 這個程序擁有的 Windows Terminal 頂層視窗（CASCADIA_HOSTING_WINDOW_CLASS）
    fn find_wt_windows(&self, wt_pid: u32) -> Vec<ConsoleWin>;
    /// ASN 自己開的 WezTerm（自帶終端，#475）的 GUI 程序編號；接手的窗格、使用者自己開的都不在裡面。預設沒有
    fn own_wezterm(&self) -> Vec<u32> {
        vec![]
    }
    /// 這個 WezTerm GUI 程序擁有的頂層視窗（org.wezfurlong.wezterm）。預設沒有
    fn find_wez_windows(&self, _gui_pid: u32) -> Vec<ConsoleWin> {
        vec![]
    }
    /// 開在共用終端服務（mux）裡、名字是 `name` 的夥伴現在有沒有看畫面的視窗（#2307）：mux 裡的程式沒有自己的主控台視窗，
    /// 「前台／背景」＝看畫面的 GUI 開著沒有。不在 mux 裡（或不知道）＝None，由呼叫端改用主控台視窗判斷。預設沒有
    fn mux_visible(&self, _name: &str) -> Option<bool> {
        None
    }
    fn table(&self) -> Vec<Proc>;
    fn own_pid(&self) -> u32;
}

pub(crate) const WORKER_REASON: &str = "這是 ASN 內建通道的工作者，沒有終端機視窗";
pub(crate) const WEZ_NOT_OURS_REASON: &str = "這個夥伴開在不是 ASN 開的 WezTerm 裡，不能單獨切換";
pub(crate) const WEZ_SHARED_REASON: &str = "這個 WezTerm 有不只一扇視窗，不能單獨切換";
pub(crate) const WT_SHARED_REASON: &str = "這個夥伴開在 Windows Terminal 裡，跟別的分頁共用同一個視窗，不能單獨切換";

/// 名單條目 → 要查視窗的 pid；不行就回原因。
/// 安全：任何 pid（包括請求明確帶的）都必須在本機掃描／登記的結果裡、引擎對得上、程序還活著才採用，
/// 所以這個介面不能被拿來顯示或隱藏任意程式的視窗。
pub(crate) fn resolve_pid(ask: &Ask, src: &Sources, alive: &dyn Fn(u32) -> bool) -> Result<u32, String> {
    let engine = ask.engine.trim().to_lowercase();
    let engine = if engine.is_empty() { "claude" } else { engine.as_str() };
    if engine == "acp" {
        return Err(WORKER_REASON.into());
    }
    if engine != "claude" && engine != "pi" && src.workers.iter().any(|w| w == ask.name) {
        return Err(WORKER_REASON.into());
    }
    let found = match engine {
        "claude" => super::console::pick_session_pid(&src.sessions, ask.name, alive),
        "pi" => src.pi_windows.iter().filter(|(n, _)| n == ask.name).map(|(_, p)| *p).find(|p| alive(*p)),
        _ => None,
    };
    found.ok_or_else(|| NOT_FOUND.to_string())
}

const WRAPPERS: &[&str] = &["cmd.exe", "powershell.exe", "pwsh.exe", "node.exe", "bun.exe", "python.exe", "pythonw.exe", "py.exe", "npm.exe", "npx.exe"];
const MAX_WRAP_LEVELS: usize = 4;
const WT_NAME: &str = "windowsterminal.exe";
const TAB_HOSTS: &[&str] = &["openconsole.exe", "conhost.exe"];

pub(crate) fn find_for(pid: u32, os: &dyn ConsoleOs) -> Result<(u32, ConsoleWin), String> {
    let table = os.table();
    let own = os.own_pid();
    let mut forbidden = super::switch::ancestors(&table, own);
    forbidden.push(own);
    if forbidden.contains(&pid) {
        return Err(NOT_FOUND.into());
    }
    if let Some(found) = super::old_window::switch_window(os, &table, pid) {
        return found;
    }
    let mut cands = vec![pid];
    let mut cur = pid;
    for _ in 0..MAX_WRAP_LEVELS {
        let Some(par) = super::switch::parent_of(&table, cur) else { break };
        if forbidden.contains(&par.pid) || cands.contains(&par.pid) || !WRAPPERS.contains(&par.name.as_str()) {
            break;
        }
        cands.push(par.pid);
        cur = par.pid;
    }
    for c in &cands {
        if let Some(w) = os.find_console(*c) {
            return Ok((*c, w));
        }
    }
    let wt = super::switch::ancestors(&table, pid).into_iter().take(8).find(|a| table.iter().any(|p| p.pid == *a && p.name == WT_NAME));
    let Some(wt) = wt else { return Err(super::console::no_window_reason(false).into()) };
    let tabs = table.iter().filter(|p| p.ppid == wt && TAB_HOSTS.contains(&p.name.as_str())).count();
    if tabs != 1 {
        return Err(WT_SHARED_REASON.into());
    }
    let wins = os.find_wt_windows(wt);
    if wins.len() != 1 {
        return Err(WT_SHARED_REASON.into());
    }
    Ok((wt, wins[0]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::RefCell;

    fn ask<'a>(engine: &'a str, name: &'a str) -> Ask<'a> {
        Ask { engine, name }
    }
    fn all_alive(_: u32) -> bool {
        true
    }

    #[test]
    fn claude_照舊依名字找工作階段() {
        let src = Sources { sessions: vec![json!({ "pid": 10, "name": "甲", "startedAt": 1, "kind": "interactive" })], ..Default::default() };
        assert_eq!(resolve_pid(&ask("claude", "甲"), &src, &all_alive), Ok(10));
        assert_eq!(resolve_pid(&ask("", "甲"), &src, &all_alive), Ok(10), "引擎沒寫當 Claude");
        assert_eq!(resolve_pid(&ask("claude", "乙"), &src, &all_alive), Err(NOT_FOUND.into()));
        assert_eq!(resolve_pid(&ask("claude", "甲"), &src, &|_| false), Err(NOT_FOUND.into()), "程序已不在");
    }

    #[test]
    fn pi_用登記檔的pid() {
        let src = Sources { pi_windows: vec![("小派".into(), 20), ("小派-21".into(), 21)], ..Default::default() };
        assert_eq!(resolve_pid(&ask("pi", "小派"), &src, &all_alive), Ok(20));
        assert_eq!(resolve_pid(&ask("pi", "小派-21"), &src, &all_alive), Ok(21), "重名改成 名字-pid 的也對得上");
        assert!(resolve_pid(&ask("pi", "小派"), &src, &|p| p != 20).is_err(), "登記的程序死了");
        assert_eq!(resolve_pid(&ask("pi", "不存在"), &src, &all_alive), Err(NOT_FOUND.into()));
    }

    #[test]
    fn asn自己的背景工作者_反灰並寫明原因() {
        let src = Sources { workers: vec!["Grok工作者".into(), "Gemini".into()], ..Default::default() };
        for (eng, name) in [("grok", "Grok工作者"), ("gemini", "Gemini"), ("acp", "Gemini")] {
            let e = resolve_pid(&ask(eng, name), &src, &all_alive).unwrap_err();
            assert_eq!(e, "這是 ASN 內建通道的工作者，沒有終端機視窗", "{eng}/{name}");
        }
        let e = resolve_pid(&ask("acp", "不在設定裡"), &src, &all_alive).unwrap_err();
        assert!(e.contains("工作者"), "引擎是 acp 本身就足以判定：{e}");
    }

    #[test]
    fn 非掃描非登記的其他引擎_回找不到() {
        let src = Sources::default();
        assert_eq!(resolve_pid(&ask("grok", "某人"), &src, &all_alive), Err(NOT_FOUND.into()));
        assert_eq!(resolve_pid(&ask("codex", "某人"), &src, &all_alive), Err(NOT_FOUND.into()));
    }

    struct FakeOs {
        table: Vec<Proc>,
        consoles: Vec<(u32, ConsoleWin)>,
        wt: Vec<(u32, ConsoleWin)>,
        asked: RefCell<Vec<u32>>,
        asked_wt: RefCell<Vec<u32>>,
        /// ASN 自己開的 WezTerm GUI（對照表裡的）
        own_wez: Vec<u32>,
        /// (WezTerm GUI 程序, 它的視窗)
        wez: Vec<(u32, ConsoleWin)>,
    }
    impl ConsoleOs for FakeOs {
        fn own_wezterm(&self) -> Vec<u32> {
            self.own_wez.clone()
        }
        fn find_wez_windows(&self, gui: u32) -> Vec<ConsoleWin> {
            self.wez.iter().filter(|(p, _)| *p == gui).map(|(_, w)| *w).collect()
        }
        fn find_console(&self, pid: u32) -> Option<ConsoleWin> {
            self.asked.borrow_mut().push(pid);
            self.consoles.iter().find(|(p, _)| *p == pid).map(|(_, w)| *w)
        }
        fn find_wt_windows(&self, wt_pid: u32) -> Vec<ConsoleWin> {
            self.asked_wt.borrow_mut().push(wt_pid);
            self.wt.iter().filter(|(p, _)| *p == wt_pid).map(|(_, w)| *w).collect()
        }
        fn table(&self) -> Vec<Proc> {
            self.table.clone()
        }
        fn own_pid(&self) -> u32 {
            1
        }
    }
    fn p(pid: u32, ppid: u32, exe: &str) -> Proc {
        Proc { pid, ppid, name: exe.into() }
    }
    fn os(table: Vec<Proc>, consoles: Vec<(u32, ConsoleWin)>) -> FakeOs {
        FakeOs { table, consoles, wt: vec![], asked: RefCell::new(vec![]), asked_wt: RefCell::new(vec![]), own_wez: vec![], wez: vec![] }
    }
    fn os_wt(table: Vec<Proc>, wt: Vec<(u32, ConsoleWin)>) -> FakeOs {
        FakeOs { wt, ..os(table, vec![]) }
    }
    const W: ConsoleWin = ConsoleWin { hwnd: 777, visible: true };

    #[test]
    fn 自己有主控台視窗_直接用() {
        let o = os(vec![p(1, 0, "asn.exe"), p(50, 9, "node.exe")], vec![(50, W)]);
        assert_eq!(find_for(50, &o), Ok((50, W)));
        assert_eq!(*o.asked.borrow(), vec![50], "找到就不再往上問");
    }

    #[test]
    fn 自己沒有_往上找殼_node_cmd_都行() {
        let o = os(vec![p(1, 0, "asn.exe"), p(60, 59, "node.exe"), p(59, 58, "cmd.exe"), p(58, 8, "powershell.exe")], vec![(59, W)]);
        assert_eq!(find_for(60, &o), Ok((59, W)));
    }

    #[test]
    fn 往上找遇到不是殼的程序就停_不會抓到別人的視窗() {
        let o = os(vec![p(1, 0, "asn.exe"), p(60, 59, "node.exe"), p(59, 8, "explorer.exe"), p(8, 0, "x.exe")], vec![(59, W), (8, W)]);
        let e = find_for(60, &o).unwrap_err();
        assert_eq!(e, super::super::console::no_window_reason(false));
        assert_eq!(*o.asked.borrow(), vec![60], "explorer 不是殼，不往上問");
    }

    #[test]
    fn 不會往上抓到ASN自己或ASN的祖先() {
        let o = os(vec![p(100, 0, "devshell.exe"), p(1, 100, "asn.exe"), p(60, 1, "node.exe")], vec![(1, W), (100, W)]);
        assert!(find_for(60, &o).is_err());
        assert_eq!(*o.asked.borrow(), vec![60]);
    }

    const WT_SHARED: &str = "這個夥伴開在 Windows Terminal 裡，跟別的分頁共用同一個視窗，不能單獨切換";

    #[test]
    fn windows_terminal_獨佔一個視窗_只動那一個視窗() {
        // WT 本體 5 底下只有一個分頁（一個 openconsole），而且只擁有一扇頂層視窗
        let o = os_wt(vec![p(1, 0, "asn.exe"), p(70, 69, "node.exe"), p(69, 68, "pwsh.exe"), p(68, 5, "openconsole.exe"), p(5, 4, "windowsterminal.exe")], vec![(5, W)]);
        assert_eq!(find_for(70, &o), Ok((5, W)));
        assert_eq!(*o.asked_wt.borrow(), vec![5]);
    }

    #[test]
    fn windows_terminal_同視窗多個分頁_反灰_不隱藏連累別人() {
        let o = os_wt(
            vec![p(1, 0, "asn.exe"), p(70, 69, "node.exe"), p(69, 68, "pwsh.exe"), p(68, 5, "openconsole.exe"), p(80, 79, "pwsh.exe"), p(79, 5, "openconsole.exe"), p(5, 4, "windowsterminal.exe")],
            vec![(5, W)],
        );
        assert_eq!(find_for(70, &o), Err(WT_SHARED.into()));
        assert!(o.asked_wt.borrow().is_empty(), "多分頁連視窗都不去查，更不會有人拿它去隱藏");
    }

    #[test]
    fn windows_terminal_一個程序擁有多扇視窗或找不到視窗_反灰() {
        let two = os_wt(vec![p(1, 0, "asn.exe"), p(70, 68, "node.exe"), p(68, 5, "openconsole.exe"), p(5, 4, "windowsterminal.exe")], vec![(5, W), (5, ConsoleWin { hwnd: 888, visible: true })]);
        assert_eq!(find_for(70, &two), Err(WT_SHARED.into()), "分不出是哪一扇，不動");
        let none = os_wt(vec![p(1, 0, "asn.exe"), p(70, 68, "node.exe"), p(68, 5, "openconsole.exe"), p(5, 4, "windowsterminal.exe")], vec![]);
        assert!(find_for(70, &none).is_err());
    }

    #[test]
    fn 共用視窗的說明照實說_不再承諾之後會各自一個視窗() {
        assert!(!WT_SHARED_REASON.contains("之後"), "ASN 開的夥伴改用原生主控台後，WT 裡的只剩舊夥伴與使用者自己開的（#476）");
        assert!(WT_SHARED_REASON.contains("不能單獨切換"));
    }

    /// ASN 自帶的終端（#475）：pi（node 4100）的父程序直接是 wezterm-gui（4000）；虛擬主控台也查得到一扇看不見的視窗（不能碰它）
    fn wez_os(own: Vec<u32>, wins: Vec<(u32, ConsoleWin)>) -> FakeOs {
        let t = vec![p(1, 0, "asn.exe"), p(4000, 1, "wezterm-gui.exe"), p(4100, 4000, "node.exe"), p(4200, 4100, "rg.exe")];
        FakeOs { own_wez: own, wez: wins, ..os(t, vec![(4100, ConsoleWin { hwnd: 999, visible: false })]) }
    }
    const WEZ_W: ConsoleWin = ConsoleWin { hwnd: 4444, visible: true };

    #[test]
    fn asn_自帶終端裡的_pi_切那扇_wezterm_視窗_不碰虛擬主控台() {
        let o = wez_os(vec![4000], vec![(4000, WEZ_W)]);
        assert_eq!(find_for(4100, &o), Ok((4000, WEZ_W)));
        assert_eq!(find_for(4200, &o), Ok((4000, WEZ_W)), "pi 底下的子程序也是同一扇");
        assert!(o.asked.borrow().is_empty(), "不去查主控台：裡面的虛擬主控台視窗看不見，碰了也沒用");
    }

    #[test]
    fn 不是_asn_開的_wezterm_一律不切_包含_asn_重開後認不回來的() {
        // 使用者自己開的 WezTerm，或 ASN 重開後對照表沒認回來：對照表裡沒有這個 GUI
        let o = wez_os(vec![], vec![(4000, WEZ_W)]);
        assert_eq!(find_for(4100, &o), Err(WEZ_NOT_OURS_REASON.into()));
        let other = wez_os(vec![5000], vec![(4000, WEZ_W)]);
        assert_eq!(find_for(4100, &other), Err(WEZ_NOT_OURS_REASON.into()), "ASN 開的是別的 GUI");
        assert!(o.asked.borrow().is_empty() && other.asked.borrow().is_empty(), "也不退回去找虛擬主控台");
    }

    #[test]
    fn _4085_舊視窗與服務裡的夥伴同時在_只有舊視窗那個切自帶終端() {
        let t = vec![p(1, 0, "asn.exe"), p(4000, 1, "wezterm-gui.exe"), p(4100, 4000, "node.exe"), p(7000, 1, "wezterm-mux-server.exe"), p(7100, 7000, "node.exe")];
        let o = FakeOs { own_wez: vec![4000], wez: vec![(4000, WEZ_W)], ..os(t, vec![]) };
        assert_eq!(find_for(4100, &o), Ok((4000, WEZ_W)), "舊視窗夥伴：切 ASN 開的那扇");
        assert_eq!(find_for(7100, &o), Err(super::super::console::no_window_reason(false).into()), "服務裡的夥伴沒有自己的主控台視窗，不能切到舊視窗那扇");
    }

    #[test]
    fn asn_開的_wezterm_有不只一扇或找不到視窗_不猜() {
        let two = wez_os(vec![4000], vec![(4000, WEZ_W), (4000, ConsoleWin { hwnd: 4445, visible: true })]);
        assert_eq!(find_for(4100, &two), Err(WEZ_SHARED_REASON.into()));
        let none = wez_os(vec![4000], vec![]);
        assert_eq!(find_for(4100, &none), Err(WEZ_SHARED_REASON.into()));
    }

    #[test]
    fn windows_terminal_沒有任何分頁資訊_不猜() {
        // 一個 openconsole 都數不到＝不確定結構，寧可反灰
        let o = os_wt(vec![p(1, 0, "asn.exe"), p(70, 5, "node.exe"), p(5, 4, "windowsterminal.exe")], vec![(5, W)]);
        assert_eq!(find_for(70, &o), Err(WT_SHARED.into()));
    }

    #[test]
    fn 拿自己asn的pid來查_一律拒絕() {
        let o = os(vec![p(1, 0, "asn.exe")], vec![(1, W)]);
        assert!(find_for(1, &o).is_err());
        assert!(o.asked.borrow().is_empty());
    }
}
