use super::*;

const SID: &str = "sess-nomod-0002";
const GRACE: u64 = 600_000;

async fn rig(with_plugin: bool) -> H {
    let mut h = harness(&[("T-乙", "idle")]).await;
    std::fs::write(h.sessions.path().join("5000.json"), json!({"pid": 5000, "sessionId": SID, "name": "T-乙", "cwd": "D:\\x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 100}).to_string()).unwrap();
    if with_plugin {
        set_plugin(&h, true);
    }
    h.core.refresh_roster(T0).await;
    h
}

fn set_plugin(h: &H, on: bool) {
    let path = h.core.cfg.status_dir.join(format!("{SID}.json"));
    if on {
        std::fs::create_dir_all(&h.core.cfg.status_dir).unwrap();
        std::fs::write(path, json!({"sessionId": SID, "state": "idle", "plugin": "asn@0.3.26", "at": T0}).to_string()).unwrap();
    } else {
        std::fs::remove_file(path).unwrap();
    }
}

fn asked(h: &H) -> Vec<Value> {
    h.fr.st.lock().unwrap().no_plugin_notices.clone()
}

#[tokio::test]
async fn 有夥伴視窗沒外掛_寬限過了通知本人一次_之後不再送() {
    let mut h = rig(false).await;
    h.core.tick(T0 + 1_000).await;
    h.core.tick(T0 + GRACE - 1_000).await;
    assert!(asked(&h).is_empty(), "還在寬限期內不通知");
    h.core.tick(T0 + 1_000 + GRACE).await;
    assert_eq!(asked(&h).len(), 1, "{:?}", asked(&h));
    h.core.tick(T0 + 2_000 + GRACE).await;
    h.core.tick(T0 + 9_000_000).await;
    assert_eq!(asked(&h).len(), 1, "同一段沒外掛的期間只送一次");
    assert!(h.core.log.has("no-plugin: owner notice requested notify=sent"));
}

#[tokio::test]
async fn 視窗有外掛_不通知() {
    let mut h = rig(true).await;
    h.core.tick(T0 + 1_000).await;
    h.core.tick(T0 + 2 * GRACE).await;
    assert!(asked(&h).is_empty());
}

#[tokio::test]
async fn 外掛後來載入就重新武裝_之後又沒外掛才再通知() {
    let mut h = rig(false).await;
    h.core.tick(T0 + 1_000).await;
    h.core.tick(T0 + 1_000 + GRACE).await;
    assert_eq!(asked(&h).len(), 1);
    set_plugin(&h, true);
    h.core.tick(T0 + 2_000 + GRACE).await;
    set_plugin(&h, false);
    h.core.tick(T0 + 3_000 + GRACE).await;
    assert_eq!(asked(&h).len(), 1, "剛又沒外掛，要重新等寬限期");
    h.core.tick(T0 + 3_000 + 2 * GRACE).await;
    assert_eq!(asked(&h).len(), 2);
}

#[tokio::test]
async fn 後台暫時失敗隔六十秒再試_舊後台回四百多只記紀錄不再試() {
    let mut h = rig(false).await;
    h.fr.st.lock().unwrap().no_plugin_status = 503;
    h.core.tick(T0 + 1_000).await;
    h.core.tick(T0 + 1_000 + GRACE).await;
    h.core.tick(T0 + 30_000 + GRACE).await;
    assert_eq!(asked(&h).len(), 1, "還沒到六十秒");
    h.fr.st.lock().unwrap().no_plugin_status = 404;
    h.core.tick(T0 + 62_000 + GRACE).await;
    assert_eq!(asked(&h).len(), 2);
    h.core.tick(T0 + 200_000 + GRACE).await;
    assert_eq!(asked(&h).len(), 2, "四百多不重試");
    assert!(h.core.log.has("no-plugin: 後台回 404，只留本機紀錄"));
}

#[tokio::test]
async fn 請求不帶任何內容() {
    let mut h = rig(false).await;
    h.core.tick(T0 + 1_000).await;
    h.core.tick(T0 + 1_000 + GRACE).await;
    assert_eq!(asked(&h), vec![json!({})]);
}

#[tokio::test]
async fn 電腦睡過整段寬限期_醒來時間直接跳七十分鐘_仍然送出一次() {
    let mut h = rig(false).await;
    h.core.tick(T0 + 1_000).await;
    h.core.tick(T0 + 1_000 + 4_300_000).await;
    assert_eq!(asked(&h).len(), 1, "{:?}", asked(&h));
    assert!(!h.core.log.has("不再通知"));
    h.core.tick(T0 + 1_000 + 4_400_000).await;
    assert_eq!(asked(&h).len(), 1, "送成功就只送一次");
}

#[tokio::test]
async fn 時間跳過一小時且送過失敗_才放棄_紀錄講明() {
    let mut h = rig(false).await;
    h.fr.st.lock().unwrap().no_plugin_status = 503;
    h.core.tick(T0 + 1_000).await;
    h.core.tick(T0 + 1_000 + 4_300_000).await;
    assert_eq!(asked(&h).len(), 1, "放棄前至少試過一次");
    assert!(h.core.log.has("no-plugin: 送過但一直失敗，過了一小時，不再通知"));
    h.core.tick(T0 + 1_000 + 4_400_000).await;
    assert_eq!(asked(&h).len(), 1, "放棄後不再試");
}

#[tokio::test]
async fn 無視窗的主機不裝外掛_不叫人去重開() {
    let mut h = rig(false).await;
    h.core.cfg.report_asn_window = false;
    h.core.tick(T0 + 1_000).await;
    h.core.tick(T0 + 2 * GRACE).await;
    assert!(asked(&h).is_empty());
}

#[tokio::test]
async fn _8734_時間往回調_沒外掛的寬限從現在算() {
    const H8: u64 = 8 * 3_600_000;
    let mut h = rig(false).await;
    h.core.tick(T0 + H8).await;
    h.core.clock_back(H8, T0);
    h.core.tick(T0 + GRACE).await;
    assert_eq!(asked(&h).len(), 1);
}

#[tokio::test]
async fn _8734_時間往回調_後台剛失敗過的照樣再試_不等時鐘追上() {
    const H8: u64 = 8 * 3_600_000;
    let mut h = rig(false).await;
    h.fr.st.lock().unwrap().no_plugin_status = 503;
    h.core.tick(T0 + H8).await;
    h.core.tick(T0 + H8 + GRACE).await;
    assert_eq!(asked(&h).len(), 1);
    h.core.clock_back(H8, T0);
    h.core.tick(T0 + GRACE).await;
    assert_eq!(asked(&h).len(), 2);
}
