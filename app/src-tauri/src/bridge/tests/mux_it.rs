//! 共用的終端服務中斷：通知本人（mux_down_notice）的整合測試。電腦端排通知檔、橋接核心下一輪呼叫後台。
use super::*;
use crate::launch::mux_watch;

fn now() -> u64 {
    crate::heartbeat::now_ms()
}

#[tokio::test]
async fn 有排通知就呼叫一次_只帶人數和有沒有接回_寄出後檔案刪掉() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let dir = h.core.cfg.work_dir.clone();
    h.core.mux_notice_tick(T0).await;
    assert!(h.fr.mux_notices().is_empty(), "沒排就不呼叫");
    mux_watch::queue_notice(&dir, 2, true, now());
    h.core.mux_notice_tick(T0).await;
    h.core.mux_notice_tick(T0 + 1_000).await;
    let n = h.fr.mux_notices();
    assert_eq!(n.len(), 1, "一次事故只呼叫一次：{n:?}");
    assert_eq!((n[0]["count"].as_u64(), n[0]["resumed"].as_bool()), (Some(2), Some(true)));
    assert!(n[0].get("name").is_none() && n[0].get("partners").is_none(), "不帶夥伴名字：{}", n[0]);
    assert!(mux_watch::read_notice(&dir).is_none());
    assert!(h.core.log.has("mux-notice count=2 resumed=true notify=sent"));
}

#[tokio::test]
async fn _2736_夥伴意外關閉的通知帶名字_太長截短_接回結果帶原因和接回的名字() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let dir = h.core.cfg.work_dir.clone();
    mux_watch::queue_crash_notice(&dir, vec!["甲".into(), "長".repeat(80)], true, now());
    h.core.crash_notice_tick(T0).await;
    let n = h.fr.mux_notices();
    assert_eq!((n[0]["count"].as_u64(), n[0]["resumed"].as_bool(), n[0]["names"][0].as_str()), (Some(2), Some(true), Some("甲")));
    assert_eq!(n[0]["names"][1].as_str().unwrap().chars().count(), 64);
    assert_eq!(mux_watch::read_crash_notice(&dir), None, "寄出後檔案刪掉");
    let at = now();
    mux_round::queue_resume_result(&dir, "crash", &["甲".to_string()], &["乙".to_string()], &[], at, &[]);
    h.core.mux_resume_notice_tick(T0).await;
    assert_eq!(h.fr.mux_resume_notices()[0], json!({ "count": 2, "resumed": 1, "failed": ["乙"], "cause": "crash", "resumed_names": ["甲"], "reasons": [], "at": at }));
}

#[tokio::test]
async fn _2736_夥伴意外關閉的通知_寄送失敗隔一分鐘再試_舊後台不重試_過了十分鐘放棄() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let dir = h.core.cfg.work_dir.clone();
    h.fr.st.lock().unwrap().mux_notice_notify = "failed".into();
    mux_watch::queue_crash_notice(&dir, vec!["甲".into()], false, now());
    h.core.crash_notice_tick(T0).await;
    h.core.crash_notice_tick(T0 + 30_000).await;
    assert_eq!(h.fr.mux_notices().len(), 1, "一分鐘內不重試");
    h.fr.st.lock().unwrap().mux_notice_status = 404;
    h.core.crash_notice_tick(T0 + 61_000).await;
    assert_eq!((h.fr.mux_notices().len(), mux_watch::read_crash_notice(&dir)), (2, None));
    mux_watch::queue_crash_notice(&dir, vec!["甲".into()], false, now() - 600_001);
    h.core.crash_notice_tick(T0 + 200_000).await;
    assert_eq!((h.fr.mux_notices().len(), mux_watch::read_crash_notice(&dir)), (2, None), "太晚的不寄");
}

