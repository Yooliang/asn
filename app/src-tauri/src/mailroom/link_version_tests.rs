use super::*;

fn versioned() -> Pace {
    Pace { core: LinkConfig { version_ms: 300, ..pace().core }, ..pace() }
}

async fn opens(s: &mut Server, want: usize) {
    let mut got = 0;
    while got < want {
        got += usize::from(matches!(next(&mut s.seen).await, Seen::Open { .. }));
    }
}

#[tokio::test]
async fn _6219_無畫面報自己是無畫面_電腦與手機報自己是視窗版() {
    for (mark, kind) in [(None, "app"), (Some("headless"), "headless")] {
        let mut s = server(vec![token("tok-1")], |_, _| vec![]).await;
        let relay = Relay::new(s.base.clone(), "fake-test-key".into(), "node-a".into(), "視窗".into());
        mark.into_iter().for_each(|m| relay.set_presence_kind(m));
        let _rig = rig_of(relay, on(), pace());
        opens(&mut s, 1).await;
        assert_eq!(next(&mut s.seen).await, hello(kind));
    }
}

#[tokio::test]
async fn _6219_舊常駐層不理會版本_照樣收_不重連也不記錯() {
    let s = server(vec![token("tok-1")], once(vec![msg(1, "mail")])).await;
    let rig = rig(&s.base, on(), versioned());
    let mut rings = listen(&rig);
    assert_eq!(next(&mut rings).await, Ring::Joined);
    assert_eq!(next(&mut rings).await, scoped("mail"));
    quiet(&mut rings, 400).await;
    assert!(rig.logs.lock().unwrap().is_empty());
}

#[tokio::test]
async fn _6219_版本不合_只記一行白話_隔很久才再試_門鈴照常_談好後再記一行() {
    let refuse = |why: &str| vec![Do::Say(json!({"v": 1, "t": "fallback", "reason": "version", "why": why})), Do::Close(4426)];
    let mut s = server(tokens(9), move |nth, heard| match heard {
        Some(t) if t.contains("hello") && nth <= 2 => refuse("too_old"),
        Some(t) if t.contains("hello") => vec![Do::Say(json!({"v": 1, "t": "hello"}))],
        _ => vec![],
    })
    .await;
    let t0 = std::time::Instant::now();
    let rig = rig(&s.base, on(), versioned());
    let (bell_url, _seen) = crate::bell::tests::fake_server(|v| {
        let bell = json!({"topic": v["topic"], "event": "broadcast", "payload": {"event": "bell", "payload": {"kind": "roster"}}}).to_string();
        if v["event"] == "phx_join" { vec![crate::bell::tests::ok_reply(v), bell] } else { vec![] }
    })
    .await;
    let (tx, mut rings) = mpsc::unbounded_channel();
    tokio::spawn(hear(rig.relay.link.subscribe(), bell_url, "relay-bell-abc".into(), move |ring| {
        tx.send(ring.clone()).ok();
    }));
    while next(&mut rings).await != scoped("roster") {}
    opens(&mut s, 3).await;
    assert!(t0.elapsed() >= Duration::from_millis(600), "每次都要等滿才再試：{:?}", t0.elapsed());
    let note = crate::link_core::version_note("too_old");
    while rig.logs.lock().unwrap().len() < 2 {
        assert!(t0.elapsed() < Duration::from_secs(5), "{:?}", rig.logs.lock().unwrap());
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let logs = rig.logs.lock().unwrap().clone();
    assert_eq!(logs, vec![format!("{note}，0 秒後再試"), "版本對上了，恢復即時連線".to_string()]);
}

#[tokio::test]
async fn _6219_版本對上之後又不合_原因再記一次_不會只看到恢復() {
    let refuse = || vec![Do::Say(json!({"v": 1, "t": "fallback", "reason": "version", "why": "too_old"})), Do::Close(4426)];
    let s = server(tokens(9), move |nth, heard| match heard {
        Some(t) if t.contains("hello") && nth == 1 => refuse(),
        Some(t) if t.contains("hello") => vec![Do::Say(json!({"v": 1, "t": "hello"}))],
        _ if resumed(heard) && nth == 2 => refuse(),
        _ => vec![],
    })
    .await;
    let rig = rig(&s.base, on(), versioned());
    let t0 = std::time::Instant::now();
    while rig.logs.lock().unwrap().len() < 4 {
        assert!(t0.elapsed() < Duration::from_secs(5), "{:?}", rig.logs.lock().unwrap());
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let bad = format!("{}，0 秒後再試", crate::link_core::version_note("too_old"));
    let good = "版本對上了，恢復即時連線".to_string();
    assert_eq!(*rig.logs.lock().unwrap(), vec![bad.clone(), good.clone(), bad, good]);
}

#[tokio::test]
async fn _6219_只收到版本不合的關閉碼_也講白話_不說成後台沒開放() {
    let s = server(vec![token("tok-1")], |_, heard| if resumed(heard) { vec![Do::Close(4426)] } else { vec![] }).await;
    let rig = rig(&s.base, on(), Pace { core: LinkConfig { version_ms: 60_000, ..pace().core }, ..pace() });
    let t0 = std::time::Instant::now();
    while rig.logs.lock().unwrap().is_empty() && t0.elapsed() < Duration::from_secs(5) {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let logs = rig.logs.lock().unwrap().clone();
    assert!(logs.len() == 1 && logs[0].starts_with(crate::link_core::version_note("mismatch")), "{logs:?}");
}
