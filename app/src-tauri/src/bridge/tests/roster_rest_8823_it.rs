use super::*;
use crate::poll_pace::Health;

async fn desk(live: bool) -> H {
    let fr = FakeRelay::start();
    fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": []}));
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    put_session(sessions.path(), 5000, "小幫手", "idle", 100);
    let relay = Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into());
    let relay = Arc::new(if live { relay.with_presence_live() } else { relay });
    let sink = Arc::new(FakeSink::default());
    let alive: Arc<dyn Fn(u32) -> bool + Send + Sync> = Arc::new(|p| p < 90_000);
    let mut core = Core::new(cfg(work.path(), sessions.path()), relay.clone(), sink.clone(), NONCE, Arc::new(BridgeLog::new(None)), alive, T0);
    core.set_created(Arc::new(|p| Some(u64::from(p))));
    core.set_elevated_check(Arc::new(|_| false));
    relay.live_for_test(600_000);
    relay.link.polls.set(Health::Well, || true);
    relay.link.polls.caught(true);
    H { core, fr, sink, work, sessions }
}

fn posts(h: &H) -> (usize, usize) {
    (h.fr.rosters().len(), h.fr.st.lock().unwrap().partner_posts.len())
}

#[tokio::test]
async fn _8823_補漏接住而且後台說名單沒變_每分鐘那次名單和夥伴同步都不整份報_有變照報() {
    let mut h = desk(true).await;
    h.core.refresh_roster(T0).await;
    assert_eq!(posts(&h), (1, 1), "第一次照報");
    assert_eq!(h.core.relay.roster_names(), Some(vec!["小幫手".to_string(), "T-ASN".to_string()]), "報過的名字交給補漏帶去");
    h.core.refresh_roster(T0 + 60_000).await;
    assert_eq!(posts(&h), (2, 2), "還沒聽到後台說名單沒變，照報");
    h.core.relay.note_roster_kept(Some(true));
    for i in 2..12 {
        h.core.refresh_roster(T0 + i * 60_000).await;
    }
    assert_eq!(posts(&h), (2, 2), "後台說名單沒變：十分鐘都不整份報");
    put_session(h.sessions.path(), 5000, "小幫手", "busy", 200);
    h.core.refresh_roster(T0 + 13 * 60_000).await;
    assert_eq!(posts(&h), (3, 2), "狀態變了名單照報；夥伴同步的內容沒變，照樣不報");
    h.core.relay.note_roster_kept(Some(false));
    h.core.refresh_roster(T0 + 14 * 60_000).await;
    assert_eq!(posts(&h), (4, 3), "後台說名單對不上：兩支都照報");
}

#[tokio::test]
async fn _8823_補漏失敗_斷線_沒有在線有效期_舊後台沒回名單沒變_名單都照每分鐘報() {
    for case in ["補漏失敗", "斷線", "沒有效期", "舊後台"] {
        let mut h = desk(case != "沒有效期").await;
        h.core.refresh_roster(T0).await;
        h.core.relay.note_roster_kept(if case == "舊後台" { None } else { Some(true) });
        match case {
            "補漏失敗" => h.core.relay.resume_heard("resume", &Err("resume HTTP 500".into())),
            "斷線" => {
                h.core.relay.link.polls.set(Health::Lost, || true);
            }
            _ => {}
        }
        for i in 1..4 {
            h.core.refresh_roster(T0 + i * 60_000).await;
        }
        assert_eq!(posts(&h), (4, 4), "{case}");
    }
}

#[tokio::test(start_paused = true)]
async fn _8823_名單一樣也最多一小時整份報一次() {
    let at = tokio::time::Instant::now();
    let sent = ("{}".to_string(), at);
    assert!(crate::bridge::core::resting(Some(&sent), "{}"));
    assert!(!crate::bridge::core::resting(Some(&sent), "{\"a\":1}"), "內容不同");
    assert!(!crate::bridge::core::resting(None, "{}"), "還沒報過");
    tokio::time::advance(std::time::Duration::from_secs(3599)).await;
    assert!(crate::bridge::core::resting(Some(&sent), "{}"));
    tokio::time::advance(std::time::Duration::from_secs(1)).await;
    assert!(!crate::bridge::core::resting(Some(&sent), "{}"), "滿一小時照報");
}

