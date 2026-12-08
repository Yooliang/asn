//! #2506：名單回應裡的啟動設定欄位（launcher_dropped／launcher_error）只寫進 log。
use super::*;

#[tokio::test]
async fn _2506_啟動設定被丟或沒寫進去_只記_log_同一句不重記() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    let said_before = h.said().len();
    // 後台 _shared/launch.ts applyLauncher 回的實際形狀
    let dropped = json!({"ok": true, "count": 1, "launcher_dropped": {"count": 2, "reasons": ["cwd_too_long", "cwd_too_long"]}});
    h.fr.st.lock().unwrap().roster_resp = Some(dropped.clone());
    h.core.refresh_roster(T0 + 1).await;
    h.core.refresh_roster(T0 + 2).await;
    assert_eq!(h.core.log.count("backend dropped 2 launcher entries"), 1);
    assert_eq!(h.core.log.count("\"cwd_too_long\": 2"), 1);
    h.fr.st.lock().unwrap().roster_resp = Some(json!({"ok": true, "count": 1, "launcher_error": "bad_request"}));
    h.core.refresh_roster(T0 + 3).await;
    assert_eq!(h.core.log.count("did not save the launcher summary: bad_request"), 1);
    // 好了之後（舊後台也是沒有這兩個鍵）不記；再出現再記一次
    h.fr.st.lock().unwrap().roster_resp = None;
    h.core.refresh_roster(T0 + 4).await;
    assert_eq!(h.core.log.count("launcher"), 2);
    h.fr.st.lock().unwrap().roster_resp = Some(dropped);
    h.core.refresh_roster(T0 + 5).await;
    assert_eq!(h.core.log.count("backend dropped 2 launcher entries"), 2);
    assert_eq!(h.said().len(), said_before, "不通知任何視窗");
}
