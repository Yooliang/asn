use super::*;
use crate::relay::presence_token::FailKind;

async fn offers(s: &mut Server, n: usize) -> Vec<String> {
    let mut got = vec![];
    while got.len() < n {
        if let Seen::Open { offer, .. } = next(&mut s.seen).await {
            got.push(offer.replace("asn-link.v1, ", ""));
        }
    }
    got
}

async fn renewed_with(s: &mut Server) -> String {
    loop {
        match next(&mut s.seen).await {
            Seen::Text(t) if t.contains("renew") => return serde_json::from_str::<Value>(&t).unwrap()["token"].as_str().unwrap().into(),
            Seen::Open { offer, .. } if offer != "asn-link.v1, tok-1" => panic!("續期要在同一條連線上，不該重連：{offer}"),
            _ => {}
        }
    }
}

#[tokio::test]
async fn _6221_穩定一分鐘以上才斷的_失敗次數歸零重算() {
    static ASKED: Mutex<Vec<u32>> = Mutex::new(vec![]);
    let s = server(tokens(9), |nth, heard| match heard {
        Some(PING) if nth == 3 => vec![Do::Close(1000)],
        Some(_) if nth != 3 => vec![Do::Close(1000)],
        _ => vec![],
    })
    .await;
    let _rig = rig(
        &s.base,
        on(),
        Pace {
            core: LinkConfig { ping_ms: 900, ..pace().core },
            steady: Duration::from_millis(600),
            dropped: Duration::from_millis(10),
            rest: |_, n| {
                ASKED.lock().unwrap().push(n);
                Duration::from_millis(10)
            },
            ..pace()
        },
    );
    let t0 = std::time::Instant::now();
    while ASKED.lock().unwrap().len() < 4 && t0.elapsed() < Duration::from_secs(8) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(ASKED.lock().unwrap()[..4], [1, 2, 1, 2], "第三條穩定過，之後要從頭算");
    assert_eq!(Pace::default().steady, Duration::from_secs(60));
}

#[tokio::test]
async fn _6221_憑證到期被關不是沒開放_不走長退避() {
    let mut s = server(vec![token("tok-1"), token("tok-2")], |nth, heard| if nth == 1 && heard.is_some() { vec![Do::Close(4401)] } else { vec![] }).await;
    let rig = rig(&s.base, on(), Pace { rest: |kind, _| if kind == FailKind::Refused { Duration::from_secs(300) } else { Duration::from_millis(20) }, ..pace() });
    assert_eq!(offers(&mut s, 2).await, ["tok-1", "tok-2"]);
    let logs = rig.logs.lock().unwrap();
    assert!(logs.len() == 1 && logs[0].contains("即時連線暫時不通") && logs[0].contains("4401"), "{logs:?}");
}

#[tokio::test]
async fn _6221_續期成功後排下一次_一路續下去() {
    let mut s = server(vec![token("tok-1"), token("tok-2"), token("tok-3"), token("tok-4")], |_, _| vec![]).await;
    let _rig = rig(&s.base, on(), Pace { life: Duration::from_millis(200), jitter: || 10, ..pace() });
    for want in ["tok-2", "tok-3", "tok-4"] {
        assert_eq!(renewed_with(&mut s).await, want);
    }
}

#[tokio::test]
async fn _6221_續期取不到憑證_隔一下再試_連線不斷() {
    let mut s = server(vec![token("tok-1"), (503, json!({"error": "x"})), (404, json!({"error": "x"})), token("tok-2")], |_, _| vec![]).await;
    let _rig = rig(&s.base, on(), Pace { life: Duration::from_millis(200), jitter: || 10, ..pace() });
    assert_eq!(renewed_with(&mut s).await, "tok-2");
    quiet(&mut s.gone, 50).await;
}

#[tokio::test]
async fn _6221_握手被拒_丟掉那張憑證_下次換新的() {
    let mut s = server(vec![token(REJECTED), token("tok-2")], |_, _| vec![]).await;
    let _rig = rig(&s.base, on(), pace());
    assert_eq!(offers(&mut s, 2).await, [REJECTED, "tok-2"]);
}

#[tokio::test]
async fn _6939_續期用過的憑證不拿去重連_重連再換一張() {
    let mut s = server(tokens(3), |nth, heard| if nth == 1 && heard.is_some_and(|t| t.contains("renew")) { vec![Do::Close(1000)] } else { vec![] }).await;
    let _rig = rig(&s.base, on(), Pace { life: Duration::from_millis(200), jitter: || 10, ..pace() });
    assert_eq!(offers(&mut s, 2).await, ["tok-1", "tok-3"]);
}

#[tokio::test]
async fn _6221_同一種失敗只記一行_換一種才再記() {
    let down = (503, json!({"error": "x"}));
    let mut s = server(vec![down.clone(), down.clone(), down], |_, _| vec![]).await;
    let rig = rig(&s.base, on(), pace());
    for _ in 0..6 {
        assert!(matches!(next(&mut s.seen).await, Seen::Token(_)));
    }
    let logs: Vec<String> = rig.logs.lock().unwrap().iter().filter(|l| l.contains("先照舊用門鈴")).cloned().collect();
    assert_eq!(logs.len(), 2, "{logs:?}");
    assert!(logs[0].contains("即時連線暫時不通") && logs[1].contains("後台沒有開放"), "{logs:?}");
}

#[test]
fn _6221_截圖模式不啟動連線() {
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    assert_eq!(lib.matches("link_run::start(").count(), 1, "只有一處啟動");
    let before = lib.split("link_run::start(").next().unwrap().trim_end();
    assert!(before.ends_with("if handle.state::<App>().shot.is_none() {"), "啟動要包在「不是截圖模式」裡");
}

#[tokio::test]
async fn _6939_剛換的憑證被常駐層退回_先短暫重試_連三次才當成沒開放() {
    static ASKED: Mutex<Vec<(bool, u32)>> = Mutex::new(vec![]);
    let mut s = server(vec![token(REJECTED); 4], |_, _| vec![]).await;
    let rest = |kind, n| {
        ASKED.lock().unwrap().push((kind == FailKind::Refused, n));
        Duration::from_millis(20)
    };
    let _rig = rig(&s.base, on(), Pace { rest, ..pace() });
    assert_eq!(offers(&mut s, 4).await, [REJECTED; 4]);
    assert_eq!(ASKED.lock().unwrap()[..3], [(false, 1), (false, 2), (false, 3)]);
    quiet(&mut s.seen, 1).await;
}