#[tokio::test]
async fn 寄送失敗隔一分鐘再試_成功後停() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let dir = h.core.cfg.work_dir.clone();
    h.fr.st.lock().unwrap().mux_notice_notify = "failed".into();
    mux_watch::queue_notice(&dir, 1, false, now());
    h.core.mux_notice_tick(T0).await;
    h.core.mux_notice_tick(T0 + 30_000).await;
    assert_eq!(h.fr.mux_notices().len(), 1, "一分鐘內不重試");
    assert!(mux_watch::read_notice(&dir).is_some(), "沒寄到，檔要留著");
    h.fr.st.lock().unwrap().mux_notice_notify = "sent".into();
    h.core.mux_notice_tick(T0 + 61_000).await;
    assert_eq!(h.fr.mux_notices().len(), 2);
    assert!(mux_watch::read_notice(&dir).is_none());
}

#[tokio::test]
async fn 舊後台_參數不合_節點停用_只留本機提示_不重試() {
    for status in [404u16, 400, 403] {
        let mut h = harness(&[("T-乙", "idle")]).await;
        let dir = h.core.cfg.work_dir.clone();
        h.fr.st.lock().unwrap().mux_notice_status = status;
        mux_watch::queue_notice(&dir, 1, true, now());
        h.core.mux_notice_tick(T0).await;
        h.core.mux_notice_tick(T0 + 120_000).await;
        assert_eq!(h.fr.mux_notices().len(), 1, "{status} 不重試");
        assert!(mux_watch::read_notice(&dir).is_none());
        assert!(h.core.log.has(&format!("後台回 {status}")));
    }
}

#[tokio::test]
async fn 事故過了十分鐘還沒通知成功就放棄() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let dir = h.core.cfg.work_dir.clone();
    mux_watch::queue_notice(&dir, 1, true, now().saturating_sub(601_000));
    h.core.mux_notice_tick(T0).await;
    assert!(h.fr.mux_notices().is_empty());
    assert!(mux_watch::read_notice(&dir).is_none());
}

use crate::launch::mux_watch::{Observed, Watch, STATE_FILE};
use crate::launch::watch_ledger::write_state;

const M1: (u32, u64) = (100, 1_000);
const M2: (u32, u64) = (200, 2_000);

/// 監看看到的這幾位：代號和收發橋名單上的同一位
fn obs(h: &H, live: Option<(u32, u64)>, labels: &[&str]) -> Observed {
    Observed { live, partners: labels.iter().map(|l| h.core.test_member(l)).collect(), stopped: None, ..Default::default() }
}

#[tokio::test]
async fn 共用終端服務剛掛_監看還沒下結論_信先留著不退回_也不先說服務中斷_夥伴接回來就依序送() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    // 監看最近一輪還看到 T-丙 在共用終端服務裡
    let mut w = Watch::default();
    w.tick(&obs(&h, Some(M1), &["T-丙"]), now());
    write_state(&h.core.cfg.work_dir.join(STATE_FILE), &mut w, now());
    // 終端服務掛了：T-丙 的視窗不見
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    h.core.refresh_roster(T0 + 5_000).await;
    h.core.mux_notice_tick(T0 + 10_000).await;
    h.fr.put(mail(1, json!({"to_agent": "T-丙"})));
    h.core.pull("test", T0 + 11_000).await;
    assert!(h.said().is_empty(), "它不在：不送");
    assert!(h.fr.acked().is_empty(), "不 ack，信還在後台信箱");
    assert!(notice_bodies(&h).iter().all(|b| !b.contains("找不到")), "不退回：{:?}", notice_bodies(&h));
    assert!(notice_bodies(&h).iter().all(|b| !b.contains("中斷")), "還沒確定就不說服務中斷（也可能是夥伴自己結束了）：{:?}", notice_bodies(&h));
    // 接回來
    put_session(h.sessions.path(), 5009, "T-丙", "idle", 50);
    h.core.refresh_roster(T0 + 60_000).await;
    h.core.pull("test", T0 + 61_000).await;
    assert!(h.said().iter().any(|t| t.contains(&format!("id={}", uid(1)))), "接回來就送出：{:?}", h.said());
}

