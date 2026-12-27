use super::*;

const NOW: u64 = 1_000_000;
pub(crate) static USER_OFF_TEST: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn offer(key: &str, hash: &str) -> (String, String) {
    (key.to_string(), hash.to_string())
}

fn create(key: &str, hash: &str) -> Action {
    Action::Create { name: key.into(), hash: hash.into(), quiet: false }
}

#[test]
fn 能力只經一個出口送_一個來源一個名字() {
    let setup = include_str!("../lib/term_cmds.rs").replace("\r\n", "\n");
    assert_eq!(setup.matches("set_caps_source(").count(), 2);
    assert!(setup.contains("set_caps_source(perm_remote::ASK_SHOW_CAP, std::sync::Arc::new(perm_remote::show_caps))"));
    assert!(setup.contains("set_caps_source(perm_remote::ASK_SERVE_CAP, std::sync::Arc::new(perm_remote::serve_caps))"));
    let me = crate::settings::src_scan::prod_source(include_str!("perm_remote.rs"));
    assert_eq!(me.matches("set_caps_source(").count(), 0, "這個檔只提供來源，不自己註冊");
}

#[test]
fn 能力名稱與後台三處一致() {
    let edge = include_str!("../../../../supabase/functions/_shared/asn_presence.ts");
    let migration = include_str!("../../../../supabase/migrations/20261215080000_perm_req_window_ask.sql");
    let line = edge.lines().find(|l| l.contains("export const CAPS_KEYS")).expect("後台的能力名單");
    assert!(line.contains(&format!("\"{ASK_SERVE_CAP}\"")), "{line}");
    assert!(migration.contains(&format!("'{ASK_SERVE_CAP}'")));
    assert!(migration.matches(&format!("relay.node_cap_fresh(p_node, '{ASK_SERVE_CAP}')")).count() == 1, "建請求那台要有這個能力");
    assert!(ASK_SERVE_VERSION >= 1 && ASK_SERVE_VERSION <= 99, "後台只收 1 到 99 的整數");
    assert!(line.contains(&format!("\"{ASK_SHOW_CAP}\"")), "{line}");
    assert!(migration.contains(&format!("'{ASK_SHOW_CAP}'")));
    assert!(ASK_SHOW_VERSION >= 1 && ASK_SHOW_VERSION <= 99, "後台只收 1 到 99 的整數");
}

#[test]
fn 能力來源_開著帶_關著不帶_合起來只有一個物件() {
    let _g = USER_OFF_TEST.lock().unwrap_or_else(|e| e.into_inner());
    assert_eq!(serve_caps().unwrap(), serde_json::json!({ "ask_serve": 1 }));
    assert_eq!(show_caps().unwrap(), serde_json::json!({ "ask_show": 2 }));
    assert_eq!(crate::relay::merge_caps([serve_caps(), show_caps()]), Some(serde_json::json!({ "ask_serve": 1, "ask_show": 2 })));
    let login = Some(serde_json::json!({ "login_phone": 2 }));
    assert_eq!(crate::relay::merge_caps([login.clone(), serve_caps()]), Some(serde_json::json!({ "login_phone": 2, "ask_serve": 1 })));
    assert_eq!(crate::relay::merge_caps([None, serve_caps()]), Some(serde_json::json!({ "ask_serve": 1 })));
    assert_eq!(crate::relay::merge_caps([login, None]), Some(serde_json::json!({ "login_phone": 2 })));
    assert_eq!(crate::relay::merge_caps([None, None]), None);
    set_user_off(true);
    let off = serve_caps();
    set_user_off(false);
    assert_eq!(off, None, "使用者關了「權限框傳到其他設備」就不報能力，後台不會把請求派給這台");
    assert!(serve_caps().is_some());
}

#[test]
fn 種類只有兩種_視窗與登入() {
    assert_eq!(ask_kind(false, false), None);
    assert_eq!(ask_kind(true, false), Some("window"));
    assert_eq!(ask_kind(false, true), Some("login"));
    assert_eq!(ask_kind(true, true), Some("login"));
}