#[tokio::test]
async fn _8823_補漏帶上報過的名單名字_後台回的名單沒變記下來_只有補漏那支會帶() {
    let h = desk(true).await;
    let r = &h.core.relay;
    assert_eq!(r.resume_asking("resume", Some(json!({"cursor": {}}))), Some(json!({"cursor": {}})), "還沒報過名單就不帶");
    r.note_roster_names(vec!["小幫手".into(), "T-ASN".into()]);
    assert_eq!(r.resume_asking("resume", Some(json!({"cursor": {}}))), Some(json!({"cursor": {}, "roster_names": ["小幫手", "T-ASN"]})));
    assert_eq!(r.resume_asking("room_list", None), None);
    r.resume_heard("room_list", &Ok(json!({"roster_kept": true})));
    assert!(!r.roster_may_rest(), "別支的回覆不算");
    r.resume_heard("resume", &Ok(json!({"v": 1, "roster_kept": true})));
    assert!(r.roster_may_rest());
    r.resume_heard("resume", &Ok(json!({"v": 1})));
    assert!(!r.roster_may_rest(), "舊後台沒回這欄就不算");
}

#[tokio::test]
async fn _8823_名單靜著的時候_外掛狀態變了或開始暫停收信_那次照樣整份報() {
    for case in ["外掛狀態", "暫停收信"] {
        let mut h = desk(true).await;
        let report = Arc::new(Mutex::new(json!({"ok": true})));
        let r = report.clone();
        h.core.set_mod_source(Arc::new(move || Some(r.lock().unwrap().clone())));
        h.core.refresh_roster(T0).await;
        h.core.refresh_roster(T0 + 60_000).await;
        h.core.relay.note_roster_kept(Some(true));
        for i in 2..4 {
            h.core.refresh_roster(T0 + i * 60_000).await;
        }
        assert_eq!(posts(&h).0, 2, "{case}：前提，名單沒變就不報");
        match case {
            "外掛狀態" => *report.lock().unwrap() = json!({"ok": false}),
            _ => h.core.on_worker_line(super::quota_it::quota_line((T0 + 3_600_000) / 1000), T0 + 4 * 60_000).await,
        }
        h.core.refresh_roster(T0 + 5 * 60_000).await;
        let last = h.fr.rosters().last().cloned().unwrap();
        assert_eq!(posts(&h).0, 3, "{case}：那兩欄到期要報，名單照樣整份報");
        match case {
            "外掛狀態" => assert_eq!(last["mod"], json!({"ok": false}), "{last}"),
            _ => assert!(last["inbox_hold_until"].is_u64(), "{last}"),
        }
    }
}

#[tokio::test]
async fn _8823_名單上傳失敗_補漏就不再帶上次報過的名字_關掉的視窗不會一直算在線() {
    let mut h = desk(true).await;
    h.core.refresh_roster(T0).await;
    assert!(h.core.relay.resume_asking("resume", Some(json!({}))).unwrap().get("roster_names").is_some(), "前提：報成功就帶");
    h.fr.st.lock().unwrap().roster_fail_n = 100;
    put_session(h.sessions.path(), 5000, "小幫手", "busy", 200);
    h.core.refresh_roster(T0 + 60_000).await;
    assert!(h.core.relay.resume_asking("resume", Some(json!({}))).unwrap().get("roster_names").is_none(), "名單報不上去，後台不能再照舊名字刷新時間");
    h.fr.st.lock().unwrap().roster_fail_n = 0;
    h.core.refresh_roster(T0 + 120_000).await;
    assert!(h.core.relay.resume_asking("resume", Some(json!({}))).unwrap().get("roster_names").is_some(), "報上去了再帶");
}

#[tokio::test]
async fn _8823_夥伴同步帶用量_只差用量幾秒前讀的_照樣不報_數字變了或滿二十分鐘照報() {
    use crate::bridge::usage_totals::{set_published_for_test, WindowRow};
    let mut h = desk(true).await;
    let data = tempfile::tempdir().unwrap();
    h.core.cfg.data_dir = Some(data.path().to_path_buf());
    let sid = "sess-rest-8823".to_string();
    put_session_with_id(h.sessions.path(), 5000, "小幫手", &sid);
    let row = |n: u64| WindowRow { session_id: sid.clone(), new_tokens: n, output_tokens: 22, cache_read_tokens: 33, sub_tokens: 4, compact: Some(2), age_s: 0, custom_config: None, compact_none: false };
    set_published_for_test(data.path(), T0, vec![row(11)]);
    h.core.refresh_roster(T0).await;
    h.core.refresh_roster(T0 + 60_000).await;
    h.core.relay.note_roster_kept(Some(true));
    let before = posts(&h).1;
    assert!(h.fr.st.lock().unwrap().partner_posts.last().unwrap()["usage"][0]["age_s"].is_u64(), "前提：夥伴同步真的帶了用量");
    for i in 2..12u64 {
        let at = T0 + i * 60_000;
        set_published_for_test(data.path(), at - 5_000 * (i % 6), vec![row(11)]);
        h.core.refresh_roster(at).await;
    }
    assert_eq!(posts(&h).1, before, "用量數字沒變，只差幾秒前讀的：十分鐘都不報");
    set_published_for_test(data.path(), T0 + 12 * 60_000, vec![row(12)]);
    h.core.refresh_roster(T0 + 12 * 60_000).await;
    assert_eq!(posts(&h).1, before + 1, "用量數字變了照報");
    assert!(crate::bridge::core::USAGE_REST_MAX < std::time::Duration::from_secs(30 * 60), "帶用量最久靜的時間要短於別台標成舊資料的三十分鐘");
    let at = tokio::time::Instant::now();
    let sent = ("{}".to_string(), at);
    assert!(crate::bridge::core::resting_within(Some(&sent), "{}", crate::bridge::core::USAGE_REST_MAX));
    let (print, most) = crate::bridge::core::partner_print(&json!({ "windows": [], "usage": [{ "age_s": 5, "new_tokens": 1 }] }));
    assert_eq!((serde_json::from_str::<Value>(&print).unwrap(), most), (json!({ "windows": [], "usage": [{ "new_tokens": 1 }] }), crate::bridge::core::USAGE_REST_MAX), "比對不算幾秒前讀的，帶用量最多靜二十分鐘");
    assert_eq!(crate::bridge::core::partner_print(&json!({ "windows": [] })).1, crate::bridge::core::ROSTER_REST_MAX, "沒帶用量照一小時");
}

