//! #2479 C1b：世代。
use super::*;
use std::time::Duration;

#[test]
fn _2479_c1_舊世代寫不進來_invalidate後列離線() {
    let dir = Dir::new();
    let old = dir.gen;
    let mut waiting = obs().with_pid(7);
    waiting.presence = Presence::AwaitingConfirm;
    let ids = dir.go(10, vec![obs().with_pid(1), waiting]);
    let now_gen = dir.d.claim_generation(&dir.token);
    assert!(now_gen > old, "前提：換過世代");
    // 新世代讀過了：下面的 None 都是世代擋的，不是還沒 load
    dir.load(now_gen);
    // 舊世代：三個寫入口各自什麼都不改
    assert_eq!(dir.d.ingest(&dir.token, old, vec![obs().with_pid(2)], 20), None);
    assert_eq!(dir.d.list().len(), 2);
    assert_eq!(dir.row(&ids[0]).presence, Presence::Online);
    assert!(!dir.d.expect_successor(&dir.token, old, SuccessorKey::Process(proc(2)), ids[0].clone(), 999));
    assert!(dir.state().successors.is_empty());
    dir.notes();
    dir.d.invalidate_generation(&dir.token, old, 30);
    assert_eq!(dir.notes(), [DirectoryNote::StaleWrite], "過期的停橋也記一筆");
    assert_eq!(dir.row(&ids[0]).presence, Presence::Online, "舊橋停掉不影響新橋");
    assert_eq!(dir.state().generation, now_gen);
    // 目前世代停橋
    assert!(dir.d.expect_successor(&dir.token, now_gen, SuccessorKey::Process(proc(2)), ids[0].clone(), 999), "前提：有一筆沒用掉的宣告");
    dir.d.invalidate_generation(&dir.token, now_gen, 40);
    for id in &ids {
        assert_eq!(dir.row(id).presence, Presence::Offline { last_seen: 40 });
    }
    assert!(dir.state().successors.is_empty());
    assert_eq!(dir.d.ingest(&dir.token, now_gen, vec![obs().with_pid(1)], 50), None, "停掉的橋寫不進來");
}

#[test]
fn _2479_c1_過期回_none_不是空清單() {
    let dir = Dir::new();
    assert_eq!(dir.d.ingest(&dir.token, dir.gen, Vec::new(), 10), Some(Vec::new()), "前提：目前世代的空名單回空清單");
    assert_eq!(dir.d.ingest(&dir.token, dir.gen + 1, Vec::new(), 10), None);
}

#[test]
fn _2479_c1_世代比對與寫入同一把鎖() {
    let dir = Dir::new();
    let guard = dir.d.current(dir.gen).expect("前提：目前世代拿得到寫鎖");
    let other = dir.d.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    let claimer = std::thread::spawn(move || tx.send(other.claim_generation(&DirectoryToken::for_test())).unwrap());
    assert!(rx.recv_timeout(Duration::from_millis(200)).is_err(), "比過世代的寫入還握著鎖，換世代要等");
    drop(guard);
    assert_eq!(rx.recv_timeout(Duration::from_secs(10)), Ok(dir.gen + 1));
    claimer.join().unwrap();
    // 比對寫在寫鎖裡面，寫入口都走這一支
    let bind = source(include_str!("../../bind.rs"));
    let current = between(&bind, "fn current(", "pub fn ingest(");
    let lock = current.find(".write()").expect("前提：拿寫鎖");
    let compare = current.find("state.generation != gen").expect("前提：比世代");
    assert!(lock < compare && !current.contains(".read()") && !current.contains("drop("), "{current}");
    assert_eq!(bind.matches("generation != gen").count(), 1);
    assert_eq!(bind.matches("self.current(gen)").count(), 2, "ingest 與 expect_successor");
    let directory = source(include_str!("../../directory.rs"));
    let stop = between(&directory, "pub fn invalidate_generation(", "pub fn new(");
    let lock = stop.find("self.state.write()").expect("前提：停橋拿寫鎖");
    assert!(lock < stop.find("state.generation != gen").expect("前提：停橋比世代"));
    assert!(!stop.contains(".read()"));
}

#[test]
fn _2479_c1_claim_generation_重設同步旗標() {
    let dir = Dir::new();
    dir.go(10, vec![obs().with_session(S1).with_pid(1).with_worker("w")]);
    {
        let mut st = dir.state();
        st.store.record(S1, &p(9).to_string(), 10);
        st.loaded = LoadState { complete: true, directory_file_missing: true };
        st.set_alias(&t(7), &p(9));
    }
    assert_eq!(dir.state().store.backend_knew(S1), Some(true), "前提：同步過");
    let next = dir.d.claim_generation(&dir.token);
    assert_eq!(next, dir.gen + 1);
    let st = dir.state();
    assert_eq!(st.store.backend_knew(S1), None);
    assert_eq!(st.store.get(S1), None, "下次載入重讀");
    assert!(!st.loaded.complete && !st.loaded.directory_file_missing);
    assert_eq!((st.rows.len(), st.sessions.len(), st.workers.len(), st.aliases().len()), (1, 1, 1, 1), "目錄本身留著");
}
