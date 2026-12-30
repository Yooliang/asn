use super::*;
use crate::relay::presence_token::FailKind;
use crate::relay::FG_TTL_MS;
use std::sync::atomic::{AtomicBool, Ordering};

fn screen(rig: &Rig) -> mpsc::UnboundedReceiver<String> {
    let mut rings = listen(rig);
    let (tx, rx) = mpsc::unbounded_channel();
    let relay = rig.relay.clone();
    tokio::spawn(async move {
        let mut shown = std::collections::HashSet::new();
        while let Some(ring) = rings.recv().await {
            if !ring_actions(&ring).iter().any(|a| matches!(a, BellAction::EmitBell(None)) || *a == BellAction::EmitBell(Some("mail".into()))) {
                continue;
            }
            let got = relay.api("inbox", None).await.unwrap_or_default();
            for m in got["messages"].as_array().cloned().unwrap_or_default() {
                let id = m["id"].as_str().unwrap().to_string();
                if shown.insert(id.clone()) {
                    tx.send(id).ok();
                }
            }
        }
    });
    rx
}

async fn opened(s: &mut Server) -> String {
    loop {
        if let Seen::Open { offer, .. } = next(&mut s.seen).await {
            return offer;
        }
    }
}

#[tokio::test]
async fn _6225_電腦_縮到系統匣連線不收_照樣即時收信() {
    static HIDDEN: AtomicBool = AtomicBool::new(false);
    let mut s = server(vec![token("tok-1")], |_, heard| match heard {
        Some(PING) if HIDDEN.swap(false, Ordering::SeqCst) => vec![Do::Say(json!({"v": 1, "t": "pong"})), Do::Say(msg(1, "mail"))],
        Some(PING) => vec![Do::Say(json!({"v": 1, "t": "pong"}))],
        _ => vec![],
    })
    .await;
    let rig = rig(&s.base, on(), Pace { core: LinkConfig { ping_ms: 200, ..pace().core }, ..pace() });
    let mut rings = listen(&rig);
    assert_eq!(next(&mut rings).await, Ring::Joined);
    rig.relay.set_foreground(true);
    rig.relay.set_foreground(false);
    quiet(&mut s.gone, 200).await;
    HIDDEN.store(true, Ordering::SeqCst);
    assert_eq!(next(&mut rings).await, scoped("mail"), "縮起來仍即時收信，中間沒有斷線重補");
    quiet(&mut s.gone, 50).await;
}

#[tokio::test]
async fn _6225_手機_沒進過前景不連線_進背景連線真的關掉_推播要看的回報照樣叫醒() {
    let mut s = server(vec![token("tok-1"), token("tok-2")], |_, _| vec![]).await;
    let rig = phone(&s.base, on(), pace());
    let mut rings = listen(&rig);
    quiet(&mut s.seen, 150).await;
    rig.relay.set_foreground(true);
    assert_eq!(opened(&mut s).await, "asn-link.v1, tok-1");
    assert_eq!(next(&mut rings).await, Ring::Joined);
    let woke = || tokio::time::timeout(Duration::from_millis(200), rig.relay.presence_wake.notified());
    assert!(woke().await.is_ok());
    rig.relay.set_foreground(false);
    assert_eq!(next(&mut s.gone).await, 1, "後台那頭看得到連線關掉");
    assert!(woke().await.is_ok(), "立刻回報不在前景，後台才會推播");
    next(&mut s.seen).await;
    next(&mut s.seen).await;
    quiet(&mut s.seen, 200).await;
    quiet(&mut rings, 20).await;
}

#[tokio::test]
async fn _6225_手機_正在連線時進背景_馬上放掉不等它接上() {
    let stuck = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let rig = phone(&format!("http://{}", stuck.local_addr().unwrap()), on(), pace());
    rig.relay.set_foreground(true);
    let (mut asking, _) = tokio::time::timeout(Duration::from_secs(5), stuck.accept()).await.unwrap().unwrap();
    let mut buf = [0u8; 4096];
    assert!(asking.read(&mut buf).await.unwrap() > 0);
    rig.relay.set_foreground(false);
    let dropped = async { while matches!(asking.read(&mut buf).await, Ok(n) if n > 0) {} };
    assert!(tokio::time::timeout(Duration::from_secs(2), dropped).await.is_ok(), "進背景兩秒了還在等憑證");
}

#[tokio::test]
async fn _6225_手機_背景的告知遺失_前景過期一樣關掉() {
    let mut s = server(vec![token("tok-1")], |_, _| vec![]).await;
    let rig = phone(&s.base, on(), pace());
    rig.relay.set_foreground_at(true, crate::heartbeat::now_ms() - FG_TTL_MS + 1500);
    opened(&mut s).await;
    assert_eq!(next(&mut s.gone).await, 1);
}

