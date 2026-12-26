use super::first_line_it::{handed, on_disk, opened, restart, DAY};
use super::quota_it::{auth_line, quota_line, HOUR, TQ};
use super::*;

const LINE: &str = "先讀交接檔";
const MINUTE: u64 = 60_000;

fn told(h: &H) -> usize {
    h.fr.sent().iter().filter(|b| b["to_node"] == "PC1" && b["body"].as_str().unwrap_or("").contains("已經放棄")).count()
}

fn saved(h: &H) -> Vec<Value> {
    serde_json::from_str(&std::fs::read_to_string(h.work.path().join("first-lines.json")).unwrap()).unwrap()
}

async fn still_out(h: &mut H, hours: std::ops::RangeInclusive<u64>, why: impl Fn() -> WorkerLine) {
    for n in hours {
        let (t, before) = (TQ + n * (HOUR + 2000), h.said().len());
        h.core.tick(t).await;
        if h.said().len() > before {
            h.core.on_worker_line(why(), t + 1000).await;
        }
        h.core.pull("poll", t + 2 * MINUTE).await;
    }
}

async fn finish(h: &mut H, n: u32, now: u64) {
    worker_ok(&mut h.core, &uid(n), now).await;
    h.core.on_worker_line(res("SENT"), now + 100).await;
}

async fn open_then_out(line: WorkerLine) -> H {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.on_launched(opened(9, LINE), TQ).await;
    h.core.on_worker_line(line, TQ + 1000).await;
    assert_eq!(h.core.pending[0].state, State::Held);
    h
}

async fn delivered_once_after(h: &mut H, now: u64) {
    let before = handed(h, 9);
    h.core.tick(now).await;
    assert_eq!(handed(h, 9), before + 1, "恢復後要送：{:?}", h.said());
    assert!(h.said().last().unwrap().contains(LINE));
    finish(h, 9, now + 1000).await;
    h.core.pull("poll", now + 5000).await;
    h.core.pull("poll", now + 2 * DAY).await;
    assert_eq!((handed(h, 9), told(h), on_disk(h)), (before + 1, 0, false));
}

async fn waits_behind_two_then_sent(h: &mut H, mut t: u64) {
    let before = handed(h, 9);
    h.core.tick(t).await;
    for n in [1, 2] {
        finish(h, n, t + 1000).await;
        h.core.tick(t + 2000).await;
        h.core.pull("poll", t + 3000).await;
        assert_eq!((told(h), on_disk(h)), (0, true), "前面的信還在送，第一句話要留著");
        t += MINUTE;
    }
    assert_eq!(handed(h, 9), before + 1, "{:?}", h.said());
    finish(h, 9, t).await;
    assert_eq!((told(h), on_disk(h)), (0, false));
}

#[tokio::test]
async fn _7772_額度扣三十小時_第二十九小時重開_恢復後照送() {
    let out = || quota_line((TQ + 30 * HOUR) / 1000);
    let mut h = open_then_out(out()).await;
    still_out(&mut h, 1..=28, out).await;
    restart(&mut h, TQ + 29 * HOUR).await;
    h.core.pull("start", TQ + 29 * HOUR).await;
    assert_eq!((told(&h), on_disk(&h)), (0, true), "等額度的時間不算在一天裡");
    delivered_once_after(&mut h, TQ + 31 * HOUR).await;
}

#[tokio::test]
async fn _7772_登入失效扣三十小時_第二十九小時重開_登入好了照送() {
    let mut h = open_then_out(auth_line()).await;
    still_out(&mut h, 1..=28, auth_line).await;
    restart(&mut h, TQ + 29 * HOUR).await;
    h.core.pull("start", TQ + 29 * HOUR).await;
    assert_eq!((told(&h), on_disk(&h)), (0, true), "等重新登入的時間不算在一天裡");
    delivered_once_after(&mut h, TQ + 31 * HOUR).await;
}

#[tokio::test]
async fn _7772_沒重開_恢復後前面還排著信_輪到時正忙也不放棄() {
    let out = || quota_line((TQ + 30 * HOUR) / 1000);
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.cfg.one_per_turn = true;
    h.fr.put(mail(1, json!({})));
    h.fr.put(mail(2, json!({})));
    h.core.pull("test", TQ - 1000).await;
    h.core.on_launched(opened(9, LINE), TQ).await;
    h.core.on_worker_line(out(), TQ + 1000).await;
    still_out(&mut h, 1..=29, out).await;
    waits_behind_two_then_sent(&mut h, TQ + 31 * HOUR).await;
}

#[tokio::test]
async fn _7772_一扣住就關掉_額度恢復後才開_還是會送() {
    for (line, hold) in [(quota_line((TQ + 30 * HOUR) / 1000), "額度"), (auth_line(), "登入")] {
        let mut h = open_then_out(line).await;
        restart(&mut h, TQ + 40 * HOUR).await;
        h.core.pull("start", TQ + 40 * HOUR).await;
        assert_eq!((told(&h), handed(&h, 9)), (0, 2), "{hold}：{:?}", h.said());
    }
}

