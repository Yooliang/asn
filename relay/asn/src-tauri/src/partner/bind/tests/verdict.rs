//! #2479 C1c：後台判定、別名，與送同步前的兩個查詢。
use super::*;
use crate::partner::sessions::PartnerStore;

fn apply(dir: &Dir, now: u64, verdicts: &[(PartnerId, PartnerId)]) -> Vec<PartnerId> {
    dir.d.apply_backend(&dir.token, dir.gen, verdicts, now).expect("目前世代寫得進來")
}

/// 後台記的那一份：這段對話是誰的
fn stored(dir: &Dir, session: &str) -> Option<String> {
    let found = dir.state().store.get(session).map(String::from);
    found
}

fn on(id: &PartnerId) -> Option<String> {
    Some(id.to_string())
}

fn known_session(n: u32) -> String {
    format!("sess-k-{n:04}")
}

/// 第 n 個視窗
fn window(n: u32) -> Observation {
    obs().with_session(&known_session(n)).with_pid(n)
}

/// `count` 個後台已經認得的在線視窗，第 n 個是 p(n)
fn online(count: u32) -> Dir {
    let dir = Dir::new();
    for n in 1..=count {
        dir.backend(&known_session(n), &p(u64::from(n)));
    }
    let ids = dir.go(10, (1..=count).map(window).collect());
    assert_eq!(ids, (1..=u64::from(count)).map(p).collect::<Vec<_>>(), "前提");
    dir.notes();
    dir
}

#[test]
fn _2479_c1_改判忽略會連鎖_三位鏈不掉列() {
    let dir = online(4);
    // 第四位在線、沒有判定：第三筆不成立，第二、第一筆跟著不成立
    let verdicts = [(p(1), p(2)), (p(2), p(3)), (p(3), p(4))];
    assert_eq!(apply(&dir, 20, &verdicts), [p(1), p(2), p(3)]);
    assert_eq!(dir.d.list().len(), 4);
    for n in 1..=4u32 {
        let id = p(u64::from(n));
        assert_eq!(dir.row(&id).process, Some(proc(n)));
        assert_eq!(dir.d.canon(&id), id);
        assert_eq!(stored(&dir, &known_session(n)), on(&id));
    }
    // 事件：每筆一個，還沒取走時同一筆不重複記
    apply(&dir, 30, &verdicts);
    assert_eq!(dir.notes(), verdicts.clone().map(|(a, b)| DirectoryNote::VerdictIgnored(a, b)));
    // 對照：鏈尾的目標離線，整串成立
    dir.go(40, (1..=3).map(window).collect());
    assert_eq!(apply(&dir, 50, &verdicts), [p(2), p(3), p(4)]);
    for n in 1..=3u32 {
        assert_eq!(dir.row(&p(u64::from(n) + 1)).process, Some(proc(n)));
    }
    assert_eq!(dir.d.list().len(), 3);
}

#[test]
fn _2479_c1_兩位互換與順序無關() {
    for flip in [false, true] {
        let dir = online(2);
        let full = |n: u32| window(n).with_worker(&format!("w{n}"));
        assert_eq!(dir.go(15, vec![full(1), full(2)]), [p(1), p(2)], "前提");
        let mut verdicts = vec![(p(1), p(2)), (p(2), p(1))];
        if flip {
            verdicts.reverse();
        }
        let want: Vec<PartnerId> = verdicts.iter().map(|v| v.1.clone()).collect();
        assert_eq!(apply(&dir, 20, &verdicts), want, "flip={flip}");
        assert_eq!((dir.row(&p(1)).process, dir.row(&p(2)).process), (Some(proc(2)), Some(proc(1))));
        assert_eq!((dir.worker("claude", "w1"), dir.worker("claude", "w2")), (Some(p(2)), Some(p(1))));
        assert_eq!((dir.owner(&known_session(1)), dir.owner(&known_session(2))), (Some(p(2)), Some(p(1))));
        assert_eq!((stored(&dir, &known_session(1)), stored(&dir, &known_session(2))), (on(&p(2)), on(&p(1))));
        assert!(dir.state().aliases().is_empty(), "兩位都還在線，不併");
        assert_eq!(dir.go(30, vec![full(1), full(2)]), [p(2), p(1)], "下一輪照改判後的認");
    }
}

