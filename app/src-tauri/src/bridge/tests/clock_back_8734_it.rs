use super::*;

const H8: u64 = 8 * 3_600_000;

#[tokio::test]
async fn 時間往回調_卡住的轉交照樣兩分鐘逾時_後面的信接著送() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.cfg.one_per_turn = true;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", T0 + H8).await;
    h.fr.put(mail(2, json!({})));
    h.core.pull("test", T0 + H8 + 1_000).await;
    assert_eq!(said_ids(&h), vec![uid(1)]);
    h.core.clock_back(H8, T0);
    h.core.tick(T0 + 119_000).await;
    assert!(h.fr.sent().is_empty(), "從往回調那一刻重新算，不提早");
    h.core.tick(T0 + 121_000).await;
    assert_eq!(h.fr.sent()[0]["body"], "轉交給 T-乙 逾時（收發室沒有完成轉交）");
    h.core.pull("test", T0 + 121_001).await;
    assert_eq!(said_ids(&h), vec![uid(1), uid(2)]);
}

#[tokio::test]
async fn 時間往回調_沒回信的滿五分鐘照樣提醒() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0 + H8).await;
    h.core.clock_back(H8, T0);
    let nudged = |h: &H| h.said().iter().any(|t| t.contains("（收發室提醒）"));
    h.core.tick(T0 + 299_000).await;
    assert!(!nudged(&h));
    h.core.tick(T0 + 301_000).await;
    assert!(nudged(&h), "{:?}", h.said());
}

#[tokio::test]
async fn 時鐘快的時候記的等信時間_調回來後重開也從現在算() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0 + H8).await;
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0);
    h.core.refresh_roster(T0).await;
    h.core.trim_waits(T0);
    h.core.tick(T0 + 301_000).await;
    assert!(h.said().iter().any(|t| t.contains("（收發室提醒）")), "{:?}", h.said());
}

#[tokio::test]
async fn 信停在佇列時特地往後延的一天_時間往回調或重開都不縮短() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0).await;
    h.core.on_engine_event(crate::bridge::engines::EngineEvent::Held(uid(1), crate::bridge::engines::Hold::Closed), T0).await;
    let day = h.core.cfg.late_keep_ms;
    h.core.trim_waits(T0 + 1_000);
    assert_eq!(h.core.pending[0].t, T0 + day);
    h.core.clock_back(H8, T0 - H8);
    assert_eq!(h.core.pending[0].t, T0 - H8 + day);
    h.core.tick(T0 - H8 + 700_000).await;
    assert!(!h.said().iter().any(|t| t.contains("（收發室提醒）")), "{:?}", h.said());
}

#[tokio::test]
async fn 時間往回調_一直傳不上去的橫幅照樣出現() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let (roster, partner) = (h.core.roster_health(), h.core.partner_health());
    h.core.note_roster_post(false, T0 + H8);
    h.core.note_partner_fail("partner_sync HTTP 500 internal", T0 + H8);
    h.core.clock_back(H8, T0);
    h.core.note_roster_post(false, T0 + 1_800_000);
    h.core.note_partner_fail("partner_sync HTTP 500 internal", T0 + 1_800_000);
    assert!(roster.failing() && partner.failing());
}

#[tokio::test]
async fn 時間往回調_關掉的視窗照樣五分鐘後就不等它() {
    let mut h = harness(&[("T-甲", "idle"), ("T-乙", "idle")]).await;
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    h.core.refresh_roster(T0 + H8).await;
    assert_eq!(h.core.name_tables().missing, ["T-乙"]);
    h.core.clock_back(H8, T0);
    h.core.refresh_roster(T0 + 301_000).await;
    assert!(h.core.name_tables().missing.is_empty() && !h.core.name_tables().known.contains(&"T-乙".to_string()));
}

