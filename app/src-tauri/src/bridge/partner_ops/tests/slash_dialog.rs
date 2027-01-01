use super::*;

fn at_poll(r: &Rig, n: usize, then: impl Fn() + Send + 'static) {
    let calls = Arc::new(AtomicUsize::new(0));
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        if calls.fetch_add(1, Ordering::SeqCst) == n {
            then();
        }
    }));
}

fn session(r: &Rig, change: Value) -> impl Fn() + Send + 'static {
    let dir = r.sessions.clone();
    move || {
        let file = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.path()).find(|p| std::fs::read_to_string(p).is_ok_and(|t| t.contains("sid-220"))).unwrap();
        let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        for (k, x) in change.as_object().unwrap() {
            v[k] = x.clone();
        }
        std::fs::write(&file, v.to_string()).unwrap();
    }
}

fn dialog(at: u64) -> Value {
    json!({ "status": "waiting", "waitingFor": "dialog open", "statusUpdatedAt": at })
}

fn idle_mod(r: &Rig) {
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": "idle" }));
}

fn plugin_state(r: &Rig, state: &'static str) -> impl Fn() + Send + 'static {
    let file = r.status.join("sid-220.json");
    move || std::fs::write(&file, json!({ "sessionId": "sid-220", "at": NOW, "state": state }).to_string()).unwrap()
}

fn on_polls(r: &Rig, steps: Vec<(usize, Box<dyn Fn() + Send>)>) {
    let calls = AtomicUsize::new(0);
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let now = calls.fetch_add(1, Ordering::SeqCst);
        steps.iter().filter(|(n, _)| *n == now).for_each(|(_, step)| step());
    }));
}

fn run(r: &Rig, cmd: &str, args: &str) -> (bool, String) {
    r.ops.command_blocking(&job_for_220(r, cmd, args), "sid-220")
}

#[test]
fn 指令在視窗裡開了畫面_馬上說要去關掉_不等十分鐘() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    idle_mod(&r);
    at_poll(&r, 1, session(&r, json!({ "status": "waiting", "waitingFor": "dialog open", "statusUpdatedAt": NOW + 10 })));
    let t0 = std::time::Instant::now();
    let (good, t) = run(&r, "cost", "");
    assert!(t0.elapsed().as_secs() < 30, "不用等到時間");
    assert!(!good);
    assert_eq!(t, "/cost 在電腦上的視窗打開了一個畫面，內容這裡看不到。請到那個視窗按 Esc 關掉；沒關之前，他看不到新的訊息。");
    assert!(!r.control.join("sid-220.json").exists());
}

#[test]
fn 切換模型跳出確認_馬上說要去回答() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    idle_mod(&r);
    at_poll(&r, 1, session(&r, json!({ "status": "waiting", "waitingFor": "dialog open", "statusUpdatedAt": NOW + 10 })));
    let (good, t) = run(&r, "model", "haiku");
    assert!(!good);
    assert!(t.starts_with("Claude 正在問你要不要切換模型，請到那個視窗回答"), "{t}");
}

#[test]
fn 指令之前就開著的畫面_權限框_都不算這個指令開的() {
    for before in [json!({ "status": "waiting", "waitingFor": "dialog open", "statusUpdatedAt": NOW - 60_000 }), json!({ "status": "waiting", "waitingFor": "permission prompt", "statusUpdatedAt": NOW + 10 })] {
        let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
        idle_mod(&r);
        session(&r, before)();
        reply_at(&r, 8, true, "做完了");
        assert_eq!(run(&r, "compact", ""), (true, "做完了".to_string()));
    }
}

#[test]
fn 一閃就關掉的畫面_照外掛回報的結果() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    idle_mod(&r);
    session(&r, json!({ "status": "waiting", "waitingFor": "dialog open", "statusUpdatedAt": NOW + 10 }))();
    reply_at(&r, 0, true, "已執行 /model");
    assert_eq!(run(&r, "model", "haiku"), (true, "已執行 /model".to_string()));
}

#[test]
fn 清空對話換了對話編號_說已清空_不說沒執行() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    with_mod(&r);
    let (status, moved) = (r.status.clone(), session(&r, json!({ "sessionId": "sid-new" })));
    at_poll(&r, 1, move || {
        std::fs::write(status.join("sid-220.json"), json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "detail": "已結束" }).to_string()).unwrap();
        moved();
    });
    assert_eq!(run(&r, "clear", ""), (true, "已執行 /clear，對話已清空".to_string()));
}

#[test]
fn 視窗真的關了_照舊說沒執行() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    with_mod(&r);
    let status = r.status.clone();
    at_poll(&r, 1, move || std::fs::write(status.join("sid-220.json"), json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "detail": "已結束" }).to_string()).unwrap());
    assert_eq!(run(&r, "clear", ""), (false, "沒執行 /clear：視窗的外掛已經沒有回應".to_string()));
}

#[test]
fn 夥伴正忙時本人自己打開的畫面_不算這個指令開的_等忙完照外掛的結果() {
    for state in ["busy", "waiting_user"] {
        let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
        let done = r.status.join("sid-220.json");
        r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": state }));
        on_polls(&r, vec![
            (1, Box::new(session(&r, dialog(NOW + 10)))),
            (12, Box::new(plugin_state(&r, "idle"))),
            (20, Box::new(move || std::fs::write(&done, json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": "mail-1", "ok": true, "detail": "做完了" } }).to_string()).unwrap())),
        ]);
        assert_eq!(run(&r, "compact", ""), (true, "做完了".to_string()), "{state}");
    }
}

#[test]
fn 忙完之後指令才打開的畫面_照樣馬上說() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    with_mod(&r);
    on_polls(&r, vec![
        (1, Box::new(session(&r, dialog(NOW + 10)))),
        (8, Box::new(session(&r, json!({ "status": "busy", "waitingFor": null, "statusUpdatedAt": NOW + 20 })))),
        (10, Box::new(session(&r, dialog(NOW + 30)))),
        (11, Box::new(plugin_state(&r, "idle"))),
    ]);
    let (good, t) = run(&r, "cost", "");
    assert!(!good);
    assert!(t.starts_with("/cost 在電腦上的視窗打開了一個畫面"), "{t}");
}

#[test]
fn 外掛說無法確認有沒有切換模型_不說成沒執行() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    with_mod(&r);
    reply_at(&r, 1, false, "無法確認有沒有切換模型");
    assert_eq!(run(&r, "model", "haiku"), (false, "無法確認有沒有切換模型".to_string()));
}
