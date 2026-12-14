use super::tests::{os, p, src};
use super::*;

const NOW: u64 = 1_800_000_000_000;

fn linux_mux_table() -> Vec<Proc> {
    vec![p(50, 1, switch::MUX_SERVER_COMM), p(51, 50, "bash"), p(52, 51, "claude")]
}

#[test]
fn _3860_工作管理員_linux截短名_終端種類認得是終端服務() {
    let mut o = os(linux_mux_table(), &[], &[]);
    o.mux_known = vec![52];
    assert_eq!(term_of(&o, &linux_mux_table(), 52), TERM_MUX);
    let o = os(linux_mux_table(), &[], &[]);
    assert_eq!(term_of(&o, &linux_mux_table(), 52), TERM_UNKNOWN, "對照表對不上仍是不明，不能算原生");
}

#[test]
fn _3860_工作管理員_linux截短名_終端服務列與底下視窗數都認得() {
    let mut o = os(linux_mux_table(), &[], &[]);
    o.mux_known = vec![52];
    let snap = build(&o, &src(vec![Window::claude("小乙", Some("idle".into()), "G:/work", 52, NOW, Some("sess-52".into()))]));
    let mux = snap.rows.iter().find(|r| r.kind == "mux").expect("Linux 截短名也要列出終端服務那一列");
    assert_eq!(mux.pid, 50);
    assert_eq!(mux.inside, Some(1));
    let row = snap.rows.iter().find(|r| r.pid == 52).expect("夥伴視窗要列出來");
    assert_eq!(row.mux_pid, Some(50));
    assert_eq!(row.term, TERM_MUX);
}