#[test]
fn _2479_c1_舊代號還有別段對話只改綁_workers一起改() {
    // 視窗現在是 p1、對話 S2、有穩定鍵；`extra` 決定 p1 另外還記著哪一段
    let run = |extra: fn(&Dir)| {
        let dir = Dir::new();
        dir.backend(S2, &p(1));
        let me = || obs().with_session(S2).with_pid(1).with_worker("w");
        assert_eq!(dir.one(10, me()), p(1), "前提");
        extra(&dir);
        assert_eq!(apply(&dir, 20, &[(p(1), p(2))]), [p(2)]);
        assert_eq!(dir.row(&p(2)).process, Some(proc(1)));
        assert!(dir.d.list().iter().all(|x| x.id != p(1)), "列搬走了");
        assert_eq!(dir.worker("claude", "w"), Some(p(2)));
        assert_eq!(dir.owner(S2), Some(p(2)));
        assert_eq!(stored(&dir, S2), on(&p(2)));
        assert_eq!(dir.one(30, me()), p(2), "下一輪不綁回舊代號");
        dir
    };
    // 對照：沒有別段對話就整位併過去
    let nothing: fn(&Dir) = |_| {};
    assert_eq!(run(nothing).d.canon(&p(1)), p(2));
    let local: fn(&Dir) = |d| {
        d.state().sessions.insert(sid(S1), (p(1), 15));
    };
    let backend: fn(&Dir) = |d| d.backend(S1, &p(1));
    let old_code: fn(&Dir) = |d| {
        d.state().set_alias(&p(8), &p(1));
        d.backend(S1, &p(8));
    };
    for (what, extra) in [("只有本機記著", local), ("只有後台記著", backend), ("後台記在舊代號名下", old_code)] {
        let dir = run(extra);
        assert_eq!(dir.d.canon(&p(1)), p(1), "{what}");
    }
}

#[test]
fn _2479_c1_改回來拿掉出邊_兩位不併() {
    let dir = Dir::new();
    dir.backend(S2, &p(2));
    assert_eq!(dir.one(10, obs().with_session(S2).with_pid(2)), p(2));
    dir.backend(S1, &p(1));
    let me = || obs().with_session(S1).with_pid(1);
    assert_eq!(dir.one(20, me()), p(1), "前提：另一位離線");
    assert_eq!(apply(&dir, 30, &[(p(1), p(2))]), [p(2)]);
    assert_eq!(dir.d.canon(&p(1)), p(2), "前提：併過去了");
    // 後台改回來
    assert_eq!(dir.one(40, me()), p(2));
    assert_eq!(apply(&dir, 50, &[(p(2), p(1))]), [p(1)]);
    assert_eq!((dir.d.canon(&p(1)), dir.d.canon(&p(2))), (p(1), p(2)));
    assert_eq!(dir.row(&p(1)).process, Some(proc(1)));
    assert_eq!(dir.one(60, me()), p(1));
    assert_eq!(dir.one(70, obs().with_session(S2).with_pid(3)), p(2), "另一位的舊對話還是他的");
}

#[test]
fn _2479_c1_後台給的代號不先換正名_正名在線也照採用() {
    let dir = online(2);
    dir.state().set_alias(&p(9), &p(2));
    assert_eq!(apply(&dir, 20, &[(p(1), p(9))]), [p(9)]);
    assert_eq!(dir.d.canon(&p(9)), p(9));
    assert_eq!((dir.row(&p(9)).process, dir.row(&p(2)).process), (Some(proc(1)), Some(proc(2))));
}