#[tokio::test]
async fn _7772_扣住時才開的夥伴_開完就關掉_額度恢復後才開_還是會送() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.fr.put(mail(1, json!({})));
    h.core.pull("test", TQ).await;
    h.core.on_worker_line(quota_line((TQ + 30 * HOUR) / 1000), TQ + 1000).await;
    h.core.on_launched(opened(9, LINE), TQ + 2000).await;
    assert_eq!(handed(&h, 9), 0, "還在扣住");
    restart(&mut h, TQ + 40 * HOUR).await;
    h.core.pull("start", TQ + 40 * HOUR).await;
    assert_eq!((told(&h), handed(&h, 9)), (0, 1), "{:?}", h.said());
}

#[tokio::test]
async fn _7772_上一版存的檔_還在扣住就更新重開_不放棄() {
    let mut h = open_then_out(quota_line((TQ + 30 * HOUR) / 1000)).await;
    let mut old = saved(&h);
    let x = old[0].as_object_mut().unwrap();
    x.retain(|k, _| ["id", "from_node", "to_agent", "body", "trust", "created_at"].contains(&k.as_str()));
    x.insert("at".into(), json!(TQ));
    std::fs::write(h.work.path().join("first-lines.json"), json!(old).to_string()).unwrap();
    h.fr.put(mail(1, json!({})));
    h.fr.put(mail(2, json!({})));
    restart(&mut h, TQ + 29 * HOUR).await;
    h.core.cfg.one_per_turn = true;
    h.core.pull("start", TQ + 29 * HOUR).await;
    assert_eq!((told(&h), on_disk(&h)), (0, true));
    waits_behind_two_then_sent(&mut h, TQ + 31 * HOUR).await;
}

#[tokio::test]
async fn _7772_扣住的時間不算_其他時間加起來滿一天就放棄_只說一次() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    h.core.cfg.one_per_turn = true;
    h.core.cfg.forward_timeout_ms = 100 * DAY;
    h.fr.put(mail(1, json!({})));
    h.fr.put(mail(2, json!({})));
    h.core.pull("test", TQ).await;
    h.core.on_launched(opened(9, LINE), TQ).await;
    h.core.on_worker_line(quota_line((TQ + 30 * HOUR) / 1000), TQ + 20 * HOUR).await;
    h.core.on_worker_line(res("limit"), TQ + 20 * HOUR).await;
    h.core.pull("poll", TQ + 21 * HOUR).await;
    let back = TQ + 31 * HOUR;
    h.core.tick(back).await;
    finish(&mut h, 1, back).await;
    h.core.pull("poll", back).await;
    h.core.tick(back + 1000).await;
    assert_eq!((handed(&h, 2), handed(&h, 9)), (1, 0), "第二封一直沒送完，第一句話輪不到：{:?}", h.said());
    h.core.pull("poll", back + 4 * HOUR).await;
    assert_eq!((told(&h), on_disk(&h)), (0, true), "扣住前 20 小時加恢復後 4 小時，還沒超過一天");
    h.core.pull("poll", back + 4 * HOUR + MINUTE).await;
    assert_eq!((told(&h), on_disk(&h)), (1, false), "超過一天就放棄並說一聲");
    h.core.pull("poll", back + 5 * HOUR).await;
    restart(&mut h, back + 6 * HOUR).await;
    h.core.pull("start", back + 6 * HOUR).await;
    assert_eq!((told(&h), handed(&h, 9)), (1, 0), "只說一次");
}

#[tokio::test]
async fn _7772_不經收發室的夥伴_別人在等額度時_滿一天照舊放棄() {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let kept = json!([{"id": uid(9), "from_node": "PC1", "to_agent": "T-G", "body": LINE, "trust": "owner", "created_at": "2026-12-26T00:00:00Z", "at": TQ}]);
    std::fs::write(h.work.path().join("first-lines.json"), kept.to_string()).unwrap();
    restart(&mut h, TQ).await;
    let mut g = h.core.roster[0].clone();
    g.name = "T-G".into();
    g.engine = "gemini".into();
    (g.session_id, g.pid, g.worker_id) = (None, 0, Some("t-gemini".into()));
    h.core.test_add_window(g);
    h.core.on_worker_line(quota_line((TQ + 30 * HOUR) / 1000), TQ + 1000).await;
    h.core.pull("poll", TQ + 2000).await;
    assert_eq!((told(&h), on_disk(&h)), (0, true));
    h.core.pull("poll", TQ + DAY + 1000).await;
    assert_eq!((told(&h), on_disk(&h)), (1, false));
}

#[cfg(unix)]
#[tokio::test]
async fn _7772_扣住期間一直拉信_不重寫硬碟() {
    use std::os::unix::fs::MetadataExt;
    let file = |h: &H| std::fs::metadata(h.work.path().join("first-lines.json")).map(|m| (m.ino(), m.mtime_nsec())).unwrap();
    let out = || quota_line((TQ + 30 * HOUR) / 1000);
    let mut h = open_then_out(out()).await;
    let first = file(&h);
    still_out(&mut h, 1..=29, out).await;
    assert_eq!(file(&h), first, "扣住 29 小時只在開始時存過一次");
}