/// #2479：目錄裡同一個位址還有舊紀錄（同名另開過），終端服務裡那一位不見了，寄給它的信照樣先留著
#[tokio::test]
async fn _2479_同名另開過_終端服務剛掛_信照樣先留著() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    h.core.refresh_roster(T0 + 1_000).await;
    put_session(h.sessions.path(), 5009, "T-丙", "idle", 50);
    h.core.refresh_roster(T0 + 2_000).await;
    let mut w = Watch::default();
    w.tick(&obs(&h, Some(M1), &["T-丙"]), now());
    write_state(&h.core.cfg.work_dir.join(STATE_FILE), &mut w, now());
    std::fs::remove_file(h.sessions.path().join("5009.json")).unwrap();
    h.core.refresh_roster(T0 + 5_000).await;
    h.core.mux_notice_tick(T0 + 10_000).await;
    h.fr.put(mail(1, json!({"to_agent": "T-丙"})));
    h.core.pull("test", T0 + 11_000).await;
    assert!(h.fr.acked().is_empty(), "信還在後台信箱：{:?}", notice_bodies(&h));
    assert!(h.core.log.has("checking"), "照終端監看的名單留信");
}

#[tokio::test]
async fn 確定中斷了才跟寄件人說服務中斷() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    let mut w = Watch::default();
    w.tick(&obs(&h, Some(M1), &["T-丙"]), now());
    assert!(w.tick(&obs(&h, Some(M2), &[]), now() + 30_000).is_some());
    write_state(&h.core.cfg.work_dir.join(STATE_FILE), &mut w, now());
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    h.core.refresh_roster(T0 + 5_000).await;
    h.core.mux_notice_tick(T0 + 10_000).await;
    h.fr.put(mail(1, json!({"to_agent": "T-丙"})));
    h.core.pull("test", T0 + 11_000).await;
    let note: Vec<String> = notice_bodies(&h).into_iter().filter(|b| b.contains("先留著") && b.contains("T-丙")).collect();
    assert_eq!(note.len(), 1, "寄件人收到一次說明：{:?}", notice_bodies(&h));
    assert!(note[0].contains("共用終端服務中斷了") && note[0].contains("12 小時"), "{}", note[0]);
}

#[tokio::test]
async fn 夥伴自己結束_下一輪監看就不在名單上_信馬上退回找不到_不說服務中斷() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    let file = h.core.cfg.work_dir.join(STATE_FILE);
    let mut w = Watch::default();
    w.tick(&obs(&h, Some(M1), &["T-乙", "T-丙"]), now());
    write_state(&file, &mut w, now());
    // T-丙 自己 /exit：視窗不見；寄來的信先留著，但不說服務中斷
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    h.core.refresh_roster(T0 + 5_000).await;
    h.core.mux_notice_tick(T0 + 10_000).await;
    h.fr.put(mail(1, json!({"to_agent": "T-丙"})));
    h.core.pull("test", T0 + 11_000).await;
    assert!(h.fr.acked().is_empty());
    assert!(notice_bodies(&h).iter().all(|b| !b.contains("中斷")), "{:?}", notice_bodies(&h));
    // 下一輪監看收掉已結束的窗格：同一個服務、名單上沒有 T-丙
    assert!(w.tick(&obs(&h, Some(M1), &["T-乙"]), now() + 30_000).is_none(), "不是事故");
    write_state(&file, &mut w, now());
    h.core.mux_notice_tick(T0 + 40_000).await;
    h.core.pull("test", T0 + 41_000).await;
    assert!(notice_bodies(&h).iter().any(|b| b.contains("T-丙") && b.contains("找不到")), "退回找不到：{:?}", notice_bodies(&h));
    assert!(notice_bodies(&h).iter().all(|b| !b.contains("中斷")));
    assert_eq!(h.fr.acked().len(), 1, "退回後 ack");
}

#[tokio::test]
async fn 收發室重開前在線_但它是自己結束的_信馬上退回找不到_不說還沒接回來() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    // 重開前 T-丙 在線（記得它），重開時發現它自己結束了
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    restart_with_known(&mut h, &["T-乙", "T-丙"], T0 + 1_000).await;
    let mut w = Watch::default();
    w.note_exited(&[h.core.test_member("T-丙")], now());
    write_state(&h.core.cfg.work_dir.join(STATE_FILE), &mut w, now());
    h.core.refresh_roster(T0 + 5_000).await;
    h.core.mux_notice_tick(T0 + 10_000).await;
    h.fr.put(mail(1, json!({"to_agent": "T-丙"})));
    h.core.pull("test", T0 + 11_000).await;
    assert!(notice_bodies(&h).iter().any(|b| b.contains("T-丙") && b.contains("找不到")), "{:?}", notice_bodies(&h));
    assert!(notice_bodies(&h).iter().all(|b| !b.contains("還沒接回") && !b.contains("中斷")), "{:?}", notice_bodies(&h));
    assert_eq!(h.fr.acked().len(), 1);
    assert!(h.core.log.has("exited on its own"));
}