#[tokio::test]
async fn 時間往回調_沒寫收件人的信照樣告訴寄件人() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    for (n, at) in [(1, T0 + H8 - 200_000), (2, T0 + H8)] {
        h.fr.put(mail(n, json!({"to_agent": null})));
        h.core.pull("test", at).await;
        h.core.tick(at).await;
    }
    h.core.clock_back(H8, T0);
    h.core.tick(T0 + 200_000).await;
    assert_eq!(h.fr.sent().len(), 1, "{:?}", h.fr.sent());
    h.fr.put(mail(3, json!({"to_agent": null})));
    h.core.pull("test", T0 + 900_000).await;
    h.core.tick(T0 + 900_000 + 200_000).await;
    assert_eq!(h.fr.sent().len(), 2, "隔滿十分鐘可以再說明");
}

fn put_sent_mark(h: &H, at: u64) {
    let dir = h.work.path().join("sent");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(crate::bridge::core::sent_mark_name("T-乙", "W", "W-政策")), at.to_string()).unwrap();
}

#[tokio::test]
async fn 時間往回調_轉交以前寄過的信不當成已經回了_照樣提醒() {
    for reopen in [false, true] {
        let mut h = harness(&[("T-乙", "idle")]).await;
        put_sent_mark(&h, T0 + H8 - 600_000);
        h.forward(mail(1, json!({})), T0 + H8).await;
        if reopen {
            h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0);
            h.core.refresh_roster(T0).await;
            h.core.trim_waits(T0);
        } else {
            h.core.clock_back(H8, T0);
        }
        h.core.tick(T0 + 301_000).await;
        assert!(h.said().iter().any(|t| t.contains("（收發室提醒）")), "{reopen} {:?}", h.said());
    }
}

#[tokio::test]
async fn 時間往回調_轉交以後真的寄過的_照樣算回了_不提醒() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0 + H8).await;
    put_sent_mark(&h, T0 + H8 + 30_000);
    h.core.clock_back(H8, T0 + 60_000);
    h.core.tick(T0 + 400_000).await;
    h.core.tick(T0 + 700_000).await;
    assert!(h.core.pending.is_empty());
    assert!(!h.said().iter().any(|t| t.contains("（收發室提醒）")), "{:?}", h.said());
}

#[tokio::test]
async fn 時間往回調_沒寫收件人的那封滿三分鐘就告訴寄件人() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({"to_agent": null})));
    h.core.pull("test", T0 + H8).await;
    h.core.clock_back(H8, T0);
    h.core.tick(T0 + 170_000).await;
    assert!(h.fr.sent().is_empty());
    h.core.tick(T0 + 200_000).await;
    assert_eq!(h.fr.sent().len(), 1);
}

#[tokio::test]
async fn 時間往回調_等遲到回覆的照樣一天就收掉() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.forward(mail(1, json!({})), T0 + H8).await;
    h.core.tick(T0 + H8 + 700_000).await;
    assert_eq!(h.core.pending[0].state, State::Notified);
    h.core.clock_back(H8, T0);
    h.core.tick(T0 + h.core.cfg.late_keep_ms + 1_000).await;
    assert!(h.core.pending.is_empty());
}

#[tokio::test]
async fn 時間往回調_又停在登入畫面_隔滿半小時照樣通知本人() {
    use crate::bridge::login_alert::LOGIN_GAP_MS;
    let mut h = harness(&[("T-乙", "idle")]).await;
    let wins = h.core.login_wins(&["T-乙".to_string()]);
    h.core.login_notice_send(T0 + H8, &wins).await;
    h.core.clock_back(H8, T0);
    h.core.login_notice_send(T0 + 300_000, &[]).await;
    h.core.login_notice_send(T0 + LOGIN_GAP_MS - 1, &wins).await;
    assert_eq!(h.fr.wait_notices().len(), 1);
    h.core.login_notice_send(T0 + LOGIN_GAP_MS, &wins).await;
    assert_eq!(h.fr.wait_notices().len(), 2);
}

#[tokio::test]
async fn 時間往回調_寄出記號讀不了就寫進記錄_沒有資料夾不算() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.clock_back(H8, T0);
    assert!(!h.core.log.has("sent marks not checked"));
    std::fs::write(h.work.path().join("sent"), "").unwrap();
    h.core.clock_back(H8, T0);
    assert!(h.core.log.has("sent marks not checked"));
}