#[test]
fn 失敗原因碼只取最後的小寫詞_其餘一律是_error() {
    for (e, code) in [
        ("perm_req_create HTTP 409 no_viewer", "no_viewer"),
        ("perm_req_create HTTP 409 unsupported", "unsupported"),
        ("perm_req_create HTTP 409 busy", "busy"),
        ("perm_req_create HTTP 429 rate_limited", "rate_limited"),
        ("perm_req_create HTTP 404 not_found", "not_found"),
        ("perm_req_create HTTP 500", "error"),
        ("perm_req_create 連線失敗：timed out", "error"),
        ("perm_req_create HTTP 400 https://claude.ai/oauth/authorize?code=abc", "error"),
        ("", "error"),
    ] {
        assert_eq!(fail_code(e), code, "{e}");
    }
}

const LAUNCH: &str = "0a1b2c3d-1111-4222-8333-444455556666";

fn row(n: Option<u64>, hash: &str, launch: Option<&str>) -> serde_json::Value {
    let mut r = serde_json::json!({ "id": "r1", "window_name": "小乙", "partner_id": null, "body_hash": hash });
    if let Some(n) = n {
        r["choice_n"] = n.into();
    }
    if let Some(l) = launch {
        r["launch_id"] = l.into();
    }
    r
}

#[test]
fn 領到決定_視窗那條對開窗編號_夥伴那條照舊() {
    let here = |n: &str| (n == "小乙").then(|| LAUNCH.to_string());
    assert_eq!(plan_taken("win:小乙", "h1", &row(Some(2), "h1", Some(LAUNCH)), &here), Ok(Taken::Window { name: "小乙".into(), hash: "h1".into(), n: 2 }));
    assert_eq!(plan_taken("win:小乙", "h1", &row(Some(2), "h1", None), &here), Ok(Taken::Window { name: "小乙".into(), hash: "h1".into(), n: 2 }), "舊後台沒回開窗編號：只靠雜湊");
    let other = "ffeeddcc-9999-4888-8777-666655554444";
    assert_eq!(plan_taken("win:小乙", "h1", &row(Some(2), "h1", Some(other)), &here), Err(NOT_THE_SAME_WINDOW_TEXT), "同名的新視窗不是當初問的那一扇");
    assert_eq!(plan_taken("win:小乙", "h1", &row(Some(2), "h1", Some(LAUNCH)), &|_| None), Err(NOT_THE_SAME_WINDOW_TEXT), "電腦已經不記得這扇視窗");
    assert_eq!(plan_taken("win:小乙", "h1", &row(Some(2), "h2", Some(LAUNCH)), &here), Err(CHANGED_TEXT));
    assert_eq!(plan_taken("win:小乙", "h1", &row(None, "h1", Some(LAUNCH)), &here), Err(NO_CHOICE_TEXT));
    assert_eq!(plan_taken("win:小乙", "h1", &row(Some(99_999_999_999), "h1", Some(LAUNCH)), &here), Err(NO_CHOICE_TEXT));
    let p = "p_00000000000000000007";
    assert!(matches!(plan_taken(p, "h1", &row(Some(1), "h1", None), &here), Ok(Taken::Partner { n: 1, .. })));
    assert_eq!(plan_taken("不是代號", "h1", &row(Some(1), "h1", None), &here), Err(GONE_TEXT));
    assert!(matches!(plan_taken(p, "h1", &row(Some(1), "h1", Some("隨便")), &|_| None), Ok(Taken::Partner { .. })), "夥伴那條不看開窗編號");
}

#[test]
fn 視窗的鍵不會和夥伴代號撞() {
    assert_eq!(window_key("小乙"), "win:小乙");
    assert!(!"p_00000000000000000007".starts_with(WINDOW_KEY));
    let mut t = Tracker::default();
    let both = [offer("p_00000000000000000007", "h1"), offer(&window_key("p_00000000000000000007"), "h1")];
    assert_eq!(t.plan(&both, NOW).len(), 2, "同名的視窗與夥伴各算各的");
}

