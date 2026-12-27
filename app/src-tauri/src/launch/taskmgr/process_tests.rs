use super::tests::{os, p, src};
use super::*;

#[test]
fn 程序列照同一個判法分asn開的與自己開的() {
    let table = vec![p(700, 1, switch::MUX_SERVER), p(701, 700, "cmd.exe"), p(702, 701, "node.exe"), p(800, 1, "explorer.exe"), p(801, 800, "node.exe")];
    let mut o = os(table, &[], &[]);
    o.mux_known = vec![702];
    let mut s = src(vec![]);
    s.procs = [702, 801].map(|pid| ProcAgent { pid, engine: "codex".into(), model: None, label: None, background: false, hidden: None, detail: None, place_unknown: false, partner_id: None, context: None }).to_vec();
    let snap = build(&o, &s);
    let of = |pid: u32| snap.rows.iter().find(|r| r.kind == "process" && r.pid == pid).map(|r| (r.by_asn, r.term)).unwrap();
    assert_eq!(of(702), (Some(true), TERM_MUX), "共用終端服務裡的 Codex 是 ASN 開的");
    assert_eq!(of(801).0, Some(false));
}
