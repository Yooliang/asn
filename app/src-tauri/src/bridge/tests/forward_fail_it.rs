//! worker 回 FAIL 之後改走重送（#2945 ②的一審小項）：重送時 120 秒逾時要重新算起；
//! 同一輪同一封寫了兩行 FAIL，第二行不能把已經切短版重送的這封收掉。假後端、假 worker，全是假資料。
use super::forward_short_it::{mismatch_once, respawn, rig, worker_fail, MISMATCH};
use super::*;

#[tokio::test]
async fn fail_改走重送時_逾時從這一刻重新算起_不沿用原本的起算點() {
    let mut h = rig("內文").await; // T0 轉交
    mismatch_once(&mut h, MISMATCH).await;
    worker_fail(&mut h, T0 + 100_000).await; // 切短版、換新 worker
    assert!(h.sink.killed.load(Ordering::SeqCst));
    // 新 worker 還沒起來：距原本的起算點已 219 秒，但距這次 FAIL 只有 119 秒
    h.core.tick(T0 + 219_000).await;
    assert_eq!(h.core.pending.len(), 1, "不能因為沿用原本的起算點就逾時丟掉");
    assert!(!h.core.log.has("forward-fail kind=mail-timeout"));
    respawn(&mut h, T0 + 219_500, 2).await;
    h.core.tick(T0 + 219_500 + 119_000).await;
    assert_eq!(h.core.pending.len(), 1, "重送之後再從重送那一刻算起");
    h.core.tick(T0 + 219_500 + 122_000).await;
    assert!(h.core.pending.is_empty(), "重新算起不是關掉逾時：重送後 120 秒沒結果照舊逾時");
}

#[tokio::test]
async fn 同一輪同一封寫了兩行_fail_第二行不把切了短版的這封收掉() {
    let mut h = rig("內文").await;
    mismatch_once(&mut h, MISMATCH).await;
    let id = uid(1);
    h.core.on_worker_line(res(&format!("FAIL {id} 第一行\nFAIL {id} 第二行")), T0 + 2_000).await;
    assert_eq!(h.core.pending.len(), 1, "信還在");
    assert_eq!(h.core.pending[0].state, State::Forwarding);
    assert!(!h.fr.acked().contains(&id), "沒有 ack");
    assert!(!notice_bodies(&h).iter().any(|b| b.contains("轉交給 T-乙 失敗")), "沒有失敗通知：{:?}", notice_bodies(&h));
    assert!(h.core.fwd_probe(&id).unwrap().1.contains("內文沒辦法原樣轉交"), "存的是短版");
    assert_eq!(h.core.log.count("worker said FAIL twice"), 1);
    respawn(&mut h, T0 + 3_000, 2).await;
    assert!(h.said().last().unwrap().contains("內文沒辦法原樣轉交"), "重送的是短版");
}
