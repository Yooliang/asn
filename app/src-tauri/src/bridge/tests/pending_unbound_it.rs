//! #2479：舊版存檔只有收件名、沒有代號的等回覆信：名單上恰好一位叫這個名字才補代號，同名好幾位就不綁。
use super::*;

/// 舊版存檔：一封等回覆的信，只有收件名 T-乙、沒有 target_id
fn seed_legacy(h: &H) {
    let rec = json!({"id": uid(1), "from_node": "W", "from_agent": "W-政策", "target": "T-乙", "state": "waiting", "t0": T0, "t": T0, "noReply": false, "replied": false, "nudged": false, "channel": false});
    std::fs::write(h.work.path().join("pending.json"), json!({"version": 1, "pending": [rec], "lastRequester": {}}).to_string()).unwrap();
}

/// 重開：用同一個工作資料夾起新的核心，讀進舊版存檔，名單讀好之後做一次補代號
async fn reopen(h: &H) -> Core {
    let mut c = new_core(&h.fr, h.work.path(), h.sessions.path(), h.sink.clone(), T0 + 1_000);
    assert_eq!(c.pending.len(), 1, "前提：存檔讀進來了");
    assert!(c.pending[0].target_id.is_none(), "前提：舊格式沒有代號");
    c.refresh_roster(T0 + 1_000).await;
    c.follow_pending_targets();
    c
}

#[tokio::test]
async fn 舊格式等回覆的信_名單上同名兩位_不綁第一位_留著沒代號並記一行() {
    let h = harness(&[("T-乙", "idle"), ("T-乙", "idle")]).await;
    seed_legacy(&h);
    let mut c = reopen(&h).await;
    assert!(c.pending[0].target_id.is_none(), "同名兩位，不知道是哪一位：不能綁名單排第一的");
    assert_eq!(c.log.count("2 windows share the target name"), 1, "記一行");
    c.follow_pending_targets();
    assert_eq!(c.log.count("2 windows share the target name"), 1, "同一封只記一次");
}

#[tokio::test]
async fn 舊格式等回覆的信_名單上只有一位叫這個名字_照常補上代號() {
    let h = harness(&[("T-乙", "idle"), ("T-丙", "idle")]).await;
    seed_legacy(&h);
    let c = reopen(&h).await;
    let expected = c.roster.iter().find(|w| w.pid == 5000).and_then(|w| w.partner_id.clone());
    assert!(expected.is_some(), "前提：名單上的 T-乙 有代號");
    assert_eq!(c.pending[0].target_id, expected);
    assert!(!c.log.has("share the target name"));
}

#[tokio::test]
async fn 舊格式等回覆的信_同名的兩位剩下一位_就補給剩下的那位() {
    let h = harness(&[("T-乙", "idle"), ("T-乙", "idle")]).await;
    seed_legacy(&h);
    let mut c = reopen(&h).await;
    assert!(c.pending[0].target_id.is_none(), "前提：同名時不綁");
    std::fs::remove_file(h.sessions.path().join("5001.json")).unwrap();
    c.refresh_roster(T0 + 60_000).await;
    c.follow_pending_targets();
    let remaining = c.roster.iter().find(|w| w.pid == 5000).and_then(|w| w.partner_id.clone());
    assert!(remaining.is_some() && c.pending[0].target_id == remaining, "剩一位了就補上：{:?}", c.pending[0].target_id);
}
