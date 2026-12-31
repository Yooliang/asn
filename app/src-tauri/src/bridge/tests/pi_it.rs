//! pi 視窗（裝了 ASN 擴充的互動 pi，#135 第二期）接上真的核心：名單 → 收信寫進收件匣 → 已轉交才 ack。
//! 後端是 127.0.0.1 假伺服器；家目錄與工作資料夾都是暫存資料夾，不碰使用者真的 ~/.asn；完全不啟動 pi。
use super::*;
use crate::bridge::engines::{self, EngineCtx, EngineEvent, PidBook};

fn now() -> u64 {
    crate::heartbeat::now_ms()
}

#[tokio::test]
async fn pi_視窗_名單可見_收信寫進收件匣_已轉交才_ack_抬頭帶信任與回信說明_不經_claude_worker() {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let sink = Arc::new(FakeSink::default());
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<EngineEvent>();
    let ctx = EngineCtx {
        log: Arc::new(|_| {}),
        work_dir: work.path().to_path_buf(),
        home: home.path().to_path_buf(),
        agents_file: work.path().join("agents.json"),
        env: Arc::new(vec![]),
        events: tx,
        notify: Arc::new(|_| {}),
        pids: PidBook::new(work.path()),
        data_dir: None,
        handoff_dir: None,
    };
    let set = engines::build(&ctx, Some("pi")).expect("有載入 pi 引擎");
    let mut core = new_core(&fr, work.path(), sessions.path(), sink.clone(), now());
    core.set_engines(set.clone());

    let sid = "019aaaaa-bbbb";
    let wd = home.path().join(".asn").join("pi-windows");
    std::fs::create_dir_all(&wd).unwrap();
    let rec = json!({ "v": 1, "engine": "pi", "sessionId": sid, "name": "pi-demo", "pid": std::process::id(), "cwd": "D:/g/demo", "state": "idle", "at": now() });
    std::fs::write(wd.join(format!("{sid}.json")), rec.to_string()).unwrap();
    set.refresh_all().await;
    core.refresh_roster(now()).await;
    let agents = fr.rosters().last().unwrap()["agents"].as_array().unwrap().clone();
    assert!(agents.iter().any(|a| a["name"] == "pi-demo" && a["engine"] == "pi" && a["status"] == "idle" && a.get("receivable").is_none()), "{agents:?}");

    let m = || mail(1, json!({"to_agent": "pi-demo", "expects_reply": true, "body": "幫我看一下"}));
    fr.put(m());
    core.pull("test", now()).await;
    while let Ok(ev) = rx.try_recv() {
        core.on_engine_event(ev, now()).await;
    }
    assert_eq!(fr.acked(), vec![uid(1)], "寫進收件匣（已轉交）才 ack");
    let f = home.path().join(".asn").join("pi-inbox").join(sid).join(format!("{}.json", uid(1)));
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    let t = v["text"].as_str().unwrap();
    assert!(t.starts_with("[RELAY 來信] trust="), "{t}");
    assert!(t.contains("engine=pi") && t.contains("reply=yes") && t.contains("幫我看一下"), "{t}");
    assert!(t.contains("【要回信】") && t.contains("asn_send"), "pi 自己回信，要有回信說明：{t}");
    assert_eq!(v["id"], json!(uid(1)));
    assert!(sink.said.lock().unwrap().is_empty(), "不經 Claude 收發室 worker");

    // 補拉又投一次同一封：收件匣仍只有一份
    fr.put(m());
    core.pull("test", now()).await;
    assert_eq!(std::fs::read_dir(f.parent().unwrap()).unwrap().flatten().count(), 1);

    // 視窗離線（登記檔過期）：名單上不見，新信不寫收件匣
    let old = json!({ "v": 1, "engine": "pi", "sessionId": sid, "name": "pi-demo", "pid": std::process::id(), "cwd": "", "state": "idle", "at": 1 });
    std::fs::write(wd.join(format!("{sid}.json")), old.to_string()).unwrap();
    set.refresh_all().await;
    core.refresh_roster(now()).await;
    assert!(!fr.rosters().last().unwrap()["agents"].as_array().unwrap().iter().any(|a| a["name"] == "pi-demo"));
    set.stop();
}

