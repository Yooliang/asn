use super::*;

const NOT_SENT: &str = "submit ms=3 wait=false asUser=true next=drop reason=x";
const SENT: &str = "submit ms=4085 wait=false asUser=true next=resolved";

async fn handed() -> H {
    let mut h = ready_with("busy", NEW).await;
    submitter(&mut h, vec![pending()]);
    pull(&mut h, own(1, A, true)).await;
    h
}

async fn reopen(h: H, now: u64) -> H {
    let H { core, fr, sink, work, sessions } = h;
    drop(core);
    let mut core = new_core(&fr, work.path(), sessions.path(), sink.clone(), now);
    core.refresh_roster(now).await;
    H { core, fr, sink, work, sessions }
}

#[tokio::test]
async fn 重開後外掛說沒送出_照樣告訴寄件人_只講一次() {
    let mut h = reopen(handed().await, T0 + 2_000).await;
    plugin_says(&h, "busy", T0 + 4_000, Some((1, false, NOT_SENT)));
    h.core.tick(T0 + 5_000).await;
    assert_eq!(notices(&h).len(), 1);
    assert!(notices(&h)[0].contains("沒有送進它的視窗"), "{:?}", notices(&h));
    let mut h = reopen(h, T0 + 6_000).await;
    h.core.tick(T0 + 7_000).await;
    assert_eq!((notices(&h).len(), h.said().len()), (1, 0));
}

#[tokio::test]
async fn 重開前就寫好的回報_重開後照樣核對得到() {
    let h = handed().await;
    plugin_says(&h, "busy", T0 + 1_000, Some((1, false, NOT_SENT)));
    let mut h = reopen(h, T0 + 60_000).await;
    h.core.tick(T0 + 61_000).await;
    assert_eq!(notices(&h).len(), 1);
}

#[tokio::test]
async fn 重開後外掛說送出了_安靜結案_再重開也不提() {
    let mut h = reopen(handed().await, T0 + 2_000).await;
    plugin_says(&h, "busy", T0 + 4_000, Some((1, true, SENT)));
    h.core.tick(T0 + 5_000).await;
    plugin_says(&h, "idle", T0 + 20 * MIN, None);
    let mut h = reopen(h, T0 + 20 * MIN).await;
    h.core.tick(T0 + 40 * MIN).await;
    assert!(notices(&h).is_empty() && h.said().is_empty());
}

#[tokio::test]
async fn 重開後一直沒回報_閒下來滿五分鐘照樣告訴寄件人() {
    for at in [T0, T0 + 480 * MIN] {
        let mut h = ready_with("busy", NEW).await;
        submitter(&mut h, vec![pending()]);
        plugin_says(&h, "busy", at, None);
        h.fr.put(own(1, A, true));
        h.core.pull("test", at).await;
        let mut h = reopen(h, T0 + 1_000).await;
        plugin_says(&h, "idle", T0 + 4 * MIN, None);
        h.core.tick(T0 + 4 * MIN).await;
        assert!(notices(&h).is_empty());
        h.core.tick(T0 + 6 * MIN).await;
        assert_eq!(notices(&h).len(), 1, "記的時間比現在晚也從現在算");
        assert!(notices(&h)[0].contains("可能排在選單或這一輪之後"), "{:?}", notices(&h));
    }
}

#[tokio::test]
async fn 通知還沒寄成功就重開_重開後補寄() {
    let mut h = handed().await;
    plugin_says(&h, "busy", T0 + 4_000, Some((1, false, NOT_SENT)));
    h.fr.st.lock().unwrap().notice_fail_n = 1;
    h.core.tick(T0 + 5_000).await;
    assert!(notices(&h).is_empty());
    let mut h = reopen(h, T0 + 6_000).await;
    h.core.tick(T0 + 7_000).await;
    assert_eq!(notices(&h).len(), 1);
}

#[tokio::test]
async fn 重開後前一封還沒結案_別人的信照樣排在後面() {
    let mut h = reopen(handed().await, T0 + 2_000).await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    pull(&mut h, own(2, B, true)).await;
    assert_eq!(count(&calls), 0);
    plugin_says(&h, "busy", T0 + 4_000, Some((1, true, SENT)));
    h.core.tick(T0 + 5_000).await;
    h.core.pull("test", T0 + 5_001).await;
    assert_eq!(count(&calls), 1);
}

#[tokio::test]
async fn 舊版存的已送出_沒有要等的_重開後不會多說什麼() {
    let h = ready().await;
    std::fs::write(h.work.path().join("typed-mails.json"), json!({ (uid(1)): {"state": "sent", "at": T0}, (uid(2)): {"state": "sent", "at": T0, "waiting": {"sid": 5}} }).to_string()).unwrap();
    let mut h = reopen(h, T0 + 1_000).await;
    h.core.tick(T0 + 40 * MIN).await;
    assert!(notices(&h).is_empty());
    pull(&mut h, own(1, A, true)).await;
    assert_eq!((h.said().len(), h.fr.acked()), (0, vec![uid(1)]));
}

#[tokio::test]
async fn 重開前就送進去的_同一個人又寄一封_不會誤說沒收到回報() {
    let h = handed().await;
    plugin_says(&h, "busy", T0 + 1_000, Some((1, true, SENT)));
    let mut h = reopen(h, T0 + 2_000).await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    pull(&mut h, own(2, A, true)).await;
    assert_eq!(count(&calls), 1);
    plugin_says(&h, "idle", T0 + 40 * MIN, Some((2, true, SENT)));
    h.core.tick(T0 + 40 * MIN).await;
    assert!(notices(&h).is_empty(), "{:?}", notices(&h));
}

#[tokio::test]
async fn 沒重開時_同一個人緊接著再寄一封_先看完前一封的結果() {
    let mut h = handed().await;
    plugin_says(&h, "busy", T0 + 1_000, Some((1, false, NOT_SENT)));
    submitter(&mut h, vec![SubmitOutcome::Resolved]);
    pull(&mut h, own(2, A, true)).await;
    assert_eq!(notices(&h).len(), 1);
    assert!(notices(&h)[0].contains("沒有送進它的視窗"), "{:?}", notices(&h));
}

#[tokio::test]
async fn 視窗已經關了_關之前有回報就照回報的算() {
    for (ok, detail, told) in [(true, SENT, 0), (false, NOT_SENT, 1)] {
        let h = handed().await;
        std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
        put_status(&h, json!({"state": "idle", "detail": "已結束", "plugin": NEW, "at": T0, "control": {"id": uid(1), "ok": ok, "detail": detail}}));
        let mut h = reopen(h, T0 + 600 * MIN).await;
        h.core.tick(T0 + 601 * MIN).await;
        assert_eq!(notices(&h).len(), told, "{:?}", notices(&h));
        assert!(notices(&h).iter().all(|n| n.contains("沒有送進它的視窗")), "{:?}", notices(&h));
    }
}

#[tokio::test]
async fn 還沒記成已送出或已經告知過的_重開後不會多講一次() {
    let waiting = json!({"sid": SID, "name": "T-乙", "from_node": "P", "from_agent": A, "at": T0});
    for (state, told) in [("typing", 1), ("told", 0)] {
        let h = ready().await;
        std::fs::write(h.work.path().join("typed-mails.json"), json!({ (uid(1)): {"state": state, "at": T0, "waiting": waiting} }).to_string()).unwrap();
        let mut h = reopen(h, T0 + 1_000).await;
        pull(&mut h, own(1, A, true)).await;
        h.core.tick(T0 + 40 * MIN).await;
        assert_eq!((notices(&h).len(), h.said().len()), (told, 0), "{state}");
    }
}
