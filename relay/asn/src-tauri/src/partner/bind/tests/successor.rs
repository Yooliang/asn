//! #2479 C1b：接替宣告，與「發代號當下就確定是新的」。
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
    let target = dir.one(10, obs().with_session(S9).with_pid(9));
    dir.go(11, Vec::new());
    (dir, target)
}

#[test]
fn _2479_c1_接替宣告一次性有期限_目標在線不採用() {
    let newcomer = || obs().with_session(S1).with_pid(2).with_term("t1");
    // 期限：到期那一刻就不算
    for (now, taken_over) in [(99, true), (100, false)] {
        let (dir, target) = with_target();
        assert!(dir.expect(SuccessorKey::Terminal(TermId("t1".into())), &target, 100));
        assert_eq!(dir.one(now, newcomer()) == target, taken_over, "now={now}");
        assert!(dir.state().successors.is_empty(), "用掉或過期都清掉");
    }
    // 一次性：用過之後後台說是誰就是誰
    let (dir, target) = with_target();
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &target, 999));
    assert_eq!(dir.one(20, newcomer()), target);
    dir.backend(S2, &p(9));
    assert_eq!(dir.one(30, obs().with_session(S2).with_pid(2)), p(9));
    // 目標還認得出來：不採用，留到過期
    let (dir, target) = with_target();
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &target, 999));
    let got = dir.go(20, vec![obs().with_session(S9).with_pid(9), newcomer()]);
    assert_eq!(got[0], target);
    assert_ne!(got[1], target);
    assert_eq!(dir.state().successors.len(), 1);
    assert_eq!(dir.one(30, newcomer()), target, "目標不在了才接");
    // 同一個鍵再宣告：以後面的為準
    let (dir, target) = with_target();
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &target, 999));
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &p(5), 999));
    assert_eq!(dir.state().successors.len(), 1);
    assert_eq!(dir.one(20, newcomer()), p(5));
}

#[test]
fn _2479_c1_接替_t記別名_p只改綁() {
    // 原本是暫時代號：整位併到目標（目標原本沒有列也建得出來）
    let dir = Dir::new();
    let temp = dir.one(10, obs().with_session(S1).with_pid(2));
    assert!(temp.to_string().starts_with("t_") && dir.d.get(&p(1)).is_none(), "前提");
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &p(1), 999));
    assert_eq!(dir.one(20, obs().with_session(S1).with_pid(2)), p(1));
    assert_eq!(dir.d.canon(&temp), p(1));
    assert_eq!(dir.owner(S1), Some(p(1)));
    assert_eq!(dir.row(&p(1)).process, Some(proc(2)));
    // 原本是後台給的代號：只改綁這個視窗的鍵
    let dir = Dir::new();
    dir.backend(S1, &p(7));
    let window = |s: &str| obs().with_session(s).with_pid(2).with_worker("w");
    assert_eq!(dir.one(10, window(S1)), p(7), "前提");
    dir.notes();
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &p(1), 999));
    assert_eq!(dir.one(20, window(S2)), p(1));
    assert_eq!(dir.d.canon(&p(7)), p(7));
    assert!(!dir.notes().iter().any(|n| matches!(n, DirectoryNote::Aliased { .. })));
    let former = dir.row(&p(7));
    assert_eq!((former.presence, former.process), (Presence::Offline { last_seen: 20 }, None));
    assert_eq!(dir.worker("claude", "w"), Some(p(1)));
    assert_eq!(dir.owner(S2), Some(p(1)));
    assert_eq!(dir.owner(S1), Some(p(7)), "舊對話仍指原位");
    // 照對話找到的暫時代號還有別的視窗認著：那是別人的，不併
    let dir = Dir::new();
    let temp = dir.one(10, obs().with_session(S1).with_pid(1));
    assert!(dir.expect(SuccessorKey::Process(proc(3)), &p(1), 999));
    let got = dir.go(20, vec![obs().with_session(S1).with_pid(1), obs().with_session(S1).with_pid(3)]);
    assert_eq!(got, [temp.clone(), p(1)]);
    assert_eq!(dir.d.canon(&temp), temp);
}

#[test]
fn _2479_c1_發t時判定new_任一條件不成立不記() {
    let marked = |(complete, directory_file_missing): (bool, bool), synced: bool, o: Observation| {
        let dir = Dir::new();
        {
            let mut st = dir.state();
            st.loaded = LoadState { complete, directory_file_missing };
            if synced {
                st.store.mark_synced();
            }
        }
        let id = dir.one(10, o);
        let found = dir.state().confirmed_new.contains(&id);
        found
    };
    let keyed = || obs().with_pid(1);
    assert!(marked((true, false), false, keyed()), "對照：條件都成立");
    assert!(!marked((false, false), true, keyed()), "存檔不完整");
    assert!(!marked((true, false), false, obs()), "一把鍵都沒有");
    assert!(!marked((true, true), false, keyed()), "第一次跑、還沒同步成功過");
    assert!(marked((true, true), true, keyed()), "第一次跑但同步成功過");
    // 有接替宣告在等這個視窗
    let (dir, target) = with_target();
    dir.state().loaded = LoadState { complete: true, directory_file_missing: false };
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &target, 999));
    let got = dir.go(20, vec![obs().with_session(S9).with_pid(9), obs().with_pid(2)]);
    assert!(got[0] == target && got[1] != target, "前提：宣告還在等");
    assert!(!dir.state().confirmed_new.contains(&got[1]));
    // 只在發代號當下判定
    let dir = Dir::new();
    let id = dir.one(10, keyed());
    dir.state().loaded = LoadState { complete: true, directory_file_missing: false };
    assert_eq!(dir.one(20, keyed()), id, "前提：同一位");
    assert!(!dir.state().confirmed_new.contains(&id));
}
