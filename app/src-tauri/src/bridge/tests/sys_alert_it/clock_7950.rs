use super::*;


#[tokio::test]
async fn 時間往回調_沒寄成的告警馬上再寄_新的告警馬上讀到() {
    const H8: u64 = 8 * HOUR;
    let mut r = rig("room_1").await;
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 60_000, "active", 1) }));
    script(&r, &[(500, "")]);
    r.h.core.tick(T0 + H8).await;
    assert_eq!(reqs(&r).len(), 1);
    r.h.core.clock_back(H8, T0);
    r.h.core.tick(T0 + 1_000).await;
    assert_eq!(reqs(&r).len(), 2);
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 60_000, "active", 1), "post-failed": entry("x", T0, "active", 1) }));
    r.h.core.tick(T0 + H8).await;
    assert_eq!(reqs(&r).len(), 3);
    write_alerts(&r.alert, json!({ "prep-failed": entry("x", T0, "active", 1) }));
    r.h.core.clock_back(H8, T0);
    r.h.core.tick(T0 + 2_000).await;
    assert_eq!(reqs(&r).len(), 4);
}

#[tokio::test]
async fn 重開時_告警等太久的馬上再寄_正常的間隔不動() {
    for (wait, sent) in [(8 * HOUR, 1), (HOUR, 0)] {
        let mut r = rig("room_1").await;
        write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 60_000, "active", 1) }));
        let saved = json!({ "v": 1, "items": { "daemon-dead": { "first_at": iso(T0 - 60_000), "first_ms": T0 - 60_000, "state": "pending", "tries": 4, "next_try_at": T0 + wait, "first_try_at": T0, "sent_at": 0, "room": "", "cleared": false } } });
        std::fs::write(r.h.work.path().join(SENT_FILE), saved.to_string()).unwrap();
        r.h.core.tick(T0).await;
        assert_eq!(reqs(&r).len(), sent, "{wait}");
    }
}