#[test]
fn _2479_c1_目標的離線列被在線的蓋過_對話對應保留() {
    let dir = online(2);
    dir.go(20, vec![window(1)]);
    assert_eq!(dir.row(&p(2)).presence, Presence::Offline { last_seen: 20 }, "前提");
    assert_eq!(apply(&dir, 30, &[(p(1), p(2))]), [p(2)]);
    let row = dir.row(&p(2));
    assert_eq!((row.presence, row.process), (Presence::Online, Some(proc(1))));
    assert_eq!(dir.d.list().len(), 1);
    assert_eq!(dir.owner(&known_session(2)), Some(p(2)));
}

#[test]
fn _2479_c1_暫時代號升級記別名_無鍵列不記() {
    let dir = Dir::new();
    let ids = dir.go(10, vec![obs().with_session(S1).with_pid(1), obs().with_worker("w"), obs()]);
    assert!(ids.iter().all(|id| id.to_string().starts_with("t_")), "前提");
    let verdicts: Vec<(PartnerId, PartnerId)> = ids.iter().cloned().zip([p(1), p(2), p(3)]).collect();
    assert_eq!(apply(&dir, 20, &verdicts), [p(1), p(2), p(3)]);
    assert_eq!(dir.d.canon(&ids[0]), p(1));
    assert_eq!(dir.d.canon(&ids[1]), p(2), "只有穩定鍵也算有鍵");
    assert_eq!(dir.d.canon(&ids[2]), ids[2], "沒有鍵的列不記別名");
    assert_eq!(dir.state().aliases().len(), 2);
    for n in 1..=3 {
        assert_eq!(dir.row(&p(n)).presence, Presence::Online);
    }
    assert!(dir.d.get(&ids[2]).is_none(), "沒記別名的那一列也搬走了");
    assert_eq!(dir.worker("claude", "w"), Some(p(2)));
    assert_eq!(dir.owner(S1), Some(p(1)));
    assert_eq!(stored(&dir, S1), on(&p(1)));
}

#[test]
fn _2479_c1_別的視窗的判定不改對話歸屬() {
    let dir = Dir::new();
    let first = dir.one(10, obs().with_session(S1).with_pid(1));
    let second = dir.go(20, vec![obs().with_session(S1).with_pid(2), obs().with_session(S1).with_pid(1)]).remove(0);
    let got = dir.go(30, vec![obs().with_pid(1).with_session(S2), obs().with_pid(2).with_session(S1)]);
    assert_eq!(got, [first.clone(), second.clone()], "前提：兩位");
    assert_eq!(dir.row(&second).session, Some(sid(S1)), "前提：第二個視窗正掛著這段對話");
    assert_eq!(dir.owner(S1), Some(first.clone()), "前提：但記在第一位名下");
    assert_eq!(apply(&dir, 40, &[(second, p(5))]), [p(5)]);
    assert_eq!(dir.owner(S1), Some(first.clone()));
    assert_eq!(stored(&dir, S1), None);
    // 對照：記在自己名下的那一段照記
    apply(&dir, 50, &[(first, p(6))]);
    assert_eq!(dir.owner(S2), Some(p(6)));
    assert_eq!(stored(&dir, S2), on(&p(6)));
}

