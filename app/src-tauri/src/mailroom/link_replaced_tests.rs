use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

const REPLACED: u16 = 4409;

fn notices(rig: &Rig) -> mpsc::UnboundedReceiver<bool> {
    let (tx, rx) = mpsc::unbounded_channel();
    tokio::spawn(rig.relay.link.tell_replaced(move |on| {
        tx.send(on).ok();
    }));
    rx
}

fn replaced_frame() -> Value {
    json!({"v": 1, "t": "replaced"})
}

fn newest_wins(newest: Arc<AtomicUsize>) -> impl Fn(usize, Option<&str>) -> Vec<Do> {
    move |nth, heard| {
        if heard.is_none() {
            newest.fetch_max(nth, Ordering::SeqCst);
        }
        match heard {
            Some(PING) if nth < newest.load(Ordering::SeqCst) => vec![Do::Say(replaced_frame()), Do::Close(REPLACED)],
            Some(PING) => vec![Do::Say(json!({"v": 1, "t": "pong"}))],
            _ => vec![],
        }
    }
}

async fn offer_of(s: &mut Server) -> String {
    let opened = async {
        loop {
            if let Seen::Open { offer, .. } = next(&mut s.seen).await {
                return offer.replace("asn-link.v1, ", "");
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(5), opened).await.expect("5 秒內要連上")
}

async fn no_more_opens(s: &mut Server, ms: u64) {
    let end = tokio::time::Instant::now() + Duration::from_millis(ms);
    while let Ok(got) = tokio::time::timeout_at(end, s.seen.recv()).await {
        assert!(!matches!(got, Some(Seen::Open { .. } | Seen::Token(_))), "不該再連：{got:?}");
    }
}

#[tokio::test]
async fn _6939_電腦_被取代後按重新連線_馬上換新憑證連回來_提示收掉() {
    let mut s = server(tokens(2), |nth, heard| if nth == 1 && resumed(heard) { vec![Do::Say(replaced_frame()), Do::Close(REPLACED)] } else { vec![] }).await;
    let rig = rig(&s.base, on(), pace());
    let mut told = notices(&rig);
    let mut rings = listen(&rig);
    assert_eq!(offer_of(&mut s).await, "tok-1");
    assert!(next(&mut told).await && rig.relay.link.replaced());
    no_more_opens(&mut s, 200).await;
    rig.relay.link.retry();
    assert_eq!(offer_of(&mut s).await, "tok-2");
    assert!(!next(&mut told).await && !rig.relay.link.replaced());
    assert_eq!([next(&mut rings).await, next(&mut rings).await], [Ring::Joined, Ring::Joined], "接回來要補拉一次");
    let logs = rig.logs.lock().unwrap();
    assert!(logs.len() == 1 && logs[0].contains("600 秒後再試") && logs[0].contains("另一條連線接手"), "{logs:?}");
}

#[tokio::test]
async fn _6939_手機_只收到關閉碼也算被取代_按重新連線馬上連回來() {
    let mut s = server(tokens(2), |nth, heard| if nth == 1 && resumed(heard) { vec![Do::Close(REPLACED)] } else { vec![] }).await;
    let rig = phone(&s.base, on(), Pace { rest: Pace::default().rest, ..pace() });
    let mut told = notices(&rig);
    rig.relay.set_foreground(true);
    assert_eq!(offer_of(&mut s).await, "tok-1");
    assert!(next(&mut told).await);
    rig.relay.link.retry();
    assert_eq!(offer_of(&mut s).await, "tok-2");
    assert!(!next(&mut told).await);
    quiet(&mut told, 100).await;
}

#[tokio::test]
async fn _6939_兩端同一個節點_按一次只換手一次_不互踢_馬上又被取代就回到原本的等待() {
    let newest = Arc::new(AtomicUsize::new(0));
    let mut s = server(tokens(9), newest_wins(newest.clone())).await;
    let quick = || Pace { core: LinkConfig { ping_ms: 40, ping_misses: 1000, ..pace().core }, ..pace() };
    let first = rig(&s.base, on(), quick());
    let mut first_told = notices(&first);
    offer_of(&mut s).await;
    let second = rig(&s.base, on(), quick());
    let mut second_told = notices(&second);
    offer_of(&mut s).await;
    assert!(next(&mut first_told).await);

    first.relay.link.retry();
    offer_of(&mut s).await;
    assert!(!next(&mut first_told).await);
    assert!(next(&mut second_told).await, "換成另一端被取代，另一端可以自己按");
    no_more_opens(&mut s, 400).await;

    second.relay.link.retry();
    offer_of(&mut s).await;
    no_more_opens(&mut s, 400).await;
    quiet(&mut first_told, 20).await;
    assert!(!first.relay.link.replaced(), "剛按過又被取代，回到原本的等待，不再提示");
    first.relay.link.retry();
    no_more_opens(&mut s, 200).await;
    assert_eq!(newest.load(Ordering::SeqCst), 4, "兩端各連一次，加上各按一次");
}

#[tokio::test]
async fn _6939_回到原本的等待_時間到照樣自己連回來_之後再被取代又可以按() {
    let mut s = server(tokens(9), |nth, heard| if nth < 4 && resumed(heard) { vec![Do::Say(replaced_frame())] } else { vec![] }).await;
    let rig = rig(&s.base, on(), Pace { core: LinkConfig { replaced_ms: 300, ..pace().core }, ..pace() });
    let mut told = notices(&rig);
    offer_of(&mut s).await;
    assert!(next(&mut told).await);
    rig.relay.link.retry();
    offer_of(&mut s).await;
    assert!(!next(&mut told).await);
    let t0 = std::time::Instant::now();
    offer_of(&mut s).await;
    assert!(t0.elapsed() >= Duration::from_millis(250), "手動那次又被取代，要等滿原本的時間，只等了 {:?}", t0.elapsed());
    assert!(next(&mut told).await, "這次不是手動連的，可以再按");
}

#[tokio::test]
async fn _6939_沒有被取代時按了沒作用_連線不斷_別的斷線原因不提示() {
    let mut s = server(tokens(9), |nth, heard| if nth == 1 && resumed(heard) { vec![Do::Close(4403)] } else { vec![] }).await;
    let rig = rig(&s.base, on(), Pace { rest: |_, _| Duration::from_millis(300), ..pace() });
    let mut told = notices(&rig);
    offer_of(&mut s).await;
    next(&mut s.gone).await;
    rig.relay.link.retry();
    no_more_opens(&mut s, 150).await;
    offer_of(&mut s).await;
    rig.relay.link.retry();
    quiet(&mut s.gone, 200).await;
    quiet(&mut told, 20).await;
}

#[tokio::test]
async fn _6939_旗標關著_不提示_按了也不連線() {
    let mut s = server(tokens(1), |_, _| vec![]).await;
    let rig = rig(&s.base, off(), pace());
    let mut told = notices(&rig);
    rig.relay.link.retry();
    quiet(&mut s.seen, 150).await;
    quiet(&mut told, 20).await;
    assert!(!rig.relay.link.replaced());
}

#[test]
fn _6939_電腦與手機都把提示送給畫面_兩支指令接到連線層() {
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    let started = lib.split("link_run::start(").nth(1).unwrap().split("});").next().unwrap();
    assert!(started.contains("emit(link_run::REPLACED_EVENT,") && started.contains(r#"{ "on": on }"#), "{started}");
    let cmds = crate::settings::src_scan::prod_source_of("lib/settings_cmds.rs", crate::settings::src_scan::module_source("lib/settings_cmds.rs"));
    let body = |head: &str| cmds.split(head).nth(1).expect("要有這支指令").split("\n}").next().unwrap().to_string();
    assert!(body("fn link_replaced(").contains("link.replaced()"));
    assert!(body("fn link_retry(").contains("link.retry()"));
}

#[tokio::test]
async fn _6187_整疊_被取代就關上行並回原節奏_按重新連線換新憑證_問候通了才再送_穩定後再放慢() {
    use crate::poll_pace::Poll;
    const BASE: Duration = Duration::from_secs(120);
    let taken = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let take = taken.clone();
    let mut s = server(tokens(2), move |nth, heard| match heard {
        Some(PING) if nth == 1 && take.load(Ordering::SeqCst) => vec![Do::Say(replaced_frame()), Do::Close(REPLACED)],
        Some(PING) => vec![Do::Say(json!({"v": 1, "t": "pong"}))],
        Some(text) => match serde_json::from_str::<Value>(text) {
            Ok(r) if r["t"] == "req" => vec![Do::Say(json!({"v": 1, "t": "res", "id": r["id"], "ok": true, "status": 200, "b": {"via": "link"}}))],
            _ => vec![],
        },
        None => vec![],
    })
    .await;
    let all = Some(json!({"version": 1, "link_enabled": true, "link_uplink": true, "link_slow_poll": true}));
    let rig = rig(&s.base, all, Pace { core: LinkConfig { ping_ms: 60, ping_misses: 1000, ..pace().core }, steady: Duration::from_millis(100), ..pace() });
    let mut told = notices(&rig);
    let polls = rig.relay.link.polls.watch();
    let healthy = async |want: bool| {
        let t0 = std::time::Instant::now();
        while polls.is_slow() != want || rig.relay.link.door.is_open() != want {
            assert!(t0.elapsed() < Duration::from_secs(5), "五秒內要變成 {want}");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    assert_eq!(offer_of(&mut s).await, "tok-1");
    healthy(true).await;
    taken.store(true, Ordering::SeqCst);
    assert!(next(&mut told).await);
    healthy(false).await;
    assert_eq!(polls.every(Poll::Mail, BASE), BASE);
    rig.relay.link.retry();
    assert_eq!(offer_of(&mut s).await, "tok-2");
    assert!(!next(&mut told).await);
    healthy(true).await;
    assert_eq!(rig.relay.api("list", None).await.unwrap(), json!({"via": "link"}));
}