#[tokio::test]
async fn _8823_名單上傳失敗後內容變回原樣_照樣重報_失敗的橫幅收得掉() {
    let mut h = desk(true).await;
    h.core.refresh_roster(T0).await;
    h.core.refresh_roster(T0 + 60_000).await;
    h.core.relay.note_roster_kept(Some(true));
    h.fr.st.lock().unwrap().roster_fail_n = 1000;
    put_session(h.sessions.path(), 5001, "新來的", "idle", 200);
    for i in 2..9u64 {
        h.core.refresh_roster(T0 + i * 60_000).await;
    }
    let health = h.core.roster_health();
    assert!(health.failing(), "前提：名單報不上去，橫幅出來");
    h.fr.st.lock().unwrap().roster_fail_n = 0;
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    let n = posts(&h).0;
    h.core.refresh_roster(T0 + 10 * 60_000).await;
    assert_eq!(posts(&h).0, n + 1, "內容變回失敗前那份也要重報，後台可能停在錯的內容");
    assert!(!health.failing(), "後台好了，橫幅要收");
}

#[tokio::test]
async fn _8823_夥伴同步失敗後內容變回原樣_照樣重報() {
    let mut h = desk(true).await;
    h.core.refresh_roster(T0).await;
    h.core.refresh_roster(T0 + 60_000).await;
    h.core.relay.note_roster_kept(Some(true));
    let n = posts(&h).1;
    h.fr.st.lock().unwrap().partner_fail = true;
    put_session_with_id(h.sessions.path(), 5000, "小幫手", "sess-other-8823");
    h.core.refresh_roster(T0 + 2 * 60_000).await;
    assert_eq!(posts(&h).1, n + 1, "內容變了照報（這次後台沒收）");
    h.fr.st.lock().unwrap().partner_fail = false;
    put_session(h.sessions.path(), 5000, "小幫手", "idle", 100);
    h.core.refresh_roster(T0 + 3 * 60_000).await;
    assert_eq!(posts(&h).1, n + 2, "失敗後內容變回原樣也要重報");
}

#[tokio::test]
async fn _8823_在線那道擋關著_補漏不帶名單名字() {
    let mut h = desk(false).await;
    h.core.refresh_roster(T0).await;
    assert!(h.core.relay.roster_names().is_some(), "前提：名單報過");
    assert!(h.core.relay.resume_asking("resume", Some(json!({}))).unwrap().get("roster_names").is_none(), "名單不會休息，帶了只會讓補漏逾時不能改走另一條重送");
}

#[tokio::test(start_paused = true)]
async fn _8823_後台說名單沒變_超過二十分鐘沒再聽到_名單照每分鐘報() {
    let relay = Relay::new("http://127.0.0.1:9".into(), "k".into(), "T".into(), "T-ASN".into()).with_presence_live();
    relay.live_for_test(600_000);
    relay.link.polls.set(Health::Well, || true);
    relay.link.polls.caught(true);
    relay.note_roster_kept(Some(true));
    assert!(relay.roster_may_rest(), "前提：剛聽到");
    tokio::time::advance(crate::poll_pace::RESUME_EVERY * 2 - std::time::Duration::from_secs(1)).await;
    assert!(relay.roster_may_rest());
    tokio::time::advance(std::time::Duration::from_secs(1)).await;
    assert!(!relay.roster_may_rest(), "兩次補漏都沒再聽到就不靜");
}
