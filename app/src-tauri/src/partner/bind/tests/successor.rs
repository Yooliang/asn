//! #2479 C1b：接替宣告。
use super::*;

#[test]
fn _2479_c1_接替登記過期世代回false() {
    let dir = Dir::new();
    let old = dir.gen;
    let now_gen = dir.d.claim_generation(&dir.token);
    let key = || SuccessorKey::Process(proc(1));
    assert!(!dir.d.expect_successor(&dir.token, old, key(), p(1), 999));
    assert!(dir.state().successors.is_empty());
    assert!(dir.d.expect_successor(&dir.token, now_gen, key(), p(1), 999));
    assert_eq!(dir.state().successors.len(), 1);
}

/// 一份目錄裡先有一位離線的舊夥伴（接替的目標）
fn with_target() -> (Dir, PartnerId) {
    let dir = Dir::new();
    let heir = dir.one(10, obs().with_session(S9).with_pid(9));
    dir.go(11, Vec::new());
    (dir, heir)
}

#[test]
fn _2479_c1_接替宣告一次性有期限_目標在線不採用() {
    let newcomer = || obs().with_session(S1).with_pid(2).with_term("t1");
    // 期限：到期那一刻就不算
    for (now, taken_over) in [(99, true), (100, false)] {
        let (dir, heir) = with_target();
        assert!(dir.expect(SuccessorKey::Terminal(TermId("t1".into())), &heir, 100));
        assert_eq!(dir.one(now, newcomer()) == heir, taken_over, "now={now}");
        assert!(dir.state().successors.is_empty(), "用掉或過期都清掉");
    }
    // 目標還認得出來：不採用，留到過期
    let (dir, heir) = with_target();
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &heir, 999));
    let got = dir.go(20, vec![obs().with_session(S9).with_pid(9), newcomer()]);
    assert_eq!(got[0], heir);
    assert_ne!(got[1], heir);
    assert_eq!(dir.state().successors.len(), 1);
    assert_eq!(dir.one(30, newcomer()), heir, "目標不在了才接");
    // 同一個鍵再宣告：以後面的為準
    let (dir, heir) = with_target();
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &heir, 999));
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &p(5), 999));
    assert_eq!(dir.state().successors.len(), 1);
    assert_eq!(dir.one(20, newcomer()), p(5));
}

#[test]
fn _2479_c1_接替只改綁_兩位不合併() {
    let dir = Dir::new();
    let window = |s: &str| obs().with_session(s).with_pid(2).with_worker("w");
    let former = dir.one(10, window(S1));
    assert_ne!(former, p(1), "前提：這個視窗原本是另一位");
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &p(1), 999));
    assert_eq!(dir.one(20, window(S2)), p(1), "目標原本沒有列也建得出來");
    let old = dir.row(&former);
    assert_eq!((old.presence, old.process), (Presence::Offline { last_seen: 20 }, None));
    assert_eq!(dir.worker("claude", "w"), Some(p(1)));
    assert_eq!(dir.owner(S2), Some(p(1)));
    assert_eq!(dir.owner(S1), Some(former), "舊對話仍指原位");
}