#[tokio::test]
async fn 收發室剛開好就有信_那時還不知道它自己結束了_不先說先留著_之後只退回找不到() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    restart_with_known(&mut h, &["T-乙", "T-丙"], T0).await;
    // 收發室剛開好 2 秒，信就到了：監看還沒寫出「自己結束的」名單
    h.fr.put(mail(1, json!({"to_agent": "T-丙"})));
    h.core.pull("test", T0 + 2_000).await;
    assert!(h.fr.acked().is_empty(), "還不確定：信先留著");
    assert!(notice_bodies(&h).is_empty(), "也先不通知寄件人：{:?}", notice_bodies(&h));
    // 幾秒後監看寫出名單、收發室讀到
    let mut w = Watch::default();
    w.note_exited(&[h.core.test_member("T-丙")], now());
    write_state(&h.core.cfg.work_dir.join(STATE_FILE), &mut w, now());
    h.core.mux_notice_tick(T0 + 6_000).await;
    h.core.pull("test", T0 + 8_000).await;
    let notes = notice_bodies(&h);
    assert!(notes.iter().any(|b| b.contains("T-丙") && b.contains("找不到")), "{notes:?}");
    assert!(notes.iter().all(|b| !b.contains("先留著") && !b.contains("還沒接回")), "寄件人只收到一種說法：{notes:?}");
    assert_eq!(h.fr.acked(), vec![uid(1)]);
}

#[tokio::test]
async fn 收發室重開前在線_還沒接回的_照舊先留著() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    restart_with_known(&mut h, &["T-乙", "T-丙"], T0 + 1_000).await;
    h.core.refresh_roster(T0 + 5_000).await;
    h.core.mux_notice_tick(T0 + 10_000).await;
    h.fr.put(mail(1, json!({"to_agent": "T-丙"})));
    h.core.pull("test", T0 + 11_000).await;
    assert!(h.fr.acked().is_empty(), "沒有確定結束：照舊留著");
    assert!(h.core.log.has("window not back yet after restart"));
}

#[tokio::test]
async fn 事故後還沒接回來的夥伴_消失超過五分鐘也不會被忘掉_信照樣留著() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    let waiting = h.core.test_member("T-丙").id;
    let mut w = Watch::default();
    w.tick(&obs(&h, Some(M1), &["T-丙"]), now());
    // 換成新的終端服務、夥伴都不在：事故，記成還沒接回來
    assert!(w.tick(&obs(&h, Some(M2), &[]), now() + 30_000).is_some());
    write_state(&h.core.cfg.work_dir.join(STATE_FILE), &mut w, now());
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    h.core.refresh_roster(T0 + 5_000).await;
    h.core.mux_notice_tick(T0 + 6_000).await;
    // 超過 FORGET_AFTER_MS（5 分鐘）：本來會當成本人關掉而忘掉、之後信就退回
    h.core.refresh_roster(T0 + 700_000).await;
    h.core.mux_notice_tick(T0 + 701_000).await;
    let saved = crate::bridge::known::Known::load(&h.work.path().join(crate::bridge::known::KNOWN_FILE), T0 + 701_000);
    assert!(saved.contains(&waiting), "還沒接回來的不能被忘掉");
    h.fr.put(mail(1, json!({"to_agent": "T-丙"})));
    h.core.pull("test", T0 + 702_000).await;
    assert!(h.fr.acked().is_empty() && notice_bodies(&h).iter().all(|b| !b.contains("找不到")), "{:?}", notice_bodies(&h));
}