#[test]
fn _2479_c1_忽略的不記_暫時代號不進對話檔() {
    let dir = Dir::new();
    let gone = dir.one(5, obs().with_session(S9).with_pid(9));
    let session = |n: u32| format!("sess-i-{n:04}");
    let ids = dir.go(10, (1..=5).map(|n| obs().with_session(&session(n)).with_pid(n)).collect());
    dir.notes();
    let verdicts = [
        (ids[0].clone(), t(99)),   // 後台給暫時代號
        (gone.clone(), p(1)),      // 那一位不在線
        (t(98), p(2)),             // 目錄沒有這一位
        (ids[1].clone(), p(3)),    // 兩筆給同一個代號
        (ids[2].clone(), p(3)),
        (ids[3].clone(), p(4)),    // 同一位給了兩筆
        (ids[3].clone(), p(5)),
        (ids[4].clone(), p(6)),    // 對照：這一筆採用
    ];
    let got = apply(&dir, 20, &verdicts);
    assert_eq!(got[..7], [ids[0].clone(), gone.clone(), t(98), ids[1].clone(), ids[2].clone(), ids[3].clone(), ids[3].clone()]);
    assert_eq!(got[7], p(6));
    for id in ids[..4].iter().chain([&gone]) {
        assert_eq!(dir.d.canon(id), *id);
        assert!(dir.d.get(id).is_some());
    }
    for n in 1..=4 {
        assert_eq!(stored(&dir, &session(n)), None, "忽略的不記");
        assert_eq!(dir.owner(&session(n)), Some(ids[n as usize - 1].clone()));
    }
    assert_eq!(stored(&dir, S9), None);
    assert_eq!(stored(&dir, &session(5)), on(&p(6)));
    assert_eq!(dir.notes().iter().filter(|n| matches!(n, DirectoryNote::VerdictIgnored(..))).count(), 7);
    // 寫出來的對話檔沒有任何暫時代號
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join("sessions.json");
    assert_eq!(dir.state().store.save_if_dirty(&file, 30), None);
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(text.contains(&p(6).to_string()), "前提：寫出來了");
    assert!(!text.contains("t_"), "{text}");
    // 舊代號和正名指同一列：算同一位給了兩筆
    let dir = online(1);
    dir.state().set_alias(&t(50), &p(1));
    assert_eq!(apply(&dir, 20, &[(t(50), p(7)), (p(1), p(8))]), [t(50), p(1)]);
    assert!(dir.d.get(&p(1)).is_some() && dir.d.get(&p(7)).is_none() && dir.d.get(&p(8)).is_none());
}

#[test]
fn _2479_c1_回傳依輸入順序是套完代號() {
    let dir = online(3);
    let got = apply(&dir, 20, &[(p(3), p(7)), (p(1), t(9)), (p(2), p(2))]);
    assert_eq!(got, [p(7), p(1), p(2)]);
}

#[test]
fn _2479_c1_判定同一位只記對話() {
    let dir = online(1);
    // 清對話之後的新對話只有本機知道
    assert_eq!(dir.one(20, obs().with_session(S2).with_pid(1)), p(1));
    assert_eq!(stored(&dir, S2), None, "前提");
    assert_eq!(apply(&dir, 30, &[(p(1), p(1))]), [p(1)]);
    assert_eq!(stored(&dir, S2), on(&p(1)));
    assert!(dir.state().aliases().is_empty());
    assert_eq!(dir.row(&p(1)).process, Some(proc(1)));
    // 送去的是舊代號、正名就是後台給的那一個：一樣只記對話
    dir.state().set_alias(&t(1), &p(1));
    assert_eq!(dir.one(40, obs().with_session(S9).with_pid(1)), p(1));
    assert_eq!(apply(&dir, 50, &[(t(1), p(1))]), [p(1)]);
    assert_eq!(stored(&dir, S9), on(&p(1)));
    assert_eq!(dir.d.canon(&t(1)), p(1));
}

#[test]
fn _2479_c1_判定舊世代寫不進來() {
    let dir = Dir::new();
    let id = dir.one(10, obs().with_session(S1).with_pid(1));
    let verdicts = [(id.clone(), p(1))];
    dir.notes();
    assert_eq!(dir.d.apply_backend(&dir.token, dir.gen + 1, &verdicts, 20), None);
    assert_eq!(dir.d.canon(&id), id);
    assert_eq!(stored(&dir, S1), None);
    assert_eq!(dir.d.backend_knew(&sid(S1)), None, "也不算同步過");
    assert_eq!(dir.notes(), [DirectoryNote::StaleWrite]);
    assert_eq!(apply(&dir, 30, &verdicts), [p(1)], "對照：目前世代套得進去");
}

