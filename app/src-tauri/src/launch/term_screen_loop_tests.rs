use super::super::super::screen_loop::ScreenLoop;

const LOOP_SID: &str = "sess-0001";

fn session_rig() -> Rig {
    use crate::partner::record::{Engine, Observation, Presence};
    let rig = permission_rig();
    let token = crate::bridge::core::DirectoryToken::for_test();
    let directory = crate::partner::directory::PartnerDirectory::new(&token);
    let gen = directory.claim_generation(&token);
    directory.load(&token, gen, rig._dir.path(), 0);
    let seen = Observation {
        name: crate::partner::id::SourceName::from("小乙".to_string()),
        engine: Engine("claude".into()),
        presence: Presence::Online,
        session: Some(LOOP_SID.parse().unwrap()),
        process: None,
        terminal: None,
        worker_id: None,
    };
    let id = directory.ingest(&token, gen, vec![seen], 1_000).unwrap().remove(0);
    rig.svc.inner.lock().unwrap().sessions.iter_mut().for_each(|s| s.partner_id = Some(id.clone()));
    rig.svc.set_directory(Some(directory));
    rig
}

fn screen_reads(rig: &Rig) -> usize {
    rig.runner.args().iter().filter(|a| a.iter().any(|x| x == "get-text")).count()
}

#[test]
fn _8607_畫面監看關著_停在確認框再久也不排通知() {
    let _queue = queue_guard();
    use crate::launch::stuck_prompt::{take_pending, StuckWatch, QUEUE_TEST_LOCK, STUCK_AFTER_MS};
    let _pending = QUEUE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    take_pending();
    let d = tempfile::tempdir().unwrap();
    for off in [false, true] {
        let rig = permission_rig();
        let mut watch = ScreenLoop::new(true, None, Some(StuckWatch::load(&d.path().join(format!("{off}.json")), 1)));
        crate::launch::screen_watch::set_user_off(off);
        watch.tick(&rig.svc, 1_000_000, false, None, &|_, _| {});
        watch.tick(&rig.svc, 1_000_000 + STUCK_AFTER_MS, false, None, &|_, _| {});
        crate::launch::screen_watch::set_user_off(false);
        assert_eq!(take_pending().is_empty(), off);
    }
}

#[test]
fn _8607_進了對話的視窗_照狀態決定多久讀一次_兩版一樣() {
    let _queue = queue_guard();
    for unattended in [false, true] {
        for (state, again) in [("idle", false), ("busy", true)] {
            let rig = session_rig();
            *rig.runner.inner.screen.borrow_mut() = SESSION_SCREEN.into();
            let asn = tempfile::tempdir().unwrap();
            std::fs::create_dir_all(asn.path().join("status")).unwrap();
            std::fs::write(asn.path().join("status").join(format!("{LOOP_SID}.json")), format!(r#"{{"state":"{state}"}}"#)).unwrap();
            let mut watch = ScreenLoop::new(unattended, Some(asn.path().into()), None);
            watch.tick(&rig.svc, 1_000_000, false, None, &|_, _| {});
            let first = screen_reads(&rig);
            assert!(first > 0);
            watch.tick(&rig.svc, 1_010_000, false, None, &|_, _| {});
            assert_eq!(screen_reads(&rig) > first, again, "{state} {unattended}");
            watch.tick(&rig.svc, 1_070_000, false, None, &|_, _| {});
            assert!(screen_reads(&rig) > first, "閒置也會再讀");
        }
    }
}

#[test]
fn _8607_停在哪個畫面寫給名單看_恢復就拿掉_兩版一樣() {
    let _queue = queue_guard();
    for unattended in [false, true] {
        let rig = session_rig();
        let asn = tempfile::tempdir().unwrap();
        let file = asn.path().join(crate::bridge::roster::SCREEN_DIR).join(format!("{LOOP_SID}.json"));
        let mut watch = ScreenLoop::new(unattended, Some(asn.path().into()), None);
        watch.tick(&rig.svc, 1_000_000, false, None, &|_, _| {});
        let saved: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(saved["code"], "permission");
        *rig.runner.inner.screen.borrow_mut() = SESSION_SCREEN.into();
        watch.tick(&rig.svc, 1_060_000, false, None, &|_, _| {});
        assert!(!file.exists());
    }
}

#[test]
fn _6440_別家的視窗停在哪個畫面也寫給名單看_走了就拿掉() {
    let _queue = queue_guard();
    let rig = session_rig();
    for s in rig.svc.inner.lock().unwrap().sessions.iter_mut() {
        (s.kind, s.profile, s.engine) = ("window".into(), "window".into(), "codex".into());
    }
    *rig.runner.inner.screen.borrow_mut() = include_str!("../../tests/fixtures/term-screens/codex-approve-command.txt").into();
    let asn = tempfile::tempdir().unwrap();
    let file = asn.path().join(crate::bridge::roster::SCREEN_DIR).join(format!("{LOOP_SID}.json"));
    let mut watch = ScreenLoop::new(false, Some(asn.path().into()), None);
    for now in [1_000_000, 1_100_000] {
        watch.tick(&rig.svc, now, false, None, &|_, _| {});
        let saved: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!((saved["code"].as_str(), saved["at"].as_u64()), (Some("permission"), Some(now)), "停多久都一直更新，名單才不會當成過期");
    }
    *rig.runner.inner.screen.borrow_mut() = include_str!("../../tests/fixtures/term-screens/codex-lookalike-numbered-reply.txt").into();
    watch.tick(&rig.svc, 1_160_000, false, None, &|_, _| {});
    assert!(!file.exists());
}
