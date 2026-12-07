//! 轉交連換 3 輪還是被擋之後，信不丟、退避重試、最後才放棄（#2945 ①）。假後端、假 worker、假時鐘，全是假資料。
use super::*;
use crate::bridge::forward_gate;

const SECRET: &str = "機密內文-不可進記錄";
/// 領隊 2026-12-08 定稿的兩句（測試直接寫原文，改字時兩邊一起改）
const FIRST: &str = "你寄給「T-乙」的信轉交失敗，對方還沒收到；ASN 會自動再試，不用重寄。";
const FINAL: &str = "你寄給「T-乙」的信多次轉交失敗，對方沒有收到；需要的話請重寄或改用其他方式聯絡。";
/// 第 1 次失敗後 1 分鐘、再 5 分鐘、之後每 10 分鐘；共 6 次
const DELAYS: [u64; 6] = [60_000, 300_000, 600_000, 600_000, 600_000, 600_000];

async fn denied(core: &mut Core, tid: &str, now: u64) {
    let why = forward_gate::no_id_reason("[RELAY 來信] 沒有編號");
    let call = json!({"type": "assistant", "message": {"model": "claude-haiku", "content": [{"type": "tool_use", "id": tid, "name": "SendMessage", "input": {"to": "T-乙", "message": "x", "summary": "s"}}]}});
    let result = json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "is_error": true, "content": format!("PreToolUse:SendMessage hook blocking error: {why}")}]}});
    core.on_worker_line(WorkerLine::Line(call.to_string()), now).await;
    core.on_worker_line(WorkerLine::Line(result.to_string()), now).await;
}

/// 同一原因連續被擋 3 次
async fn deny3(h: &mut H, now: u64) {
    for i in 0..3 {
        denied(&mut h.core, &format!("toolu_d{now}_{i}"), now).await;
    }
}

/// 舊 worker 結束、新的起來（起來時橋把轉交中的信照原文重送）
async fn respawn(h: &mut H, now: u64, n: u32) {
    h.core.on_worker_line(WorkerLine::Exited(None), now).await;
    h.core.on_worker_line(WorkerLine::Started(n), now + 1).await;
}

fn forwards_of_1(h: &H) -> usize {
    h.said().iter().filter(|t| t.starts_with("[BRIDGE-FORWARD") && t.lines().next().unwrap().contains(&format!("id={} ", uid(1)))).count()
}

fn count_of(h: &H, what: &str) -> usize {
    notice_bodies(h).iter().filter(|b| b.contains(what)).count()
}

async fn rig() -> H {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({"body": SECRET})));
    h.core.pull("test", T0).await;
    assert_eq!(h.core.pending.len(), 1);
    h
}

/// 連換 3 輪、新的 worker 又被擋 3 次＝停止換輪。回停止的時間：離最後一次重送約 99 秒，之後再過 21 秒就是舊的逾時點
async fn to_stop(h: &mut H) -> u64 {
    let mut t = T0 + 1_000;
    for i in 0..3 {
        deny3(h, t).await;
        respawn(h, t + 10, 2 + i).await;
        t += 100;
    }
    let stop = T0 + 100_000;
    deny3(h, stop).await;
    h.sink.killed.store(false, Ordering::SeqCst);
    stop
}

/// 第 k 次重試：到時間前一刻不動，到時間換新 worker，新 worker 起來後照橋存的原文重送一次
async fn launch(h: &mut H, due: u64, k: u32) {
    h.core.tick(due - 1).await;
    assert!(!h.sink.killed.load(Ordering::SeqCst), "第 {k} 次：還沒到時間不能動");
    let before = forwards_of_1(h);
    h.core.tick(due).await;
    assert!(h.sink.killed.load(Ordering::SeqCst), "第 {k} 次：到時間換新 worker");
    h.sink.killed.store(false, Ordering::SeqCst);
    respawn(h, due + 1, 20 + k).await;
    assert_eq!(forwards_of_1(h), before + 1, "第 {k} 次：照原文重送一次");
    let last = h.said().last().cloned().unwrap();
    assert!(last.contains(SECRET) && last.lines().next().unwrap().contains(&uid(1)), "重送的是橋存的原文：{last}");
}

