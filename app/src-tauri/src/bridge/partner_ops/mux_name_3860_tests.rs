use super::in_mux_server;
use crate::launch::switch::{Proc, MUX_SERVER, MUX_SERVER_COMM};

fn p(pid: u32, ppid: u32, exe: &str) -> Proc {
    Proc { pid, ppid, name: exe.into() }
}

#[test]
fn _3860_夥伴詳情_linux截短的終端服務程序名也認得在終端服務底下() {
    for mux in [MUX_SERVER, "wezterm-mux-server", MUX_SERVER_COMM] {
        let table = vec![p(500, 1, mux), p(501, 500, "bash"), p(502, 501, "claude")];
        assert!(in_mux_server(&table, 502), "{mux}");
    }
    let other = vec![p(500, 1, "wezterm"), p(502, 500, "claude")];
    assert!(!in_mux_server(&other, 502), "不是終端服務就不認");
}
