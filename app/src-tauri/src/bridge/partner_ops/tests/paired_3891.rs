use super::*;
use crate::partner::record::{Observation, Presence};

const SID: &str = "6f1f6f4e-3891-4a38-9c01-0000000a3891";
const OTHER: &str = "6f1f6f4e-3891-4a38-9c01-0000000b3891";

fn seen_with(r: &Rig, presence: Presence, session: &str, pid: u32) -> Observation {
    Observation { presence, ..rig_seen(r, "claude", "小乙", Some(session), Some(pid)) }
}

#[test]
fn _3891_目錄沒接上_無從確認就當作對上了() {
    let r = rig(Opt::default());
    assert!(r.ops.session_paired(SID));
}

#[test]
fn _3891_在線的夥伴記著這段對話_算對上號() {
    let r = rig(Opt::default());
    rig_directory(&r, vec![seen_with(&r, Presence::Online, SID, 220)]);
    assert!(r.ops.session_paired(SID));
    assert!(!r.ops.session_paired(OTHER), "別段對話不受影響");
}

#[test]
fn _3891_離線但記著這段對話的夥伴_也算對上號() {
    let r = rig(Opt::default());
    rig_directory(&r, vec![seen_with(&r, Presence::Offline { last_seen: 10 }, SID, 220)]);
    assert!(r.ops.session_paired(SID));
}

#[test]
fn _3891_等本人按確認的夥伴_不算對上號() {
    let r = rig(Opt::default());
    rig_directory(&r, vec![seen_with(&r, Presence::AwaitingConfirm, SID, 220)]);
    assert!(!r.ops.session_paired(SID));
}

#[test]
fn _3891_目錄接上了但沒有這段對話的夥伴_不算對上號() {
    let r = rig(Opt::default());
    rig_directory(&r, vec![]);
    assert!(!r.ops.session_paired(SID));
}