#[test]
fn 建立失敗只在原因換了才說一次_並隔一分鐘再試() {
    let mut t = Tracker::default();
    let o = [offer(&window_key("甲"), "h1")];
    t.plan(&o, NOW);
    assert!(t.create_failed(&window_key("甲"), NOW, "no_viewer"), "第一次要記");
    assert!(!t.create_failed(&window_key("甲"), NOW + RETRY_MS, "no_viewer"), "同一個原因不再重複記");
    assert!(t.create_failed(&window_key("甲"), NOW + 2 * RETRY_MS, "unsupported"), "換了原因要記");
    assert!(!t.create_failed("沒有這個鍵", NOW, "busy"));
    t.created(&window_key("甲"), "r1", NOW);
    t.plan(&[], NOW + 1);
    assert!(t.create_failed(&window_key("甲"), NOW, "unsupported"), "建成之後再失敗是新的一次");
}

#[test]
fn 後台說到期了_框還在就馬上重發_不用等滿十分鐘() {
    let mut t = Tracker::default();
    let o = [offer(&window_key("甲"), "h1")];
    t.plan(&o, NOW);
    t.created(&window_key("甲"), "r1", NOW);
    assert_eq!(t.plan(&o, NOW + 3000), vec![]);
    assert_eq!(t.closed("別的"), None);
    assert_eq!(t.closed("r1"), Some(window_key("甲")));
    assert_eq!(t.closed("r1"), None, "同一筆只處理一次");
    assert!(!t.has_active());
    assert_eq!(t.plan(&o, NOW + 6000), vec![create(&window_key("甲"), "h1")]);
}

#[test]
fn 到期重發_會推播的仍然最多六次() {
    let mut t = Tracker::default();
    let o = [offer(&window_key("甲"), "h1")];
    for i in 0..MAX_SENDS {
        assert_eq!(t.plan(&o, NOW + u64::from(i)), vec![create(&window_key("甲"), "h1")]);
        t.created(&window_key("甲"), &format!("r{i}"), NOW + u64::from(i));
        assert!(t.closed(&format!("r{i}")).is_some());
    }
    assert_eq!(t.plan(&o, NOW + 100), vec![Action::Create { name: window_key("甲"), hash: "h1".into(), quiet: true }]);
}


#[test]
fn 輪詢本體只有一份_視窗版只是呼叫它() {
    let setup = include_str!("../lib/term_cmds.rs").replace("\r\n", "\n");
    assert!(setup.contains("perm_remote::run_poller("));
    assert!(!setup.contains("perm_remote::Tracker"), "迴圈本體在 perm_remote，這裡不另寫一份");
    assert!(!setup.contains("perm_req_take"));
    let me = crate::settings::src_scan::prod_source(include_str!("perm_remote.rs"));
    assert_eq!(me.matches("pub async fn run_poller(").count(), 1);
    assert_eq!(me.matches("kept::Kept::load(").count(), 1);
}

#[test]
fn 提示的記錄與發布只有一份_讀畫面的監看都經過它() {
    let watch = include_str!("../launch/term/watch.rs").replace("\r\n", "\n");
    assert!(watch.contains("super::notices::record_notice("));
    assert!(watch.contains("super::notices::publish_notices("));
    assert!(watch.contains("super::notices::clear_published("));
    assert!(!watch.contains("PARTNER_NOTICES.lock()"), "監看迴圈不直接寫提示表");
    assert!(!watch.contains("UNKNOWN_MENUS.lock()"));
    let notices = include_str!("../launch/term/notices.rs");
    assert_eq!(notices.matches("PARTNER_NOTICES.lock()").count(), 3, "只有發布、清除、讀取三處碰提示表");
}

#[test]
fn 無頭版也接上選項框傳到手機_登記能力_叫醒鈴_輪詢_監看都在() {
    let head = crate::settings::src_scan::prod_source(include_str!("../headless.rs"));
    assert_eq!(head.matches("set_caps_source(crate::perm_remote::ASK_SERVE_CAP, Arc::new(crate::perm_remote::serve_caps))").count(), 1);
    assert!(head.contains("perm_remote::run_poller("));
    assert!(head.contains("cfg.perm_wake = perm_wake_for(&o);") && head.contains("perm_wake.and_then(|wake| start_perm("));
    assert!(!head.contains("ASK_SHOW_CAP"), "看的那一端不是無視窗版");
    let watch = include_str!("../launch/term/account_watch.rs");
    assert!(watch.contains("super::notices::record_notice(") && watch.contains("super::notices::publish_notices(") && watch.contains("super::notices::clear_published("));
    let run = include_str!("../bridge/mod/start_run.rs");
    assert!(run.contains("crate::bell::wake_perm(ring, p)"));
}

