//! 背景取切換指令（asn#2723）。待辦表是全域的：會呼叫 inbox() 的測試用 SERIAL 排隊，指令編號各自不同。
use super::tests::{creds, fake_server, switch_to_home, two_accounts};
use super::*;

static SERIAL: Mutex<()> = Mutex::new(());

fn switch_in(home: &Path) -> impl Fn(&str) -> Switch {
    let home = home.to_path_buf();
    move |_: &str| -> Switch { Box::new(switch_to_home(&home)) }
}

fn relay_of(rows: Vec<Value>) -> (Relay, std::sync::Arc<Mutex<Vec<String>>>) {
    let (url, seen) = fake_server(rows);
    (Relay::new(url, "k".into(), "W".into(), "W-ASN".into()), seen)
}

fn row(id: &str, signed: bool) -> Value {
    json!({ "id": id, "requested_by": "P", "vendor": "claude", "email": "b@x.test", "signed": signed })
}

fn asked(id: &str) -> Option<Pending> {
    inbox().ask.into_iter().find(|p| p.id == id)
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 沒有畫面也照樣切_免確認的當場切好_畫面之後讀到一次() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const ID: &str = "27230001-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (relay, seen) = relay_of(vec![row(ID, true)]);
    let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    assert_eq!((took.ask.len(), took.switched), (0, 1));
    assert!(creds(home.path()).contains("FAKE-B"), "沒有任何畫面讀過就已經切好");
    assert!(seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(ID) && r.contains(r#""status":"ok""#)));
    let done: Vec<Switched> = inbox().done.into_iter().filter(|d| d.id == ID).collect();
    assert_eq!(done, vec![Switched { id: ID.into(), email: "b@x.test".into(), requested_by: "P".into(), vendor: "claude".into(), error: String::new() }]);
    assert!(inbox().done.iter().all(|d| d.id != ID), "只給一次");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 要確認的掛著不切_畫面讀過就不放棄_按同意才切() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const ID: &str = "27230002-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (relay, _seen) = relay_of(vec![row(ID, false)]);
    let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    assert_eq!((took.ask.as_slice(), took.switched), ([ID.to_string()].as_slice(), 0));
    assert!(creds(home.path()).contains("FAKE-A"));
    assert_eq!(asked(ID), Some(Pending { id: ID.into(), email: "b@x.test".into(), requested_by: "P".into(), needs_confirm: true, vendor: "claude".into() }));
    assert!(!give_up_unread(&relay, data.path(), ID).await, "畫面讀過了");
    assert!(asked(ID).is_some(), "還沒處理就一直讀得到（畫面重載之後也跳得出來）");
    apply_with(&relay, data.path(), ID.into(), true, switch_to_home(home.path())).await.unwrap();
    assert!(creds(home.path()).contains("FAKE-B"));
    assert!(asked(ID).is_none());
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 沒有畫面來讀_放棄並回報原因_之後按同意也不切() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const ID: &str = "27230003-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (relay, seen) = relay_of(vec![row(ID, false)]);
    take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    assert!(give_up_unread(&relay, data.path(), ID).await);
    assert!(seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(ID) && r.contains(r#""status":"failed""#) && r.contains(NO_WINDOW)));
    assert!(!give_up_unread(&relay, data.path(), ID).await, "只放棄一次");
    assert!(asked(ID).is_none(), "放棄的不再跳框");
    assert!(apply_with(&relay, data.path(), ID.into(), true, switch_to_home(home.path())).await.is_err());
    assert!(creds(home.path()).contains("FAKE-A"));
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 設定暫時讀不到_簽章的也要在這台確認_不能直接切() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let (first, second) = ("27230006-2222-3333-4444-555555555555", "27230007-2222-3333-4444-555555555555");
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    std::fs::create_dir(prefs_path(data.path())).unwrap();   // 用同名資料夾擋住讀取
    let (relay, _seen) = relay_of(vec![row(first, true), row(second, true)]);
    let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    assert_eq!((took.ask.as_slice(), took.switched), ([first.to_string()].as_slice(), 0));
    assert!(apply_with(&relay, data.path(), first.into(), false, switch_to_home(home.path())).await.is_err(), "沒按確認不算數");
    assert!(creds(home.path()).contains("FAKE-A"));
    take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    apply_with(&relay, data.path(), second.into(), true, switch_to_home(home.path())).await.unwrap();
    assert!(creds(home.path()).contains("FAKE-B"), "本人按了同意照樣切");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 設定隔離後還沒重存_別台的切換一律拒絕_在這台重新打開才恢復() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    // 兩種起點：設定檔內容是壞的；只有副本、沒有設定檔
    let broken = |dir: &Path| std::fs::write(prefs_path(dir), "{壞掉").unwrap();
    let leftover = |dir: &Path| std::fs::write(dir.join("acct-prefs.json.bad-000000000000001-000000"), "{壞掉").unwrap();
    let cases: [(&dyn Fn(&Path), &str, &str); 2] = [
        (&broken, "27230004-2222-3333-4444-555555555555", "27230005-2222-3333-4444-555555555555"),
        (&leftover, "27230008-2222-3333-4444-555555555555", "27230009-2222-3333-4444-555555555555"),
    ];
    for (spoil, first, second) in cases {
        let home = two_accounts();
        let data = tempfile::tempdir().unwrap();
        spoil(data.path());
        let (relay, seen) = relay_of(vec![row(first, true), row(second, true)]);
        let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
        assert_eq!((took.ask.len(), took.switched), (0, 0), "{first}");
        assert!(!allow_switch(data.path()), "勾框也顯示沒勾");
        assert!(seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(first) && r.contains(r#""status":"denied""#) && r.contains(NOT_ALLOWED)));
        assert!(creds(home.path()).contains("FAKE-A"), "{first}");
        set_allow_switch(data.path(), true).unwrap();
        assert!(allow_switch(data.path()), "在這台重新打開就恢復");
        let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
        assert_eq!(took.switched, 1, "{second}");
        assert!(creds(home.path()).contains("FAKE-B"));
    }
}

// ---- 取指令迴圈的一輪（電腦版與之後的無視窗版共用同一份，#3166）----
type Calls = std::sync::Arc<Mutex<Vec<String>>>;

fn recorders() -> (Calls, Calls, impl Fn(String) + Send + Sync, impl Fn() + Send + Sync) {
    let (logs, notes): (Calls, Calls) = Default::default();
    let (l2, n2) = (logs.clone(), notes.clone());
    (logs, notes, move |s: String| l2.lock().unwrap().push(s), move || n2.lock().unwrap().push("通知畫面".into()))
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 一輪_簽章的當場切好並通知畫面_不記失敗() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const ID: &str = "31660001-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (relay, seen) = relay_of(vec![row(ID, true)]);
    let (logs, notes, log, notify) = recorders();
    let last = Mutex::new(String::new());
    incoming_round(&std::sync::Arc::new(relay), data.path(), switch_in(home.path()), AskPolicy { wait: Duration::from_millis(20), reason: NO_WINDOW }, &last, &log, &notify, &|| true).await.unwrap();
    assert!(creds(home.path()).contains("FAKE-B"));
    assert_eq!(notes.lock().unwrap().len(), 1);
    assert!(logs.lock().unwrap().is_empty());
    assert!(seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(ID) && r.contains(r#""status":"ok""#)));
    inbox();
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 一輪_要確認的通知畫面_等太久沒人讀就放棄並回報原因() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const ID: &str = "31660002-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (relay, seen) = relay_of(vec![row(ID, false)]);
    let (_logs, notes, log, notify) = recorders();
    let last = Mutex::new(String::new());
    incoming_round(&std::sync::Arc::new(relay), data.path(), switch_in(home.path()), AskPolicy { wait: Duration::from_millis(50), reason: NO_WINDOW }, &last, &log, &notify, &|| true).await.unwrap();
    assert_eq!(notes.lock().unwrap().len(), 1, "有要確認的就叫畫面來讀");
    assert!(creds(home.path()).contains("FAKE-A"), "沒確認不切");
    for _ in 0..100 {
        if seen.lock().unwrap().iter().any(|r| r.contains(ID) && r.contains(NO_WINDOW)) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(ID) && r.contains(r#""status":"failed""#) && r.contains(NO_WINDOW)), "沒人讀就回報失敗");
    assert!(asked(ID).is_none());
}

#[tokio::test]
async fn 一輪_取不到_同一個原因只記一次_沒東西不通知() {
    let data = tempfile::tempdir().unwrap();
    let relay = std::sync::Arc::new(Relay::new("http://127.0.0.1:1/relay".into(), "k".into(), "W".into(), "W-ASN".into()));
    let (logs, notes, log, notify) = recorders();
    let last = Mutex::new(String::new());
    for _ in 0..2 {
        assert!(incoming_round(&relay, data.path(), local_switch_of, AskPolicy { wait: Duration::from_millis(20), reason: NO_WINDOW }, &last, &log, &notify, &|| true).await.is_err());
    }
    let logs = logs.lock().unwrap();
    assert_eq!(logs.len(), 1, "{logs:?}");
    assert!(logs[0].starts_with("取別台的切換指令失敗："), "{}", logs[0]);
    assert!(notes.lock().unwrap().is_empty());
}

// ---- 無視窗版（沒有畫面）：簽章免確認的照常切，要確認的當場回報失敗、不自動放行（#3166）----
#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 無視窗_簽章的照常切_沒簽章的當場回報不能確認_不切() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const SIGNED: &str = "31660011-2222-3333-4444-555555555555";
    const UNSIGNED: &str = "31660012-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (relay, seen) = relay_of(vec![row(UNSIGNED, false), row(SIGNED, true)]);
    let relay = std::sync::Arc::new(relay);
    let (_logs, _notes, log, notify) = recorders();
    let last = Mutex::new(String::new());
    incoming_round(&relay, data.path(), switch_in(home.path()), ASK_NO_SCREEN, &last, &log, &notify, &|| true).await.unwrap();
    for _ in 0..100 {
        if seen.lock().unwrap().iter().any(|r| r.contains(UNSIGNED) && r.contains(HEADLESS_NO_CONFIRM)) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(creds(home.path()).contains("FAKE-A"), "要確認的不能自動放行");
    assert!(seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(UNSIGNED) && r.contains(r#""status":"failed""#) && r.contains(HEADLESS_NO_CONFIRM)));
    assert!(asked(UNSIGNED).is_none() && apply_with(&relay, data.path(), UNSIGNED.into(), true, switch_to_home(home.path())).await.is_err(), "放棄之後沒有人能再憑編號套用");
    incoming_round(&relay, data.path(), switch_in(home.path()), ASK_NO_SCREEN, &last, &log, &notify, &|| true).await.unwrap();
    assert!(creds(home.path()).contains("FAKE-B"), "本人簽章的照常切");
    assert!(seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(SIGNED) && r.contains(r#""status":"ok""#)));
    assert!(HEADLESS_NO_CONFIRM.contains("沒有畫面") && HEADLESS_NO_CONFIRM.contains("確認"), "白話");
    inbox();
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 無視窗_3211_簽章的超過一小時上限_回報的原因是切太多次_不是沒有畫面() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const OVER: &str = "32110001-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let now = crate::heartbeat::now_ms();
    for _ in 0..AUTO_MAX_PER_HOUR {
        auto_record(data.path(), now);
    }
    let (relay, seen) = relay_of(vec![row(OVER, true)]);
    let relay = std::sync::Arc::new(relay);
    let (_logs, _notes, log, notify) = recorders();
    let last = Mutex::new(String::new());
    incoming_round(&relay, data.path(), switch_in(home.path()), ASK_NO_SCREEN, &last, &log, &notify, &|| true).await.unwrap();
    for _ in 0..100 {
        if seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(OVER)) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(creds(home.path()).contains("FAKE-A"), "超過上限不切");
    let sent = seen.lock().unwrap().iter().filter(|r| r.contains("acct_switch_result") && r.contains(OVER)).cloned().collect::<Vec<_>>();
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert!(sent[0].contains(r#""status":"failed""#) && sent[0].contains(RATE_LIMITED) && !sent[0].contains(HEADLESS_NO_CONFIRM), "{sent:?}");
    inbox();
}

#[tokio::test]
async fn 無視窗_這台沒有允許切換帳號時_簽章的也拒絕() {
    const ID: &str = "31660013-2222-3333-4444-555555555555";
    let data = tempfile::tempdir().unwrap();
    set_allow_switch(data.path(), false).unwrap();
    let (relay, seen) = relay_of(vec![row(ID, true)]);
    let (_logs, notes, log, notify) = recorders();
    let last = Mutex::new(String::new());
    incoming_round(&std::sync::Arc::new(relay), data.path(), local_switch_of, ASK_NO_SCREEN, &last, &log, &notify, &|| true).await.unwrap();
    assert!(seen.lock().unwrap().iter().any(|r| r.contains("acct_switch_result") && r.contains(ID) && r.contains(r#""status":"denied""#) && r.contains(NOT_ALLOWED)));
    assert!(notes.lock().unwrap().is_empty());
}

#[tokio::test]
async fn 一輪_失敗_恢復_又失敗_各記一行_恢復那輪不記空行() {
    let data = tempfile::tempdir().unwrap();
    let down = std::sync::Arc::new(Relay::new("http://127.0.0.1:1/relay".into(), "k".into(), "W".into(), "W-ASN".into()));
    let (relay, _seen) = relay_of(vec![]);
    let up = std::sync::Arc::new(relay);
    let (logs, _notes, log, notify) = recorders();
    let last = Mutex::new(String::new());
    let ask = AskPolicy { wait: Duration::from_millis(20), reason: NO_WINDOW };
    assert!(incoming_round(&down, data.path(), local_switch_of, ask, &last, &log, &notify, &|| true).await.is_err());
    assert!(incoming_round(&up, data.path(), local_switch_of, ask, &last, &log, &notify, &|| true).await.is_ok());
    assert!(incoming_round(&down, data.path(), local_switch_of, ask, &last, &log, &notify, &|| true).await.is_err());
    let logs = logs.lock().unwrap();
    assert_eq!(logs.len(), 2, "{logs:?}");
    assert!(logs.iter().all(|l| l.starts_with("取別台的切換指令失敗：") && l.len() > "取別台的切換指令失敗：".len()), "沒有空原因的行：{logs:?}");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn 這一輪不取時_不碰網路_不切_打開後下一輪就切() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const ID: &str = "31660021-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (relay, seen) = relay_of(vec![row(ID, true)]);
    let relay = std::sync::Arc::new(relay);
    let (_logs, _notes, log, notify) = recorders();
    let last = Mutex::new(String::new());
    let on = std::sync::atomic::AtomicBool::new(false);
    let gate = || on.load(std::sync::atomic::Ordering::SeqCst);
    incoming_round(&relay, data.path(), switch_in(home.path()), ASK_NO_SCREEN, &last, &log, &notify, &gate).await.unwrap();
    assert!(seen.lock().unwrap().is_empty(), "關著不進任何網路：{:?}", seen.lock().unwrap());
    assert!(creds(home.path()).contains("FAKE-A"));
    on.store(true, std::sync::atomic::Ordering::SeqCst);
    incoming_round(&relay, data.path(), switch_in(home.path()), ASK_NO_SCREEN, &last, &log, &notify, &gate).await.unwrap();
    assert!(creds(home.path()).contains("FAKE-B"), "打開後下一輪就切（待辦沒有被關著的那輪吃掉）");
    inbox();
}

#[cfg(term_host)]
#[allow(clippy::await_holding_lock)]
#[tokio::test]
async fn _6223_帳號切換_連線叫醒秒級收到_斷線照輪詢_沒確認的不切_總開關關著整輪不取() {
    use crate::link_run_tests::cmd::{command, Way, ACCT_WAKE};
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let _turn = ACCT_WAKE.lock().await;
    let data = tempfile::tempdir().unwrap();
    let remote = |on: bool| crate::bridge::update_settings(data.path(), |s| s.allow_remote_launch = on).unwrap();
    remote(true);
    let row = |n: u8| json!({ "id": format!("66666666-6223-4333-8444-00000000000{n}"), "requested_by": "H", "vendor": "claude", "email": "b@x.test" });
    let (url, seen) = fake_server(vec![row(1), row(2), row(3), row(4)]);
    let relay = std::sync::Arc::new(Relay::new(url, "k".into(), "W".into(), "W-ASN".into()));
    let task = tokio::spawn(run_incoming_gated(relay, data.path().to_path_buf(), ASK_NO_SCREEN, |_| {}, || {}, crate::headless_acct::gate_of(data.path().to_path_buf(), |_| {})));
    let of = |action: &str| seen.lock().unwrap().iter().filter(|r| r.starts_with(&format!("POST /relay?action={action}"))).cloned().collect::<Vec<_>>();
    let refused = |want: usize| {
        let of = &of;
        async move {
            let t0 = Instant::now();
            while of("acct_switch_result").len() < want && t0.elapsed() < Duration::from_secs(10) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let results = of("acct_switch_result");
            assert_eq!(results.len(), want);
            assert!(results.iter().all(|r| r.contains(HEADLESS_NO_CONFIRM) && r.contains(r#""status":"failed""#)), "沒有本人簽章、也沒人確認：不切，回報失敗");
        }
    };
    refused(1).await;
    let _link = command(Way::Link, "acct_switch", |ring| crate::bell::wake_acct(ring, &INCOMING_WAKE)).await;
    refused(2).await;
    let wakes = |ring: &crate::bell::Ring| {
        if crate::bell::ring_actions(ring).contains(&crate::bell::BellAction::WakeAcctSwitch) {
            INCOMING_WAKE.notify_one();
        }
    };
    let _bell = command(Way::Bell, "acct_switch", wakes).await;
    refused(3).await;
    remote(false);
    for way in Way::BOTH {
        let _line = command(way, "acct_switch", wakes).await;
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!((of("acct_switch_pending").len(), of("acct_switch_result").len()), (3, 3), "{way:?}：總開關關著整輪不取");
    }
    task.abort();
}

#[tokio::test]
async fn _6208_指令迴圈_放慢後照兩倍間隔_恢復立刻補取_另一個不放慢的迴圈不受影響() {
    use crate::poll_pace::{Health, PollPace};
    use std::sync::atomic::{AtomicUsize, Ordering};
    let pace = PollPace::default();
    let (slowed, plain) = (std::sync::Arc::new(AtomicUsize::new(0)), std::sync::Arc::new(AtomicUsize::new(0)));
    let counting = |n: &std::sync::Arc<AtomicUsize>| {
        let n = n.clone();
        move || {
            n.fetch_add(1, Ordering::SeqCst);
            async { Ok::<(), String>(()) }
        }
    };
    pace.set(Health::Well, || true);
    let (a, b, polls) = (counting(&slowed), counting(&plain), pace.watch());
    let every = Duration::from_millis(400);
    let first = Duration::from_millis(1);
    let tasks = [
        tokio::spawn(async move { report_loop_paced(&tokio::sync::Notify::new(), first, every, polls, a).await }),
        tokio::spawn(async move { report_loop_with(&tokio::sync::Notify::new(), first, every, b).await }),
    ];
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!((slowed.load(Ordering::SeqCst), plain.load(Ordering::SeqCst)), (1, 2));
    pace.set(Health::Lost, || true);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!((slowed.load(Ordering::SeqCst), plain.load(Ordering::SeqCst)), (2, 2), "恢復立刻補取");
    for t in tasks {
        t.abort();
    }
}