#[test]
fn _2479_c1_改綁後下一輪不綁回舊代號() {
    // 接替宣告：後台那一份把這段對話記在舊代號名下
    let dir = Dir::new();
    dir.backend(S1, &p(7));
    let me = || obs().with_session(S1).with_pid(2);
    assert_eq!(dir.one(10, me()), p(7), "前提");
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &p(1), 999));
    assert_eq!(dir.one(20, me()), p(1));
    assert_eq!(stored(&dir, S1), on(&p(1)));
    assert_eq!(dir.owner(S1), Some(p(1)));
    assert_eq!(dir.one(30, me()), p(1), "宣告用掉之後照對話認，不能認回舊的");
    // 後台判定只改綁
    dir.state().sessions.insert(sid(S2), (p(1), 30));
    assert_eq!(apply(&dir, 40, &[(p(1), p(3))]), [p(3)]);
    assert_eq!(dir.d.canon(&p(1)), p(1), "前提：只改綁");
    assert_eq!(stored(&dir, S1), on(&p(3)));
    assert_eq!(dir.one(50, me()), p(3));
}

#[test]
fn _2479_c1_接替改記只動後台記著的那段() {
    // 後台沒記著這段：不寫，也不能因此當成同步過
    let dir = Dir::new();
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &p(1), 999));
    assert_eq!(dir.one(10, obs().with_session(S1).with_pid(2)), p(1));
    assert_eq!(stored(&dir, S1), None);
    assert_eq!(dir.d.backend_knew(&sid(S1)), None);
}

#[test]
fn _2479_c1_接替當場改記不算同步過() {
    // 存檔讀回來記著這段，這次啟動還沒同步成功過
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join("sessions.json");
    let mut earlier = PartnerStore::default();
    earlier.record(S1, &p(7).to_string(), 1);
    assert_eq!(earlier.save_if_dirty(&file, 2), None);
    let dir = Dir::new();
    dir.state().store = PartnerStore::load(&file, 3).0;
    let me = || obs().with_session(S1).with_pid(2);
    assert_eq!(dir.one(10, me()), p(7), "前提");
    assert_eq!(dir.d.backend_knew(&sid(S1)), None, "前提：還沒同步過");
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &p(1), 999));
    assert_eq!(dir.one(20, me()), p(1));
    assert_eq!(stored(&dir, S1), on(&p(1)), "當場改記");
    assert_eq!(dir.d.backend_knew(&sid(S1)), None, "改記不是後台回話");
    assert_eq!(dir.d.backend_knew(&sid(S2)), None);
    assert_eq!(dir.one(30, me()), p(1), "下一輪不綁回舊代號");
    // 改記的寫得回檔
    assert_eq!(dir.state().store.save_if_dirty(&file, 40), None);
    assert_eq!(PartnerStore::load(&file, 50).0.get(S1), on(&p(1)).as_deref());
}

#[test]
fn _2479_c1_接替到暫時代號丟掉舊推斷_別段不動() {
    let dir = Dir::new();
    let target = dir.one(10, obs().with_session(S9).with_pid(9));
    assert!(target.to_string().starts_with("t_"), "前提");
    dir.go(11, Vec::new());
    // 舊的那一位記著兩段，已經寫進檔
    dir.backend(S1, &p(7));
    dir.backend(S2, &p(7));
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join("sessions.json");
    assert_eq!(dir.state().store.save_if_dirty(&file, 15), None);
    let me = || obs().with_session(S1).with_pid(2);
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &target, 999));
    assert_eq!(dir.one(20, me()), target, "前提：接替成立");
    assert_eq!(stored(&dir, S1), None, "暫時代號不寫，舊的那一筆丟掉");
    assert_eq!(dir.owner(S1), Some(target.clone()));
    assert_eq!(stored(&dir, S2), on(&p(7)), "別段不動");
    assert_eq!(dir.one(30, me()), target, "下一輪不綁回舊代號");
    assert_eq!(dir.one(40, obs().with_session(S2).with_pid(3)), p(7), "另一段照舊認得");
    // 丟掉的結果寫得回檔
    assert_eq!(dir.state().store.save_if_dirty(&file, 50), None);
    let read = PartnerStore::load(&file, 60).0;
    assert_eq!((read.get(S1), read.get(S2)), (None, on(&p(7)).as_deref()));
}