#[test]
fn 無視窗版的開關每輪重讀_啟動時先照設定關一次_要在第一次回報能力之前() {
    let head = crate::settings::src_scan::prod_source(include_str!("../headless.rs"));
    assert!(head.contains("set_user_off(perm_off(&dir))"));
    let init = head.find("init_perm_switch(perm_wake.is_some(), &work_dir)").expect("啟動時要先照設定決定開關");
    let presence = head.find("let presence = spawn_presence(&relay, agent, &work_dir)").unwrap();
    assert!(init < presence, "回報能力之前就要先照設定關好，免得剛開機那一分鐘誤報 ask_serve");
}

#[test]
fn _2863_選項框傳到手機的開關_遠端管理開且沒關選項框才開_四種組合() {
    let d = tempfile::tempdir().unwrap();
    for (manage, perm_off_set, expect_off) in [(true, false, false), (true, true, true), (false, false, true), (false, true, true)] {
        crate::settings::account_security::put(d.path(), "remote_launch", manage).unwrap();
        crate::settings::account_security::put(d.path(), "perm_phone", !perm_off_set).unwrap();
        assert_eq!(crate::headless::perm_off(d.path()), expect_off, "遠端管理 {manage}、選項框關閉 {perm_off_set}");
    }
}

#[test]
fn 建成過詢問卡的才算問過_換框或框不見就不算() {
    let mut t = Tracker::default();
    t.plan(&[offer("甲", "h1"), offer("乙", "h1")], NOW);
    assert!(t.asked_keys().is_empty(), "還沒建成");
    t.created("甲", "r1", NOW);
    assert!(t.create_failed("乙", NOW, "error"));
    assert_eq!(t.asked_keys(), vec!["甲".to_string()], "建失敗的不算");
    t.plan(&[offer("甲", "h2")], NOW + 3000);
    assert_eq!(t.asked_keys(), vec!["甲".to_string()], "換框還在過渡，舊的照算");
    t.plan(&[offer("甲", "h2")], NOW + 6000);
    assert!(t.asked_keys().is_empty(), "換定了，新框還沒建成");
    t.created("甲", "r2", NOW + 6000);
    for i in 1..=3 {
        t.plan(&[], NOW + 6000 + i * 3000);
    }
    assert!(t.asked_keys().is_empty(), "框不見撤回後不算");
}

#[test]
fn 守門_每輪掃完都公布問過哪幾位() {
    let src = include_str!("perm_remote.rs").replace("\r\n", "\n");
    let tick = &src[src.find("pub async fn tick(").expect("找不到 tick")..];
    let tick = &tick[..tick.find("\n    }\n").expect("tick 的結尾")];
    assert!(tick.ends_with("publish_asked(tracker.asked_keys());\n        taken"), "卡住提示要看得到這台建過哪幾位的詢問卡");
}

#[cfg(feature = "gui")]
#[tokio::test]
async fn _5059_每輪掃完照這台建成過的詢問卡整份公布_上一輪的不留() {
    let _lock = ASKED_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            publish_asked(Vec::new());
        }
    }
    let _reset = Reset;
    let (made, gone) = ("#5059 這台建成過詢問卡的甲", "#5059 上一輪公布過的乙");
    publish_asked(vec![gone.to_string()]);
    let mut t = Tracker::default();
    t.plan(&[offer(made, "h1")], NOW);
    t.created(made, "r1", NOW);
    let d = tempfile::tempdir().unwrap();
    let terms = std::sync::Arc::new(crate::launch::term::live_for_test(d.path()));
    let relay = crate::relay::Relay::new("http://127.0.0.1:1/relay".into(), "fake-test-key".into(), "T".into(), "T-ASN".into());
    assert!(!super::live::tick(&relay, &terms, d.path(), &mut t, false).await, "這輪不領取");
    assert!(asked(made), "這台建成過詢問卡的要公布，卡住提示才不重複補（框不見要連三輪才撤，這一輪還算）");
    assert!(!asked(gone), "公布是整份換掉，上一輪的不留");
}