#[tokio::test]
async fn 本人自己關掉的視窗_不在監看名單裡_照原本的做法退回() {
    let mut h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    // 沒有監看狀態檔（或監看沒看過它）
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    h.core.refresh_roster(T0 + 5_000).await;
    h.core.mux_notice_tick(T0 + 10_000).await;
    h.fr.put(mail(1, json!({"to_agent": "T-丙"})));
    h.core.pull("test", T0 + 11_000).await;
    assert!(notice_bodies(&h).iter().any(|b| b.contains("T-丙")) && h.fr.acked().len() == 1, "照原本的做法退回並 ack：{:?}", notice_bodies(&h));
}

// ---- #1818：接回結果通知（斷了幾位、接回幾位、誰沒接回）----

use crate::launch::mux_round;

#[tokio::test]
async fn t1818_接回做完_請後台寄結果_帶人數和沒接回的名字_寄出後檔案刪掉() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let dir = h.core.cfg.work_dir.clone();
    h.core.mux_resume_notice_tick(T0).await;
    assert!(h.fr.mux_resume_notices().is_empty(), "沒排就不呼叫");
    mux_round::queue_resume_notice(&dir, 3, &["丙".to_string()], now(), &[]);
    h.core.mux_resume_notice_tick(T0).await;
    h.core.mux_resume_notice_tick(T0 + 1_000).await;
    let n = h.fr.mux_resume_notices();
    assert_eq!(n.len(), 1, "一次只呼叫一次：{n:?}");
    assert_eq!((n[0]["count"].as_u64(), n[0]["resumed"].as_u64()), (Some(3), Some(2)));
    assert_eq!(n[0]["failed"], json!(["丙"]));
    assert!(mux_round::read_resume_notice(&dir).is_none());
    assert!(h.core.log.has("mux-resume-notice count=3 resumed=2 failed=1 notify=sent"));
}

#[tokio::test]
async fn t1818_接回結果_寄送失敗隔一分鐘再試_舊後台不重試_過一小時放棄() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let dir = h.core.cfg.work_dir.clone();
    h.fr.st.lock().unwrap().mux_notice_notify = "failed".into();
    mux_round::queue_resume_notice(&dir, 2, &[], now(), &[]);
    h.core.mux_resume_notice_tick(T0).await;
    h.core.mux_resume_notice_tick(T0 + 30_000).await;
    assert_eq!(h.fr.mux_resume_notices().len(), 1, "一分鐘內不重試");
    assert!(mux_round::read_resume_notice(&dir).is_some(), "沒寄到，檔留著");
    h.fr.st.lock().unwrap().mux_notice_notify = "sent".into();
    h.core.mux_resume_notice_tick(T0 + 61_000).await;
    assert_eq!(h.fr.mux_resume_notices().len(), 2);
    assert!(mux_round::read_resume_notice(&dir).is_none());
    // 舊後台沒這個動作：只留本機紀錄、不重試
    let mut old = harness(&[("T-乙", "idle")]).await;
    let dir = old.core.cfg.work_dir.clone();
    old.fr.st.lock().unwrap().mux_resume_status = 404;
    mux_round::queue_resume_notice(&dir, 1, &[], now(), &[]);
    old.core.mux_resume_notice_tick(T0).await;
    old.core.mux_resume_notice_tick(T0 + 120_000).await;
    assert_eq!(old.fr.mux_resume_notices().len(), 1);
    assert!(mux_round::read_resume_notice(&dir).is_none());
    let mut late = harness(&[("T-乙", "idle")]).await;
    let dir = late.core.cfg.work_dir.clone();
    mux_round::queue_resume_notice(&dir, 1, &[], now().saturating_sub(3_601_000), &[]);
    late.core.mux_resume_notice_tick(T0).await;
    assert!(late.fr.mux_resume_notices().is_empty());
    assert!(mux_round::read_resume_notice(&dir).is_none());
}