#[tokio::test]
async fn pi_這一輪出錯_寄件人收到原因_只說一次_名單標出來_恢復後照常() {
    let fr = FakeRelay::start();
    let (work, home, sessions) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<EngineEvent>();
    let ctx = EngineCtx {
        log: Arc::new(|_| {}),
        work_dir: work.path().to_path_buf(),
        home: home.path().to_path_buf(),
        agents_file: work.path().join("agents.json"),
        env: Arc::new(vec![]),
        events: tx,
        notify: Arc::new(|_| {}),
        pids: PidBook::new(work.path()),
        data_dir: None,
        handoff_dir: None,
    };
    let set = engines::build(&ctx, Some("pi")).unwrap();
    let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), now());
    core.set_engines(set.clone());
    let wd = crate::bridge::engines::pi::windows_dir(home.path());
    std::fs::create_dir_all(&wd).unwrap();
    let put = |error: &str, failed: Value| std::fs::write(wd.join("019aaaaa-bbbb.json"), json!({ "v": 1, "engine": "pi", "ext": 3, "sessionId": "019aaaaa-bbbb", "name": "小派", "pid": std::process::id(), "cwd": "/g", "state": "idle", "error": error, "failedMails": failed, "at": now() }).to_string()).unwrap();
    let cases = [
        (r#"401: {"message":"Incorrect API key provided"}"#, "login-required", "轉交給 小派 失敗：小派 需要登入：帳號登入失效或還沒登入。請在那台電腦登入 pi，好了再寄一次。"),
        ("429: You have exceeded your current quota", "quota", "小派 的額度用完了（或被限流），這封可能沒做完，再寄一次之前先看一下。"),
        ("402: Payment Required", "idle", "小派 的額度用完了（或被限流），這封可能沒做完，再寄一次之前先看一下。"),
        (r#"400 {"type":"error","error":{"type":"invalid_request_error","message":"Third-party apps now draw from your extra usage, not your plan limits. Add more at claude.ai/settings/usage and keep going."#, "quota", "小派 的加購用量用完了（Claude 經 pi 扣的是加購用量，不是方案額度，要到 Claude 網站的用量設定加購才能繼續），這封可能沒做完，再寄一次之前先看一下。"),
        (r#"400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase cr"#, "quota", "小派 的餘額用完了（要到它那一家的網站加值才能繼續），這封可能沒做完，再寄一次之前先看一下。"),
        ("402 Insufficient Balance", "quota", "小派 的餘額用完了（要到它那一家的網站加值才能繼續），這封可能沒做完，再寄一次之前先看一下。"),
        ("insufficient balance (1008)", "quota", "小派 的餘額用完了（要到它那一家的網站加值才能繼續），這封可能沒做完，再寄一次之前先看一下。"),
        ("aborted", "idle", "小派 收到了，但沒有做完：中途被停止。這一輪可能做了一半，再寄一次之前先看一下。"),
        ("模型不認得這個參數", "idle", "轉交給 小派 失敗：小派 這一輪出錯：模型不認得這個參數"),
    ];
    for (n, (error, status, says)) in cases.into_iter().enumerate() {
        put("", json!([]));
        set.refresh_all().await;
        core.refresh_roster(now()).await;
        fr.put(mail(n as u32 + 1, json!({"to_agent": "小派", "expects_reply": true, "body": "幫我看"})));
        core.pull("test", now()).await;
        put(error, json!([{ "mail": uid(n as u32 + 1), "error": error }]));
        let mut told = 0;
        for _ in 0..3 {
            set.refresh_all().await;
            while let Ok(ev) = rx.try_recv() {
                told += usize::from(matches!(ev, EngineEvent::Fail(..)));
                core.on_engine_event(ev, now()).await;
            }
            core.refresh_roster(now()).await;
        }
        assert_eq!((told, fr.rosters().last().unwrap()["agents"][0]["status"].as_str().unwrap()), (1, status));
        let sent = fr.sent();
        assert_eq!(sent.len(), n + 1, "一封只說一次：{sent:?}");
        assert_eq!(sent[n]["reply_to"], json!(uid(n as u32 + 1)));
        assert_eq!(sent[n]["body"], json!(format!("[收發室] {says}")));
    }
    for n in [10, 11] {
        fr.put(mail(n, json!({"to_agent": "小派", "expects_reply": true, "body": "幫我看"})));
        core.pull("test", now()).await;
        let (dir, name) = if n == 10 { (work.path().join("replied"), uid(n)) } else { (work.path().join("sent"), crate::bridge::core::sent_mark_name("小派", "W", "W-政策")) };
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(name), (now() + 1_000).to_string()).unwrap();
        put("429 quota", json!([{ "mail": uid(n), "error": "429 quota" }]));
        set.refresh_all().await;
        let mut fails = 0;
        while let Ok(ev) = rx.try_recv() {
            fails += usize::from(matches!(ev, EngineEvent::Fail(..)));
            core.on_engine_event(ev, now()).await;
        }
        assert_eq!(fails, 1);
        assert_eq!(fr.sent().len(), 9, "已經回過信，同一輪後面才出錯，不再說失敗：{n}");
    }
    let msg = json!({"seq": 2, "from": "W~W-政策", "from_name": "政策", "trust": "member", "body": "幫我看", "mentions": [], "at": "t", "forMe": {"小派": true}});
    fr.st.lock().unwrap().rooms = vec![json!({"id": "R1", "name": "專案群", "last_seq": 2, "mine": [{"member": "T~小派", "read_seq": 1}], "messages": [msg]})];
    core.pull_rooms(now()).await;
    let asked = crate::bridge::rooms::room_uuid("R1", 2, "T~小派");
    put("429 quota", json!([{ "mail": asked, "error": "429 quota" }]));
    set.refresh_all().await;
    while let Ok(ev) = rx.try_recv() {
        core.on_engine_event(ev, now()).await;
    }
    let posts: Vec<Value> = fr.st.lock().unwrap().room_posts.iter().map(|p| p["body"].clone()).collect();
    assert_eq!(posts, [json!("（收發室）群組訊息 #2 小派 的額度用完了（或被限流），這則可能沒做完，先看一下再重新點名。")]);
    put("429 quota", json!([{ "mail": "../x", "error": "429 quota" }]));
    set.refresh_all().await;
    assert!(!std::iter::from_fn(|| rx.try_recv().ok()).any(|e| matches!(e, EngineEvent::Fail(..))), "編號不對的不理");
    put("", json!([]));
    set.refresh_all().await;
    core.refresh_roster(now()).await;
    assert_eq!(fr.rosters().last().unwrap()["agents"][0]["status"], "idle");
    set.stop();
}

#[tokio::test]
async fn pi_擴充看得懂三段格式才寫三段_看得懂提示才給提示區段_舊擴充照舊給原本那一行() {
    for (reads, format, sid) in [(json!(1), Value::Null, "019aaaaa-t1p1"), (Value::Null, Value::Null, "019aaaaa-t1p2"), (json!(1), json!(2), "019aaaaa-t1p3")] {
        let fr = FakeRelay::start();
        let (work, home, sessions) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel::<EngineEvent>();
        let ctx = EngineCtx { log: Arc::new(|_| {}), work_dir: work.path().to_path_buf(), home: home.path().to_path_buf(), agents_file: work.path().join("agents.json"), env: Arc::new(vec![]), events: tx, notify: Arc::new(|_| {}), pids: PidBook::new(work.path()), data_dir: None, handoff_dir: None };
        let set = engines::build(&ctx, Some("pi")).unwrap();
        let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), now());
        core.set_engines(set.clone());
        let wd = crate::bridge::engines::pi::windows_dir(home.path());
        std::fs::create_dir_all(&wd).unwrap();
        std::fs::write(wd.join(format!("{sid}.json")), json!({ "v": 1, "engine": "pi", "sessionId": sid, "name": "小派", "pid": std::process::id(), "cwd": "/g", "state": "idle", "tips": reads, "mailFormat": format, "at": now() }).to_string()).unwrap();
        set.refresh_all().await;
        core.refresh_roster(now()).await;
        fr.put(mail(1, json!({"to_agent": "小派", "expects_reply": true, "body": "幫我看", "tips": {"v": crate::bridge::mail::tips::now_v(), "at": "2026-12-27T12:15:00Z", "vendor": "pi", "acts": ["call"], "status": []}})));
        core.pull("test", now()).await;
        let f = home.path().join(".asn").join("pi-inbox").join(sid).join(format!("{}.json", uid(1)));
        let t = serde_json::from_str::<Value>(&std::fs::read_to_string(&f).unwrap()).unwrap()["text"].as_str().unwrap().to_string();
        let frame = crate::bridge::mail::frame::read(&t);
        assert_eq!(frame.is_some(), format == 2, "{t}");
        if let Some(f) = frame {
            assert_eq!((f.body.as_str(), f.node.as_str(), f.reply), ("幫我看", "W", Some(true)), "{t}");
            assert!(t.contains("語音通話中，請簡短口語回答") && t.contains("asn-cli help") && t.contains("asn-cli send"), "{t}");
            set.stop();
            continue;
        }
        let old = crate::bridge::mail::responsive_note("pi");
        assert_eq!((t.contains("[ASN 提示 固定]"), t.lines().any(|l| l == old)), (!reads.is_null(), reads.is_null()), "{t}");
        assert!(t.contains("語音通話中，請簡短口語回答") && t.contains("[ASN 提示結束]\n幫我看\n"), "{t}");
        set.stop();
    }
}