#[tokio::test]
async fn 連換三輪失敗後信還在_沒被逾時丟掉_沒_ack_寄件人只收到第一則一次() {
    let mut h = rig().await;
    let stop = to_stop(&mut h).await;
    assert_eq!(count_of(&h, FIRST), 1, "進入待重試：寄件人收到第一則：{:?}", notice_bodies(&h));
    assert!(h.core.log.has("ERROR forward-gate-rotate-stop"), "原有的停止換輪紀錄照舊");
    // 離最後一次重送已超過 120 秒：舊做法在這裡走「轉交逾時」通知、ack、把信丟掉
    h.core.tick(T0 + 130_000).await;
    h.core.tick(T0 + 150_000).await;
    assert!(T0 + 150_000 < stop + DELAYS[0], "還沒到第一次重試的時間");
    assert_eq!(h.core.pending.len(), 1, "信還在");
    assert_eq!(h.core.pending[0].state, State::Forwarding);
    assert!(!h.fr.acked().contains(&uid(1)), "沒 ack：信留在信箱");
    assert!(!h.core.log.has("forward-fail kind=mail-timeout") && count_of(&h, "逾時") == 0, "沒有轉交逾時通知：{:?}", notice_bodies(&h));
    assert_eq!(count_of(&h, FIRST), 1, "第一則只發一次");
    assert_eq!(count_of(&h, FINAL), 0);
    assert!(!h.core.log.has(SECRET));
}

#[tokio::test]
async fn 退避時程_第_1_2_3_4_5_6_次分別在_1_5_10_10_10_10_分鐘後_每次換新_worker_用完才_ack_並通知一次() {
    let mut h = rig().await;
    let stop = to_stop(&mut h).await;
    let mut due = stop + DELAYS[0];
    for k in 1..=6u32 {
        launch(&mut h, due, k).await;
        assert_eq!(h.core.retry_tries(&uid(1)), Some(k as usize));
        assert_eq!(h.core.pending.len(), 1, "第 {k} 次重試期間信仍在");
        assert!(!h.fr.acked().contains(&uid(1)));
        let failed_at = due + 10_000;
        deny3(&mut h, failed_at).await; // 新的 worker 又連續被擋 3 次＝這一次重試也失敗
        if k < 6 {
            due = failed_at + DELAYS[k as usize];
            h.core.tick(due - 1).await;
            assert!(!h.sink.killed.load(Ordering::SeqCst), "失敗後要等滿 {} 秒", DELAYS[k as usize] / 1000);
        } else {
            h.core.tick(failed_at + 1).await;
            // 6 次用完：ack、寄件人收到最終通知一次
            assert!(h.fr.acked().contains(&uid(1)), "用完才 ack");
            assert!(h.core.pending.is_empty(), "從待處理拿掉");
            assert_eq!(count_of(&h, FINAL), 1);
            assert_eq!(count_of(&h, FIRST), 1, "第一則自始至終只一次");
            assert!(h.core.log.has("forward-fail kind=mail-retry-exhausted") && h.core.log.has("all 6 retries failed"));
            // 之後不再重試、不再通知
            h.core.tick(failed_at + 3_600_000).await;
            h.core.tick(failed_at + 7_200_000).await;
            assert!(!h.sink.killed.load(Ordering::SeqCst), "用盡後不再換 worker");
            assert_eq!(count_of(&h, FINAL), 1);
            assert_eq!(h.fr.acked().iter().filter(|i| **i == uid(1)).count(), 1, "只 ack 一次");
        }
    }
    assert!(h.core.log.count("forward-retry id=") >= 6);
}

