use super::console_resolve::{ConsoleOs, ConsoleWin, WEZ_NOT_OURS_REASON, WEZ_SHARED_REASON};
use super::switch::{ancestors, Os, Proc};

pub(crate) const WEZ_GUI: &str = "wezterm-gui.exe";

const WEZ_PANE_HOSTS: &[&str] = &["openconsole.exe", "conhost.exe"];

pub(crate) fn is_wez_gui(exe: &str) -> bool {
    exe == WEZ_GUI
}

fn gui_above(table: &[Proc], pid: u32) -> Option<u32> {
    ancestors(table, pid).into_iter().take(8).find(|a| table.iter().any(|p| p.pid == *a && is_wez_gui(&p.name)))
}

pub(crate) fn asn_wez_of(os: &dyn Os, table: &[Proc], pid: u32) -> Option<u32> {
    let gui = gui_above(table, pid)?;
    let (_, was) = os.own_wez().into_iter().find(|(g, _)| *g == gui)?;
    (os.started_ms(gui) == Some(was)).then_some(gui)
}

pub(crate) fn wez_has_others(os: &dyn Os, gui: u32, ended: &[u32]) -> bool {
    let table = os.processes();
    let mut order = vec![gui];
    let mut idx = 0;
    while idx < order.len() {
        let cur = order[idx];
        for c in table.iter().filter(|p| p.ppid == cur && p.pid != cur) {
            if !order.contains(&c.pid) {
                order.push(c.pid);
            }
        }
        idx += 1;
    }
    table.iter().filter(|p| order[1..].contains(&p.pid)).any(|p| !ended.contains(&p.pid) && !WEZ_PANE_HOSTS.contains(&p.name.as_str()) && os.alive(p.pid))
}

pub(crate) fn close_gui(os: &dyn Os, gui: u32, ended: &[u32]) {
    if wez_has_others(os, gui, ended) {
        elog!("關夥伴視窗：程式已結束；自帶終端的視窗（{gui}）裡還有別的程序，不收");
    } else if let Err(e) = os.stop_wez(gui) {
        elog!("關夥伴視窗：程式已結束，但收不掉自帶終端的視窗（{gui}）：{e}");
    }
}

pub(crate) fn switch_window(os: &dyn ConsoleOs, table: &[Proc], pid: u32) -> Option<Result<(u32, ConsoleWin), String>> {
    let gui = gui_above(table, pid)?;
    if !os.own_wezterm().contains(&gui) {
        return Some(Err(WEZ_NOT_OURS_REASON.into()));
    }
    let wins = os.find_wez_windows(gui);
    Some(if wins.len() == 1 { Ok((gui, wins[0])) } else { Err(WEZ_SHARED_REASON.into()) })
}