#[test]
fn _2479_c1_declared四態_hold優先且過期解除() {
    let dir = Dir::new();
    let unsure = dir.one(10, obs().with_pid(1));
    dir.state().loaded = LoadState { complete: true, directory_file_missing: false };
    dir.backend(S1, &p(9));
    let ids = dir.go(20, vec![obs().with_pid(1), obs().with_term("t"), obs().with_session(S1).with_pid(3)]);
    assert_eq!((&ids[0], &ids[2]), (&unsure, &p(9)), "前提");
    let fresh = ids[1].clone();
    let ask = |id: &PartnerId, now: u64| dir.d.declared(id, now);
    assert_eq!(ask(&unsure, 30), Declared::Unknown);
    assert_eq!(ask(&fresh, 30), Declared::New);
    assert_eq!(ask(&p(9), 30), Declared::Known(p(9)));
    assert_eq!(ask(&t(77), 30), Declared::Unknown, "查無此代號");
    dir.state().set_alias(&t(5), &p(9));
    assert_eq!(ask(&t(5), 30), Declared::Known(p(9)), "舊代號照正名答");
    // 只擋被宣告認著的那個視窗
    assert!(dir.expect(SuccessorKey::Process(proc(1)), &p(1), 100));
    assert_eq!(ask(&unsure, 99), Declared::Hold);
    assert_eq!(ask(&fresh, 99), Declared::New);
    assert_eq!(ask(&p(9), 99), Declared::Known(p(9)));
    // 終端或程序都算，三種答案都蓋得過
    assert!(dir.expect(SuccessorKey::Terminal(TermId("t".into())), &p(2), 100));
    assert!(dir.expect(SuccessorKey::Process(proc(3)), &p(4), 100));
    for id in [&unsure, &fresh, &p(9), &t(5)] {
        assert_eq!(ask(id, 99), Declared::Hold, "{id}");
    }
    // 到期那一刻就解除
    assert_eq!(ask(&unsure, 100), Declared::Unknown);
    assert_eq!(ask(&fresh, 100), Declared::New);
    assert_eq!(ask(&p(9), 100), Declared::Known(p(9)));
}

#[test]
fn _2479_c1_declared不寫目錄() {
    let dir = Dir::new();
    let id = dir.one(10, obs().with_pid(1));
    assert!(dir.expect(SuccessorKey::Process(proc(2)), &id, 50), "前提：一筆會過期的宣告");
    {
        let mut st = dir.state();
        st.loaded = LoadState { complete: true, directory_file_missing: false };
        st.dirty = false;
    }
    dir.notes();
    // 條件現在全成立，但「確定新的」只在發代號當下由寫入口判定
    assert_eq!(dir.d.declared(&id, 100), Declared::Unknown);
    assert_eq!(dir.d.declared(&id, 100), Declared::Unknown);
    let st = dir.state();
    assert!(st.confirmed_new.is_empty() && !st.dirty && st.notes.is_empty());
    assert_eq!((st.successors.len(), st.rows.len()), (1, 1), "過期的宣告留給寫入口清");
}

#[test]
fn _2479_c1_空批次也算同步過() {
    let dir = Dir::new();
    let session = sid(S1);
    assert_eq!(dir.d.backend_knew(&session), None, "前提");
    assert_eq!(dir.d.apply_backend(&dir.token, dir.gen, &[], 10), Some(Vec::new()));
    assert_eq!(dir.d.backend_knew(&session), Some(false));
}

#[test]
fn _2479_c1_後台認得過_claim後回不知道() {
    let dir = Dir::new();
    let id = dir.one(10, obs().with_session(S1).with_pid(1));
    apply(&dir, 20, &[(id, p(1))]);
    assert_eq!(dir.d.backend_knew(&sid(S1)), Some(true));
    assert_eq!(dir.d.backend_knew(&sid(S2)), Some(false));
    dir.d.claim_generation(&dir.token);
    assert_eq!(dir.d.backend_knew(&sid(S1)), None);
}