#[tokio::test]
async fn t1818_接回結果_名字超長或空白_整理過再寄_寄得出去() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let dir = h.core.cfg.work_dir.clone();
    let long = "長".repeat(100);
    mux_round::queue_resume_notice(&dir, 3, &[long.clone(), "".to_string(), "  ".to_string()], now(), &[]);
    h.core.mux_resume_notice_tick(T0).await;
    let n = h.fr.mux_resume_notices();
    assert_eq!(n.len(), 1);
    let names: Vec<String> = n[0]["failed"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    assert_eq!(names[0], format!("{}…", "長".repeat(63)), "超過 64 字截短加…");
    assert!(names[0].encode_utf16().count() <= 64);
    assert_eq!(&names[1..], ["未命名夥伴", "未命名夥伴"], "空的寫未命名夥伴");
    assert!(mux_round::read_resume_notice(&dir).is_none(), "寄出後檔案刪掉");
}

#[tokio::test]
async fn _8871_接回結果的名字太長_表情不切一半() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let dir = h.core.cfg.work_dir.clone();
    mux_round::queue_resume_notice(&dir, 1, &["👍🏽".repeat(40)], now(), &[]);
    h.core.mux_resume_notice_tick(T0).await;
    assert_eq!(h.fr.mux_resume_notices()[0]["failed"], json!([format!("{}…", "👍🏽".repeat(15))]));
}

#[tokio::test]
async fn _3681_整台重開機的接回通知帶原因_接回名字_沒接回名字_原因種類_完成時間() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let dir = h.core.cfg.work_dir.clone();
    let at = now();
    mux_round::queue_resume_result(&dir, "reboot", &["甲".to_string(), "丙".to_string()], &["乙".to_string()], &["login", "launch"], at, &[]);
    h.core.mux_resume_notice_tick(T0).await;
    let n = h.fr.mux_resume_notices();
    assert_eq!(n.len(), 1, "同一波合成一則：{n:?}");
    assert_eq!(n[0], json!({ "count": 3, "resumed": 2, "failed": ["乙"], "cause": "reboot", "resumed_names": ["甲", "丙"], "reasons": ["login", "launch"], "at": at }));
    assert!(mux_round::read_resume_notice(&dir).is_none(), "寄出後檔案刪掉");
}

#[tokio::test]
async fn _3681_重開機通知的名字也整理過_太長截短_空的補名字_終端服務中斷的通知不帶新欄位() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let dir = h.core.cfg.work_dir.clone();
    let long = "長".repeat(80);
    mux_round::queue_resume_result(&dir, "reboot", &[long, "  ".to_string()], &[], &[], now(), &[]);
    h.core.mux_resume_notice_tick(T0).await;
    let n = h.fr.mux_resume_notices();
    let names = n[0]["resumed_names"].as_array().unwrap();
    assert_eq!(names[0].as_str().unwrap().chars().count(), 64);
    assert_eq!(names[1], "未命名夥伴");
    mux_round::queue_resume_notice(&dir, 2, &["丙".to_string()], now(), &[]);
    h.core.mux_resume_notice_tick(T0 + 120_000).await;
    let old = &h.fr.mux_resume_notices()[1];
    for key in ["cause", "resumed_names", "reasons", "at"] {
        assert!(old.get(key).is_none(), "{key} 不該出現在終端服務中斷的通知：{old}");
    }
}

#[tokio::test]
async fn _2498_接回通知帶被改回存檔名的名字_整理過_沒有就不多欄位() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let dir = h.core.cfg.work_dir.clone();
    let long = "長".repeat(80);
    mux_round::queue_resume_notice(&dir, 2, &[], now(), &["乙".to_string(), long, "  ".to_string()]);
    h.core.mux_resume_notice_tick(T0).await;
    mux_round::queue_resume_result(&dir, "reboot", &["甲".to_string()], &[], &[], now(), &["甲".to_string()]);
    h.core.mux_resume_notice_tick(T0 + 120_000).await;
    mux_round::queue_resume_notice(&dir, 1, &[], now(), &[]);
    h.core.mux_resume_notice_tick(T0 + 240_000).await;
    let n = h.fr.mux_resume_notices();
    let first = n[0]["renamed"].as_array().unwrap();
    assert_eq!((first[0].as_str(), first[1].as_str().unwrap().chars().count(), first[2].as_str()), (Some("乙"), 64, Some("未命名夥伴")));
    assert_eq!(n[1]["renamed"], json!(["甲"]));
    assert!(n[2].get("renamed").is_none(), "沒有被改回就不多欄位：{}", n[2]);
}