#[tokio::test]
async fn 待重試中途收到_sent_信算送出去了_從此不再重試() {
    let mut h = rig().await;
    let stop = to_stop(&mut h).await;
    worker_ok(&mut h.core, &uid(1), stop + 5_000).await; // 等待期間，舊對話的那次送出其實成功了
    assert_eq!(h.core.pending[0].state, State::Waiting);
    assert!(h.fr.acked().contains(&uid(1)), "正常 ack");
    assert_eq!(h.core.retry_tries(&uid(1)), None);
    let n = forwards_of_1(&h);
    for k in 0..8u64 {
        h.core.tick(stop + 60_000 + k * 600_000).await;
    }
    assert!(!h.sink.killed.load(Ordering::SeqCst), "不換 worker");
    assert_eq!(forwards_of_1(&h), n, "不重送");
    assert_eq!(count_of(&h, FINAL), 0, "沒有最終失敗通知");
}

#[tokio::test]
async fn 重試進行中收到_sent_也一樣_永不再重試() {
    let mut h = rig().await;
    let stop = to_stop(&mut h).await;
    let due = stop + DELAYS[0];
    launch(&mut h, due, 1).await;
    worker_ok(&mut h.core, &uid(1), due + 5_000).await;
    assert_eq!(h.core.retry_tries(&uid(1)), None);
    let n = forwards_of_1(&h);
    // 就算之後又被擋三次（停止換輪那條路再走一遍），也不會把這封再放進待重試
    deny3(&mut h, due + 10_000).await;
    for k in 0..8u64 {
        h.core.tick(due + 20_000 + k * 600_000).await;
    }
    assert_eq!(h.core.retry_tries(&uid(1)), None);
    assert_eq!(forwards_of_1(&h), n);
    assert_eq!(count_of(&h, FINAL), 0);
}

#[tokio::test]
async fn 重試送出後一直沒有結果_超過轉交逾時也算這次失敗_排下一次() {
    let mut h = rig().await;
    let stop = to_stop(&mut h).await;
    let due = stop + DELAYS[0];
    launch(&mut h, due, 1).await;
    h.core.tick(due + 100_000).await;
    assert_eq!(h.core.pending.len(), 1);
    assert!(!h.core.log.has("attempt 1/6 failed"));
    h.core.tick(due + 121_000).await;
    assert!(h.core.log.has("attempt 1/6 failed, next retry in 300s"), "{:?}", h.core.log.recent());
    assert_eq!(h.core.pending.len(), 1, "信還在");
    let next = due + 121_000 + DELAYS[1];
    launch(&mut h, next, 2).await;
}

#[tokio::test]
async fn 橋重啟_信還在信箱被重新拉到_從頭走流程_寄件人會再收到一次第一則() {
    let mut h = rig().await;
    to_stop(&mut h).await;
    assert_eq!(count_of(&h, FIRST), 1);
    assert!(!h.fr.acked().contains(&uid(1)), "待重試期間信沒 ack，所以重啟後還在信箱");
    // 重啟：記憶體裡的待重試名單沒了
    let now = T0 + 200_000;
    h.core = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), now);
    h.core.refresh_roster(now).await;
    let before = forwards_of_1(&h);
    h.core.pull("test", now).await;
    assert_eq!(h.core.pending.len(), 1, "信被重新抓取");
    assert_eq!(forwards_of_1(&h), before + 1, "照一般流程重新轉交");
    assert_eq!(h.core.retry_tries(&uid(1)), None, "重試次數從頭算");
    // 又走到失敗：照一樣的流程進待重試；寄件人這一則是重啟後的第一次，所以又收到一次（已知、接受）
    let mut t = now + 1_000;
    for i in 0..3 {
        deny3(&mut h, t).await;
        respawn(&mut h, t + 10, 40 + i).await;
        t += 100;
    }
    deny3(&mut h, t).await;
    assert_eq!(h.core.retry_tries(&uid(1)), Some(0));
    assert_eq!(count_of(&h, FIRST), 2);
    assert_eq!(count_of(&h, FINAL), 0);
    assert!(!h.fr.acked().contains(&uid(1)));
}
