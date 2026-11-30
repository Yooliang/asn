//! #2479 C1d：檔案讀不到與寫不進去、寫檔順序、接班與改名。共用的工具在 `tests.rs`。
use super::*;
use crate::partner::bind::SuccessorKey;
use serde_json::json;
use std::sync::mpsc::channel;
use std::time::Duration;

const S9: &str = "sess-0009";

#[test]
fn _2479_c1_版本先讀_不認得不覆寫_讀不到不覆寫_壞一筆只略過() {
    // 對照：乾淨的空資料夾
    let b = Bench::new();
    {
        let st = b.state();
        assert!(st.loaded.complete && st.loaded.directory_file_missing);
    }
    // 版本不認得：結構整個不同也照認版本，不覆寫；另一個檔照寫
    let b = Bench::unloaded();
    let newer = json!({ "version": 2, "aliases": 5, "partners": [] });
    b.put(DIR, &newer);
    assert_eq!(b.load(10), [(DIR, LoadNote::UnknownVersion(2))]);
    assert!(!b.state().loaded.complete);
    b.backend(S1, &p(1));
    b.go(20, vec![obs(Some(S1), Some(1))]);
    assert_eq!(b.save(30), None);
    assert_eq!(b.saved(DIR), newer);
    assert!(b.path(SESS).is_file());
    // 壞檔：當沒有、可覆寫
    let broken: [&[u8]; 5] = ["壞掉了{".as_bytes(), &[0xff, 0xfe, 0x9f], br#"{"aliases":{}}"#, br#"{"version":1,"aliases":5}"#, br#"{"version":1,"aliases":{},"partners":[]}"#];
    for body in broken {
        let b = Bench::unloaded();
        std::fs::write(b.path(DIR), body).unwrap();
        assert_eq!(b.load(10), [(DIR, LoadNote::Bad)], "{body:?}");
        assert!(!b.state().loaded.complete);
        b.go(20, vec![obs(None, Some(1))]);
        assert_eq!(b.save(30), None);
        assert_eq!(b.saved(DIR)["version"], json!(1));
    }
    let b = Bench::unloaded();
    std::fs::write(b.path(SESS), "壞掉了{").unwrap();
    assert_eq!(b.load(10), [(SESS, LoadNote::Bad)]);
    assert!(!b.state().loaded.complete, "對話檔壞掉一樣不完整");
    // 暫時讀不到：照常運作、不寫那個檔、只回報一次、之後重讀
    let b = Bench::unloaded();
    std::fs::create_dir(b.path(DIR)).unwrap();
    std::fs::create_dir(b.path(SESS)).unwrap();
    let said = b.load(10);
    assert!(matches!(said.as_slice(), [(SESS, LoadNote::Unreadable(_)), (DIR, LoadNote::Unreadable(_))]), "{said:?}");
    let temp = b.one(20, obs(None, Some(1)));
    b.state().store.record_local(S1, &p(1).to_string(), 20);
    assert_eq!(b.save(30), None);
    assert!(b.path(DIR).is_dir() && b.path(SESS).is_dir());
    assert!(b.load(40).is_empty(), "還讀不到不重複回報");
    assert!(!b.state().loaded.complete);
    std::fs::remove_dir(b.path(DIR)).unwrap();
    std::fs::remove_dir(b.path(SESS)).unwrap();
    b.put(DIR, &directory_json(json!({}), json!({ (p(3).to_string()): { "engine": "claude", "process": [1, 10_000] } }), json!({})));
    b.put(SESS, &sessions_json(&[(S2, &p(2))]));
    assert!(b.load(50).is_empty());
    assert!(b.state().loaded.complete);
    assert_eq!(b.d.canon(&temp), p(3));
    assert_eq!(b.stored(S2), Some(p(2).to_string()));
    assert_eq!(b.save(60), None);
    assert!(b.saved(DIR)["partners"][p(3).to_string()].is_object());
    assert!(b.saved(SESS)["sessions"][S1].is_object() && b.saved(SESS)["sessions"][S2].is_object());
    // 壞一筆只略過那一筆
    let b = Bench::unloaded();
    let aliases = json!({ (t(1).to_string()): p(2).to_string(), "小明": p(3).to_string() });
    let partners = json!({ (p(2).to_string()): { "engine": "claude" }, "小華": { "engine": "claude" }, (p(4).to_string()): { "display": "沒引擎" } });
    let sessions = json!({ S1: { "partner_id": p(2).to_string(), "seen": 1 }, "短": { "partner_id": p(2).to_string(), "seen": 1 }, S2: { "partner_id": "x", "seen": 1 } });
    b.put(DIR, &directory_json(aliases, partners, sessions));
    assert_eq!(b.load(10), [(DIR, LoadNote::SkippedEntries(5))]);
    assert_eq!(b.d.list().len(), 1);
    assert_eq!(b.d.canon(&t(1)), p(2));
    assert_eq!((b.owner(S1), b.owner(S2)), (Some(p(2)), None));
    assert!(!b.state().loaded.complete);
}

#[test]
fn _2479_c1_目錄檔鎖住對話檔照寫_反向亦然_空目錄不建檔() {
    let b = Bench::new();
    assert_eq!(b.save(10), None);
    b.go(20, vec![obs(None, None)]);
    b.go(30, Vec::new());
    {
        let st = b.state();
        assert!(st.dirty && st.rows.is_empty(), "前提：有變動但目錄是空的");
    }
    assert_eq!(b.save(40), None);
    assert!(!b.path(DIR).exists() && !b.path(SESS).exists());
    for (locked, other) in [(DIR, SESS), (SESS, DIR)] {
        let b = Bench::new();
        b.backend(S1, &p(1));
        b.go(10, vec![obs(Some(S1), Some(1))]);
        std::fs::create_dir(b.path(locked)).unwrap();
        let said = b.save(20).expect("寫不進去要回報");
        assert!(said.contains(locked) && !said.contains(other), "{said}");
        assert!(b.path(other).is_file(), "另一個照寫");
        assert_eq!(b.save(30), None, "只回報第一次");
        std::fs::remove_dir(b.path(locked)).unwrap();
        assert_eq!(b.save(40), None);
        assert!(b.path(locked).is_file(), "失敗放回「有變動」，下一次就寫出來");
    }
    // 兩個都寫不進去：併成一句
    let b = Bench::new();
    b.backend(S1, &p(1));
    b.go(10, vec![obs(Some(S1), Some(1))]);
    std::fs::create_dir(b.path(DIR)).unwrap();
    std::fs::create_dir(b.path(SESS)).unwrap();
    let said = b.save(20).expect("寫不進去要回報");
    assert!(said.contains(DIR) && said.contains(SESS), "{said}");
}

#[test]
fn _2479_c1_寫檔整段持存檔鎖_不持狀態鎖_舊世代不晚寫() {
    let mut b = Bench::new();
    b.backend(S1, &p(1));
    b.go(10, vec![obs(Some(S1), Some(1))]);
    let mut calls = 0;
    let said = b.d.save_through(&b.token, b.gen, b.work.path(), 20, || {
        calls += 1;
        assert!(b.d.save_lock.try_lock().is_err(), "寫檔前後都握著存檔鎖");
        assert!(b.d.state.try_write().is_ok(), "寫檔時不握狀態鎖");
    });
    assert_eq!((said, calls), (None, 2));
    assert!(b.d.save_lock.try_lock().is_ok(), "寫完放掉");
    // 寫到一半換世代：要等寫完
    b.go(30, vec![obs(Some(S2), Some(1))]);
    let (inside_tx, inside_rx) = channel::<()>();
    let (release_tx, release_rx) = channel::<()>();
    let (d, work, old) = (b.d.clone(), b.work.path().to_path_buf(), b.gen);
    let writer = std::thread::spawn(move || {
        let mut first = true;
        d.save_through(&DirectoryToken::for_test(), old, &work, 40, || {
            if std::mem::take(&mut first) {
                inside_tx.send(()).unwrap();
                release_rx.recv().unwrap();
            }
        })
    });
    inside_rx.recv_timeout(Duration::from_secs(10)).expect("前提：停在寫檔前");
    let (claimed_tx, claimed_rx) = channel();
    let other = b.d.clone();
    let claimer = std::thread::spawn(move || claimed_tx.send(other.claim_generation(&DirectoryToken::for_test())).unwrap());
    assert!(claimed_rx.recv_timeout(Duration::from_millis(200)).is_err(), "寫完之前換不了世代");
    release_tx.send(()).unwrap();
    assert_eq!(writer.join().unwrap(), None);
    b.gen = claimed_rx.recv_timeout(Duration::from_secs(10)).expect("寫完就換得了");
    claimer.join().unwrap();
    // 換世代之後舊世代不寫
    std::fs::remove_file(b.path(DIR)).unwrap();
    std::fs::remove_file(b.path(SESS)).unwrap();
    b.load(50);
    b.backend(S1, &p(1));
    b.state().dirty = true;
    b.d.take_notes(&b.token);
    assert_eq!(b.d.save_if_dirty(&b.token, old, b.work.path(), 60), None);
    assert!(!b.path(DIR).exists() && !b.path(SESS).exists());
    assert_eq!(b.d.take_notes(&b.token), [DirectoryNote::StaleWrite]);
}

#[test]
fn _2479_c1_兩次存檔交錯_晚組的內容留在檔裡() {
    let b = Bench::new();
    b.backend(S1, &p(1));
    b.go(10, vec![obs(Some(S1), Some(1))]);
    let (inside_tx, inside_rx) = channel::<()>();
    let (release_tx, release_rx) = channel::<()>();
    let (d, work, gen) = (b.d.clone(), b.work.path().to_path_buf(), b.gen);
    let early = std::thread::spawn(move || {
        let mut first = true;
        d.save_through(&DirectoryToken::for_test(), gen, &work, 20, || {
            if std::mem::take(&mut first) {
                inside_tx.send(()).unwrap();
                release_rx.recv().unwrap();
            }
        })
    });
    inside_rx.recv_timeout(Duration::from_secs(10)).expect("前提：第一次組好內容、停在寫檔前");
    // 組完之後又改了
    b.backend(S2, &p(1));
    b.go(30, vec![obs(Some(S2), Some(1))]);
    let (done_tx, done_rx) = channel();
    let (d, work) = (b.d.clone(), b.work.path().to_path_buf());
    let late = std::thread::spawn(move || done_tx.send(d.save_if_dirty(&DirectoryToken::for_test(), gen, &work, 40)).unwrap());
    assert!(done_rx.recv_timeout(Duration::from_millis(200)).is_err(), "第一次還沒寫完，第二次要等");
    release_tx.send(()).unwrap();
    assert_eq!(early.join().unwrap(), None);
    assert_eq!(done_rx.recv_timeout(Duration::from_secs(10)), Ok(None));
    late.join().unwrap();
    assert!(b.saved(DIR)["sessions"][S2].is_object());
    assert!(b.saved(SESS)["sessions"][S2].is_object());
}

#[test]
fn _2479_c1_接替時對話檔讀不到_重讀與換世代後仍指接班目標() {
    // way：0＝同一世代重讀到；1＝換世代後讀得到；2＝換世代後還讀不到、再下一次才讀到
    for temporary in [false, true] {
        for way in 0..3 {
            let mut b = Bench::unloaded();
            std::fs::create_dir(b.path(SESS)).unwrap();
            assert_eq!(b.load(1).len(), 1, "前提：對話檔暫時讀不到");
            let target = if temporary {
                let id = b.one(10, obs(Some(S9), Some(9)));
                b.go(11, Vec::new());
                id
            } else {
                p(1)
            };
            assert!(b.d.expect_successor(&b.token, b.gen, SuccessorKey::Process(proc(2)), target.clone(), 999));
            assert_eq!(b.one(20, obs(Some(S1), Some(2))), target, "前提：接替成立");
            if way == 2 {
                b.claim();
                b.load(21);
            }
            std::fs::remove_dir(b.path(SESS)).unwrap();
            // 檔裡還是舊紀錄
            b.put(SESS, &sessions_json(&[(S1, &p(7))]));
            if way == 1 {
                b.claim();
            }
            assert!(b.load(30).is_empty());
            for now in [40, 50] {
                assert_eq!(b.one(now, obs(Some(S1), Some(2))), target, "temporary={temporary} way={way}");
            }
            assert_eq!(b.one(60, obs(Some(S1), None)), target, "只拿對話回來也是他");
            assert_eq!(b.stored(S1), (!temporary).then(|| target.to_string()), "舊紀錄不留，暫時代號不進對話檔");
        }
    }
}

#[test]
fn _2479_c1_另讀成功後緊接重讀失敗_下次再試_不算讀完整() {
    let b = Bench::unloaded();
    let file = b.path(SESS);
    std::fs::create_dir(&file).unwrap();
    assert!(matches!(b.load(10).as_slice(), [(SESS, LoadNote::Unreadable(_))]), "前提");
    std::fs::remove_dir(&file).unwrap();
    b.put(SESS, &sessions_json(&[(S1, &p(1))]));
    assert_eq!(PartnerStore::load(&file, 20).1, None, "前提：另讀成功");
    // 重讀那一刻又讀不到
    let said = b.state().read_files(b.work.path(), 20, || {
        std::fs::remove_file(&file).unwrap();
        std::fs::create_dir(&file).unwrap();
    });
    assert!(said.is_empty(), "{said:?}");
    assert!(!b.state().loaded.complete);
    assert_eq!(b.stored(S1), None);
    std::fs::remove_dir(&file).unwrap();
    b.put(SESS, &sessions_json(&[(S1, &p(1))]));
    assert!(b.load(30).is_empty());
    assert!(b.state().loaded.complete, "下一次讀到了");
    assert_eq!(b.stored(S1), Some(p(1).to_string()));
}

// 查不到程序建立時間的平台寫不出 `writer`，讀的人一律當離線
#[cfg(any(windows, target_os = "linux"))]
#[test]
fn _2479_c1_目錄檔寫在線狀態與寫入者_寫入者不在讀回離線() {
    let a = Bench::new();
    let waiting = || {
        let mut o = obs(None, Some(2));
        o.presence = Presence::AwaitingConfirm;
        o
    };
    let ids = a.go(10, vec![obs(None, Some(1)), waiting(), obs(None, Some(3))]);
    a.go(20, vec![obs(None, Some(1)), waiting()]);
    assert_eq!(a.save(30), None);
    let saved = a.saved(DIR);
    let me = std::process::id();
    let started = running_since(me).expect("前提：查得到自己的建立時間");
    assert_eq!(saved["writer"], json!({ "pid": me, "started_ms": started }));
    let written: Vec<Value> = ids.iter().map(|id| saved["partners"][id.to_string()]["presence"].clone()).collect();
    assert_eq!(written, [json!("online"), json!("awaiting"), json!("offline")]);
    let real: Vec<Presence> = ids.iter().map(|id| trusted_presence(&saved, id, running_since)).collect();
    assert_eq!(real, [Presence::Online, Presence::AwaitingConfirm, Presence::Offline { last_seen: 20 }]);
    let offline = [30, 30, 20].map(|last_seen| Presence::Offline { last_seen });
    let read = |file: &Value, running: Option<u64>| -> Vec<Presence> { ids.iter().map(|id| trusted_presence(file, id, |_| running)).collect() };
    assert_eq!(read(&saved, None), offline, "寫入者死掉");
    assert_eq!(read(&saved, Some(started + 60_000)), offline, "程序編號被別的程序拿去用");
    let mut unsigned = saved.clone();
    unsigned.as_object_mut().unwrap().remove("writer");
    assert_eq!(read(&unsigned, Some(started)), offline, "沒寫是誰寫的");
    let mut bare = saved.clone();
    for id in &ids {
        bare["partners"][id.to_string()].as_object_mut().unwrap().remove("presence");
    }
    assert_eq!(read(&bare, Some(started)), offline, "缺欄當離線");
    // 橋自己讀回來一律離線，寫入者還活著也一樣
    let b = Bench::at(a.work);
    assert!(b.load(40).is_empty());
    for id in &ids {
        assert!(matches!(b.row(id).presence, Presence::Offline { .. }));
    }
}

#[test]
fn _2479_c1_丟掉過的對話換世代與重開後仍算認得過() {
    let knew = |b: &Bench, now: u64| {
        assert!(b.d.apply_backend(&b.token, b.gen, &[], now).is_some(), "前提：同步過");
        (b.d.backend_knew(&sid(S1)), b.d.backend_knew(&sid(S2)))
    };
    let mut b = Bench::new();
    b.backend(S1, &p(1));
    b.state().store.forget(S1);
    assert_eq!(knew(&b, 10), (Some(true), Some(false)), "前提");
    // 還沒存檔就換世代
    b.claim();
    assert!(b.load(20).is_empty());
    assert_eq!(knew(&b, 20), (Some(true), Some(false)));
    assert!(!b.state().dirty, "前提：只有這一欄多了");
    assert_eq!(b.save(30), None);
    assert_eq!(b.saved(DIR)["overridden"], json!([S1]));
    // 重開
    let c = Bench::at(b.work);
    assert!(c.load(40).is_empty());
    assert_eq!(knew(&c, 40), (Some(true), Some(false)));
}

#[test]
fn _2479_c1_只改名也重寫目錄檔() {
    let b = Bench::new();
    let named = |text: &str| {
        let mut o = obs(Some(S1), Some(1));
        o.name = SourceName::from(text.to_string());
        o
    };
    let id = b.one(10, named("舊名")).to_string();
    assert_eq!(b.save(20), None);
    assert_eq!(b.saved(DIR)["partners"][id.as_str()]["raw"], json!("舊名"), "前提");
    std::fs::remove_file(b.path(DIR)).unwrap();
    b.go(30, vec![named("舊名")]);
    assert_eq!(b.save(40), None);
    assert!(!b.path(DIR).exists(), "前提：沒變、沒滿一小時不寫");
    b.go(50, vec![named("新名")]);
    assert_eq!(b.save(60), None);
    let saved = b.saved(DIR);
    let row = &saved["partners"][id.as_str()];
    assert_eq!((&row["display"], &row["raw"]), (&json!("新名"), &json!("新名")));
    // 沒變也每小時補寫一次最後看到的時間
    std::fs::remove_file(b.path(DIR)).unwrap();
    assert_eq!(b.save(60 + REFRESH_SAVE_MS), None);
    assert!(b.path(DIR).is_file());
}
