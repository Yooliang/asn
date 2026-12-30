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
    crate::settings::account_security::put(data.path(), "allow_switch", false).unwrap();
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
            async { Ok::<bool, String>(false) }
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

fn row_after(id: &str, signed: bool, taken_sec: u64) -> Value {
    let mut r = row(id, signed);
    r["taken_sec"] = json!(taken_sec);
    r
}

fn results(seen: &Mutex<Vec<String>>, id: &str) -> usize {
    seen.lock().unwrap().iter().filter(|r| r.contains("acct_switch_result") && r.contains(id)).count()
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn _8513_後台再給同一筆_不重複跳框_不重新起算_處理過的不再切() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const ID: &str = "85130001-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (relay, seen) = relay_of(vec![row_after(ID, false, 0), row_after(ID, false, 60), row_after(ID, true, 120), row_after(ID, true, 180)]);
    let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    assert_eq!(took.ask, [ID.to_string()]);
    assert!(seen.lock().unwrap()[0].contains(r#""again":true"#), "跟後台說沒收到的要再給");
    assert!(asked(ID).is_some());
    for _ in 0..2 {
        let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
        assert_eq!((took.ask.len(), took.switched), (0, 0));
    }
    assert!(!give_up_unread(&relay, data.path(), ID).await, "畫面讀過了，再收到一次也不算沒人讀");
    assert!(creds(home.path()).contains("FAKE-A"));
    apply_with(&relay, data.path(), ID.into(), true, switch_to_home(home.path())).await.unwrap();
    let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    assert_eq!((took.ask.len(), took.switched, results(&seen, ID)), (0, 0, 1));
    assert!(asked(ID).is_none());
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn _8513_第一次沒收到的_再給時照樣收下_時間從後台交出去那刻算() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let (fresh, late) = ("85130002-2222-3333-4444-555555555555", "85130003-2222-3333-4444-555555555555");
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let (relay, _seen) = relay_of(vec![row_after(late, true, ENTRY_TTL.as_secs()), row_after(fresh, false, ENTRY_TTL.as_secs() - 40)]);
    let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    assert_eq!((took.ask.len(), took.switched), (0, 0), "快作廢的不收");
    assert!(creds(home.path()).contains("FAKE-A"));
    take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    let left = inbox().ask_left_ms.unwrap();
    assert!((30_000..=40_000).contains(&left), "{left}");
    decline(&relay, data.path(), fresh.into()).await.unwrap();
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn _8513_過了期限才按同意_不切_框也收掉_電腦睡著的時間也算() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let over = ENTRY_TTL + Duration::from_secs(1);
    for (id, asleep) in [("85130004-2222-3333-4444-555555555555", false), ("85130005-2222-3333-4444-555555555555", true)] {
        let home = two_accounts();
        let data = tempfile::tempdir().unwrap();
        let (relay, seen) = relay_of(vec![row(id, false)]);
        take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
        assert!(asked(id).is_some());
        if asleep {
            *SEEN.lock().unwrap().as_mut().unwrap().get_mut(id).unwrap() -= over.as_millis() as u64;
        } else {
            TAKEN.lock().unwrap().as_mut().unwrap().get_mut(id).unwrap().1 = Instant::now().checked_sub(over).unwrap();
        }
        assert!(asked(id).is_none(), "睡著：{asleep}");
        assert!(apply_with(&relay, data.path(), id.into(), true, switch_to_home(home.path())).await.unwrap_err().contains("過期"));
        assert!(creds(home.path()).contains("FAKE-A"), "睡著：{asleep}");
        assert_eq!(results(&seen, id), 0);
    }
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn _8513_切好了結果還沒送到_重開後再收到同一筆_不再切一次() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const ID: &str = "85130006-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    outbox_push(data.path(), ID, "ok", "", crate::heartbeat::now_ms());
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}/relay", listener.local_addr().unwrap().port());
    std::thread::spawn(move || {
        use std::io::{Read, Write};
        for mut c in listener.incoming().flatten() {
            let mut buf = vec![0u8; 16384];
            let n = c.read(&mut buf).unwrap_or(0);
            let pending = String::from_utf8_lossy(&buf[..n]).contains("acct_switch_pending");
            let (code, body) = if pending { ("200 OK", json!({ "requests": [row_after(ID, true, 30)] }).to_string()) } else { ("500 Error", r#"{"error":"internal"}"#.to_string()) };
            let _ = write!(c, "HTTP/1.1 {code}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
        }
    });
    let relay = Relay::new(url, "k".into(), "W".into(), "W-ASN".into());
    let took = take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    assert_eq!((took.ask.len(), took.switched), (0, 0));
    assert!(creds(home.path()).contains("FAKE-A"));
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn _8513_取走後重開兩次_中間又收到同一筆_剩下的時間接著算() {
    let _g = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    const ID: &str = "85130007-2222-3333-4444-555555555555";
    let home = two_accounts();
    let data = tempfile::tempdir().unwrap();
    let used = ENTRY_TTL.as_secs() - 60;
    let (relay, _seen) = relay_of(vec![row_after(ID, false, used), row_after(ID, false, 0), row_after(ID, false, 0)]);
    let close_to_a_minute = |step: &str| {
        let left = with_taken(|m| m.get(ID).map(|(_, at)| left(ID, *at).as_millis() as u64)).unwrap_or_else(|| panic!("{step}：這一筆不見了"));
        assert!((40_000..=60_000).contains(&left), "{step}：{left}");
    };
    take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
    assert!(asked(ID).is_some());
    close_to_a_minute("剛收到");
    for step in ["第一次重開", "第二次重開"] {
        TAKEN.lock().unwrap().as_mut().unwrap().get_mut(ID).unwrap().1 = Instant::now();
        taken_persist(data.path());
        let mut saved: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(taken_path(data.path())).unwrap()).unwrap();
        saved.retain(|r| r["id"] == ID);
        std::fs::write(taken_path(data.path()), json!(saved).to_string()).unwrap();
        TAKEN.lock().unwrap().as_mut().unwrap().remove(ID);
        SEEN.lock().unwrap().as_mut().unwrap().remove(ID);
        taken_restore(data.path());
        close_to_a_minute(step);
        take_incoming(&relay, data.path(), switch_in(home.path())).await.unwrap();
        close_to_a_minute(step);
    }
    decline(&relay, data.path(), ID.into()).await.unwrap();
}

#[path = "incoming_asks_tests.rs"]
mod asks;