#[cfg(term_host)]
#[tokio::test]
async fn _6222_權限回答_門鈴與連線兩條路徑_叫醒後領取_不是這台問的或內容變了都不執行_沒登入不領() {
    use crate::link_run_tests::cmd::{wake_by, Way};
    use crate::view_poll::tests::FakeBackend;
    use std::sync::Arc;
    use std::time::Duration;
    let (mine, stranger) = ("11111111-2222-4333-8444-000000000001", "11111111-2222-4333-8444-000000000002");
    let row = |id: &str, hash: &str| json!({ "id": id, "choice_n": 1, "body_hash": hash });
    for way in Way::BOTH {
        let d = tempfile::tempdir().unwrap();
        let backend = FakeBackend::answering("perm_req_take", vec![vec![row(stranger, &"a".repeat(64)), row(mine, &"b".repeat(64))]]);
        let relay = Arc::new(crate::relay::Relay::new(backend.url.clone(), "k".into(), "W".into(), "W".into()));
        let terms = Arc::new(crate::launch::term::live_for_test(d.path()));
        let wake = Arc::new(tokio::sync::Notify::new());
        let _line = wake_by(way, "perm_req", wake.clone()).await;
        tokio::time::timeout(Duration::from_secs(5), wake.notified()).await.expect("秒級內叫醒");
        let mut tracker = Tracker::default();
        let key = window_key("小乙");
        for _ in 0..5 {
            tracker.plan(&[offer(&key, &"a".repeat(64))], NOW);
        }
        tracker.created(&key, mine, NOW);
        assert!(should_take(tracker.has_active(), 0, TAKE_FALLBACK_SECS, true), "叫醒就領，不等保底");
        assert!(live::take_step(&relay, &terms, d.path(), &mut tracker).await);
        let results = backend.bodies("perm_req_result");
        let told: Vec<_> = results.iter().map(|b| (b["id"].as_str().unwrap(), b["status"].as_str().unwrap(), b["detail"].as_str().unwrap())).collect();
        assert_eq!(told, vec![(stranger, "failed", GONE_TEXT), (mine, "failed", CHANGED_TEXT)], "{way:?}");

        let task = tokio::spawn(run_poller(relay, terms, d.path().to_path_buf(), wake.clone(), || false));
        wake.notify_one();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(backend.count("perm_req_take"), 1, "{way:?}：沒登入不領");
        task.abort();
    }
}

#[test]
fn _8021_新視窗停在同一頁三小時_畫面一直讀_手機的框也一直在() {
    use crate::launch::screen_watch::Schedule;
    let (mut schedule, mut t) = (Schedule::default(), Tracker::default());
    let key = window_key("甲");
    let mut asked = 0;
    for at in (0..3 * 3_600_000).step_by(TICK_SECS as usize * 1000).map(|ms| NOW + ms) {
        let minute = (at - NOW) / 60_000;
        assert!(schedule.early("w0", at, &["w0"]), "第 {minute} 分鐘還在讀畫面");
        schedule.note_asking("w0", Some("trust"), at);
        for action in t.plan(&[offer(&key, "h1")], at) {
            let quiet = asked >= 6;
            assert_eq!(action, Action::Create { name: key.clone(), hash: "h1".into(), quiet }, "第 {minute} 分鐘");
            asked += 1;
            t.asked(&key, &format!("r{asked}"), at, quiet.then_some(true));
        }
        assert!(t.has_active(), "第 {minute} 分鐘手機的框還按得到");
    }
    assert_eq!(asked, 18, "十分鐘一筆，不多發；第七筆起不響");
    assert_eq!(t.take("r18"), Some((key.clone(), "h1".to_string())));
    assert_eq!(t.plan(&[offer(&key, "h1")], NOW + 4 * 3_600_000), vec![], "按過的同一個框不再發");
}