#[tokio::test]
async fn _6225_手機_回前景先補漏_連線還沒接上也看得到背景期間的信() {
    let mut s = server(vec![token("tok-1")], |_, _| vec![]).await;
    let rig = phone(&s.base, on(), Pace { rest: Pace::default().rest, ..pace() });
    let mut shown = screen(&rig);
    rig.relay.set_foreground(true);
    opened(&mut s).await;
    quiet(&mut shown, 100).await;
    rig.relay.set_foreground(false);
    next(&mut s.gone).await;
    *s.mail.lock().unwrap() = json!({"messages": [{"id": "背景期間的信"}]});
    quiet(&mut shown, 200).await;
    rig.relay.set_foreground(true);
    assert_eq!(next(&mut shown).await, "背景期間的信");
}

#[tokio::test]
async fn _6225_手機_回前景換新憑證立刻重連_補漏排在新的下行前面() {
    let mut s = server(vec![token("tok-1"), token("tok-2")], |nth, heard| if nth == 2 && heard.is_some_and(|t| t.contains("resume")) { vec![Do::Say(msg(1, "mail"))] } else { vec![] }).await;
    let rig = phone(&s.base, on(), Pace { rest: Pace::default().rest, ..pace() });
    let mut rings = listen(&rig);
    rig.relay.set_foreground(true);
    assert_eq!(opened(&mut s).await, "asn-link.v1, tok-1");
    assert_eq!(next(&mut rings).await, Ring::Joined);
    rig.relay.set_foreground(false);
    next(&mut s.gone).await;
    rig.relay.set_foreground(true);
    assert_eq!(opened(&mut s).await, "asn-link.v1, tok-2", "回前景換一張新憑證");
    let mut got = vec![];
    while got.last() != Some(&scoped("mail")) {
        got.push(next(&mut rings).await);
    }
    assert_eq!(got, vec![Ring::Joined, Ring::Joined, scoped("mail")]);
}

#[tokio::test]
async fn _6225_手機_等著重試時回前景不必等完_後台沒開放的照樣等() {
    for (status, more) in [(503, true), (404, false)] {
        let mut s = server(vec![(status, json!({"error": "x"})), token("tok-1")], |_, _| vec![]).await;
        let rig = phone(&s.base, on(), Pace { rest: |_, _| Duration::from_secs(60), ..pace() });
        rig.relay.set_foreground(true);
        assert!(matches!(next(&mut s.seen).await, Seen::Token(_)));
        tokio::time::sleep(Duration::from_millis(100)).await;
        rig.relay.set_foreground(false);
        rig.relay.set_foreground(true);
        if more {
            opened(&mut s).await;
        } else {
            quiet(&mut s.seen, 200).await;
        }
    }
}

#[tokio::test]
async fn _6225_旗標關著_手機切換前景背景不連線也不多收() {
    let mut s = server(vec![token("tok-1")], |_, _| vec![]).await;
    let rig = phone(&s.base, off(), pace());
    let mut rings = listen(&rig);
    for fg in [true, false, true] {
        rig.relay.set_foreground(fg);
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    quiet(&mut s.seen, 150).await;
    quiet(&mut rings, 20).await;
}

#[test]
fn _6225_斷線重連的等待有抖動_一百台散開_後台沒開放的不提早() {
    static SEED: Mutex<u32> = Mutex::new(0);
    let pace = Pace {
        jitter: || {
            let mut n = SEED.lock().unwrap();
            *n += 1;
            *n
        },
        ..Pace::default()
    };
    let waits = |kind, steady, failures| (0..100).map(|_| pace.pause(kind, steady, failures).as_millis()).collect::<std::collections::BTreeSet<_>>();
    let range = |w: &std::collections::BTreeSet<u128>| (w.len(), *w.first().unwrap(), *w.last().unwrap());
    assert_eq!(range(&waits(FailKind::Transient, true, 0)), (51, 3000, 5000), "穩定連線斷掉（換網路）");
    assert_eq!(range(&waits(FailKind::Transient, false, 1)), (51, 3750, 6250));
    assert_eq!(range(&waits(FailKind::Transient, false, 9)), (51, 45_000, 75_000));
    assert_eq!(range(&waits(FailKind::Refused, true, 1)), (1, 300_000, 300_000));
}

#[tokio::test]
async fn _6225_穩定連線斷掉_真的照抖動後的時間才重連() {
    let mut s = server(tokens(3), |nth, heard| if nth == 1 && resumed(heard) { vec![Do::Close(1001)] } else { vec![] }).await;
    let _rig = rig(&s.base, on(), Pace { steady: Duration::ZERO, dropped: Duration::from_millis(800), jitter: || 50, ..pace() });
    opened(&mut s).await;
    let t0 = std::time::Instant::now();
    opened(&mut s).await;
    assert!(t0.elapsed() >= Duration::from_millis(900), "800 毫秒加抖動要等一秒，只等了 {:?}", t0.elapsed());
}
