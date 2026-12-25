//! 自動發佈系統告警代寄（#2440）：讀告警檔 → 寄 system_alert → 去重、失敗處理、限速、畫面狀態。假後端、假時間。
use super::*;
use crate::bridge::core::sys_alert::{code_of, CODE_TABLE, SENT_FILE};
use std::path::{Path, PathBuf};

const HOUR: u64 = 3_600_000;
const SECRET: &str = "SECRET-MSG C:\\secret\\path";

struct Rig {
    h: H,
    dd: tempfile::TempDir,
    alert: PathBuf,
}

fn iso(ms: u64) -> String {
    format!("{}.123Z", &crate::quota_core::iso_secs(ms as i64)[..19])
}

fn set_cfg(dd: &tempfile::TempDir, room: &str, alert: &Path) {
    let v = if room.is_empty() { json!({"sys_alert_file": alert.to_string_lossy()}) } else { json!({"sys_alert_room": room, "sys_alert_file": alert.to_string_lossy()}) };
    std::fs::write(dd.path().join("bridge.json"), v.to_string()).unwrap();
}

async fn rig(room: &str) -> Rig {
    let mut h = harness(&[("T-乙", "idle")]).await;
    let dd = tempfile::tempdir().unwrap();
    let alert = dd.path().join("alert.json");
    h.core.cfg.data_dir = Some(dd.path().to_path_buf());
    set_cfg(&dd, room, &alert);
    Rig { h, dd, alert }
}

/// 告警檔裡的一筆（message、ref 放了不該外流的字，要確認它們不會出現在請求與 log）
fn entry(reason: &str, first_ms: u64, status: &str, count: u32) -> Value {
    json!({ "cause": "x", "reason": reason, "message": SECRET, "ref": "desktop@v1", "refs": ["desktop@v1"], "firstAt": iso(first_ms), "lastAt": iso(first_ms + u64::from(count)), "count": count, "status": status })
}

fn write_alerts(path: &Path, alerts: Value) {
    std::fs::write(path, json!({ "updatedAt": "x", "alerts": alerts }).to_string()).unwrap();
}

fn reqs(r: &Rig) -> Vec<Value> {
    r.h.fr.st.lock().unwrap().sys_alerts.clone()
}

fn script(r: &Rig, items: &[(u16, &str)]) {
    r.h.fr.st.lock().unwrap().sys_alert_script = items.iter().map(|(c, e)| (*c, e.to_string())).collect();
}

fn log_all(r: &Rig) -> String {
    r.h.core.log.recent().join("\n")
}

fn state_of(r: &Rig, cause: &str) -> Option<&'static str> {
    r.h.core.sys_alert_states().into_iter().find(|(k, _)| k == cause).map(|(_, s)| s)
}

// ---- 讀檔與送出 ----

#[tokio::test]
async fn 讀到沒恢復的告警_送一次_請求只有五個欄位_原文不外流() {
    let mut r = rig("room_1").await;
    write_alerts(&r.alert, json!({ "daemon-dead": entry("heartbeat-stale", T0 - 60_000, "active", 3) }));
    r.h.core.tick(T0).await;
    let q = reqs(&r);
    assert_eq!(q.len(), 1, "{q:?}");
    let mut keys: Vec<&str> = q[0].as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["code", "detail", "program", "room", "signal"]);
    assert_eq!((q[0]["room"].as_str(), q[0]["code"].as_str(), q[0]["program"].as_str()), (Some("room_1"), Some("daemon_dead"), Some("auto_publish.mjs")));
    assert!(q[0]["signal"].is_null() && q[0]["detail"].is_null(), "非停機、不是事後很久才寄：不帶訊號與細節：{q:?}");
    let all = format!("{}\n{}", q[0], log_all(&r));
    assert!(!all.contains("SECRET") && !all.contains("secret") && !all.contains("desktop@") && !all.contains("heartbeat-stale"), "message／ref／reason 原文不進請求與 log：{all}");
    assert!(!all.contains("fake-test-key"), "金鑰不進 log");
    assert!(r.h.core.log.has("sent code=daemon_dead room=room_1"));
}

#[tokio::test]
async fn 停機告警_訊號只認四個_其他一律不帶() {
    let mut r = rig("room_1").await;
    write_alerts(&r.alert, json!({ "daemon-stopped": entry("SIGTERM", T0 - 1_000, "active", 1) }));
    r.h.core.tick(T0).await;
    assert_eq!(reqs(&r)[0]["signal"], json!("SIGTERM"));
    let mut r2 = rig("room_1").await;
    write_alerts(&r2.alert, json!({ "daemon-stopped": entry("rm -rf C:\\x", T0 - 1_000, "active", 1) }));
    r2.h.core.tick(T0).await;
    let q = reqs(&r2);
    assert_eq!(q.len(), 1);
    assert!(q[0]["signal"].is_null(), "訊號不在四個之內就不帶：{q:?}");
    assert!(!format!("{}{}", q[0], log_all(&r2)).contains("rm -rf"));
}

#[tokio::test]
async fn 事發超過五分鐘才寄_細節帶事發時間_很短的路徑與原文都不帶() {
    let mut r = rig("room_1").await;
    write_alerts(&r.alert, json!({ "post-failed": entry("x", T0 - 20 * 60_000, "active", 1) }));
    r.h.core.tick(T0).await;
    let d = reqs(&r)[0]["detail"].as_str().unwrap().to_string();
    assert!(d.starts_with("事發於 ") && d.chars().count() < 30 && !d.contains('\\') && !d.contains('/'), "{d}");
}

#[tokio::test]
async fn 同一件事累計次數_連讀三次只送一次() {
    let mut r = rig("room_1").await;
    write_alerts(&r.alert, json!({ "daemon-dead": entry("heartbeat-stale", T0 - 60_000, "active", 1) }));
    r.h.core.tick(T0).await;
    write_alerts(&r.alert, json!({ "daemon-dead": entry("heartbeat-stale", T0 - 60_000, "active", 25) }));
    r.h.core.tick(T0 + 31_000).await;
    write_alerts(&r.alert, json!({ "daemon-dead": entry("heartbeat-stale", T0 - 60_000, "active", 130) }));
    r.h.core.tick(T0 + 62_000).await;
    assert_eq!(reqs(&r).len(), 1);
}

#[tokio::test]
async fn 重開_不重寄_刪掉去重檔_24小時內的補寄一次() {
    let mut r = rig("room_1").await;
    write_alerts(&r.alert, json!({ "daemon-dead": entry("heartbeat-stale", T0 - 60_000, "active", 1) }));
    r.h.core.tick(T0).await;
    assert_eq!(reqs(&r).len(), 1);
    assert!(r.h.work.path().join(SENT_FILE).exists(), "狀態存在工作資料夾");
    let mut c2 = new_core(&r.h.fr, r.h.work.path(), r.h.sessions.path(), Arc::new(FakeSink::default()), T0 + 5_000);
    c2.cfg.data_dir = Some(r.dd.path().to_path_buf());
    c2.tick(T0 + 10_000).await;
    assert_eq!(reqs(&r).len(), 1, "重開後同一件事不重寄");
    std::fs::remove_file(r.h.work.path().join(SENT_FILE)).unwrap();
    let mut c3 = new_core(&r.h.fr, r.h.work.path(), r.h.sessions.path(), Arc::new(FakeSink::default()), T0 + 20_000);
    c3.cfg.data_dir = Some(r.dd.path().to_path_buf());
    c3.tick(T0 + 30_000).await;
    assert_eq!(reqs(&r).len(), 2, "去重檔不見：當作沒寄過，補寄一次");
}

#[tokio::test]
async fn 恢復後再發生_新的_first_at_再寄一次() {
    let mut r = rig("room_1").await;
    write_alerts(&r.alert, json!({ "daemon-dead": entry("heartbeat-stale", T0 - 60_000, "active", 1) }));
    r.h.core.tick(T0).await;
    std::fs::write(&r.alert, json!({ "alerts": { "daemon-dead": { "reason": "heartbeat-stale", "firstAt": iso(T0 - 60_000), "status": "resolved", "resolvedAt": iso(T0) } } }).to_string()).unwrap();
    r.h.core.tick(T0 + 31_000).await;
    assert_eq!(reqs(&r).len(), 1, "恢復不寄");
    write_alerts(&r.alert, json!({ "daemon-dead": entry("heartbeat-stale", T0 + 40_000, "active", 1) }));
    r.h.core.tick(T0 + 62_000).await;
    assert_eq!(reqs(&r).len(), 2, "新的一件事要寄");
}

#[tokio::test]
async fn 已恢復的告警不補寄_只寫_log() {
    let mut r = rig("room_1").await;
    write_alerts(&r.alert, json!({ "daemon-dead": entry("heartbeat-stale", T0 - 60_000, "resolved", 2) }));
    r.h.core.tick(T0).await;
    assert!(reqs(&r).is_empty());
    assert!(r.h.core.log.has("daemon_dead 已經恢復，不寄"), "{}", log_all(&r));
}

#[tokio::test]
async fn 寄出前就恢復了_不補寄() {
    let mut r = rig("room_1").await;
    script(&r, &[(503, "gateway")]);
    write_alerts(&r.alert, json!({ "daemon-dead": entry("heartbeat-stale", T0 - 60_000, "active", 1) }));
    r.h.core.tick(T0).await; // 503：留著等重試
    assert_eq!(state_of(&r, "daemon-dead"), Some("pending"));
    write_alerts(&r.alert, json!({ "daemon-dead": entry("heartbeat-stale", T0 - 60_000, "resolved", 1) }));
    r.h.core.tick(T0 + 61_000).await;
    assert_eq!(reqs(&r).len(), 1, "恢復後不再補寄");
    assert_eq!(state_of(&r, "daemon-dead"), Some("recovered"));
}

#[tokio::test]
async fn 超過二十四小時的舊告警不寄() {
    let mut r = rig("room_1").await;
    write_alerts(&r.alert, json!({ "daemon-dead": entry("heartbeat-stale", T0 - 25 * HOUR, "active", 1) }));
    r.h.core.tick(T0).await;
    assert!(reqs(&r).is_empty());
}

#[tokio::test]
async fn 類別不在對照表上_不寄_log_不記原文() {
    let mut r = rig("room_1").await;
    let long = "daemon-dead".repeat(500);
    let mut alerts = serde_json::Map::new();
    for k in ["Daemon-Dead", " daemon-dead", "daemon-dead\n", "daemon_dead", "unknown-kind", long.as_str()] {
        alerts.insert(k.to_string(), entry("x", T0 - 1_000, "active", 1));
    }
    write_alerts(&r.alert, Value::Object(alerts));
    r.h.core.tick(T0).await;
    assert!(reqs(&r).is_empty(), "不在表上的一律不寄：{:?}", reqs(&r));
    let lg = log_all(&r);
    assert!(lg.matches("不在對照表上").count() >= 5, "{lg}");
    assert!(!lg.contains(&long) && lg.contains("len=5500"), "只記長度與前 40 個合規字元：{}", &lg[..lg.len().min(400)]);
}

// ---- 沒設群組、壞檔 ----

#[tokio::test]
async fn 沒設群組_完全不讀告警檔_不送_不記_log() {
    let mut r = rig("").await;
    std::fs::write(&r.alert, "{ 這不是 JSON").unwrap();
    r.h.core.tick(T0).await;
    r.h.core.tick(T0 + 60_000).await;
    assert!(reqs(&r).is_empty());
    assert!(!log_all(&r).contains("system alert"), "沒打算用的電腦不吵：{}", log_all(&r));
    assert!(r.h.core.sys_alert_states().is_empty());
    assert!(!r.h.core.sys_alert_health().failing());
}

#[tokio::test]
async fn 群組代號格式不對_當作沒設_記一次_log() {
    let mut r = rig("bad room!").await;
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    r.h.core.tick(T0).await;
    r.h.core.tick(T0 + 60_000).await;
    assert!(reqs(&r).is_empty());
    assert_eq!(r.h.core.log.count("群組代號格式不對"), 1);
}

#[tokio::test]
async fn 告警檔過大_壞_json_時間欄不是字串_略過並記_log_不崩潰() {
    let mut r = rig("room_1").await;
    std::fs::write(&r.alert, "x".repeat(300 * 1024)).unwrap();
    r.h.core.tick(T0).await;
    assert!(r.h.core.log.has("告警檔太大"));
    std::fs::write(&r.alert, "{ 壞").unwrap();
    r.h.core.tick(T0 + 31_000).await;
    assert!(r.h.core.log.has("不是合法的 JSON"));
    std::fs::write(&r.alert, json!({ "alerts": { "daemon-dead": { "reason": "x", "firstAt": 12345, "status": "active" } } }).to_string()).unwrap();
    r.h.core.tick(T0 + 62_000).await;
    assert!(r.h.core.log.has("firstAt 不是字串"));
    std::fs::write(&r.alert, json!({ "alerts": { "daemon-dead": { "reason": "x", "firstAt": "亂寫", "status": "active" } } }).to_string()).unwrap();
    r.h.core.tick(T0 + 93_000).await;
    assert!(r.h.core.log.has("firstAt 讀不懂"));
    assert!(reqs(&r).is_empty());
}

// ---- 失敗處理 ----

#[tokio::test]
async fn 回_429_等到下一個整點_不算失敗() {
    let mut r = rig("room_1").await;
    script(&r, &[(429, "rate_limited")]);
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    r.h.core.tick(T0).await;
    assert_eq!(reqs(&r).len(), 1);
    r.h.core.tick(T0 + 10 * 60_000).await;
    assert_eq!(reqs(&r).len(), 1, "還沒到整點");
    let next_hour = (T0 / HOUR + 1) * HOUR;
    r.h.core.tick(next_hour + 1_000).await;
    assert_eq!(reqs(&r).len(), 2);
    assert_eq!(state_of(&r, "daemon-dead"), Some("sent"));
    assert!(!r.h.core.sys_alert_health().failing());
    assert!(r.h.core.log.has("rate limited"));
}

#[tokio::test]
async fn 回_403_或_unknown_code_不重試_橫幅出現_log_不含金鑰() {
    for (code, err) in [(403u16, "forbidden"), (400, "unknown_code"), (400, "bad_body")] {
        let mut r = rig("room_1").await;
        script(&r, &[(code, err)]);
        write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
        r.h.core.tick(T0).await;
        r.h.core.tick(T0 + 2 * HOUR).await;
        assert_eq!(reqs(&r).len(), 1, "{code} {err} 不重試");
        assert_eq!(state_of(&r, "daemon-dead"), Some("rejected"));
        assert!(r.h.core.sys_alert_health().failing(), "寄不出去：畫面橫幅要出現");
        let lg = log_all(&r);
        assert!(lg.contains(&format!("status={code} error={err}")) && !lg.contains("fake-test-key"), "{lg}");
    }
}

#[tokio::test]
async fn 回_404_當暫時性_退避後再試() {
    let mut r = rig("room_1").await;
    script(&r, &[(404, "not_found")]);
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    r.h.core.tick(T0).await;
    r.h.core.tick(T0 + 30_000).await;
    assert_eq!(reqs(&r).len(), 1, "一分鐘內不再試");
    r.h.core.tick(T0 + 61_000).await;
    assert_eq!(reqs(&r).len(), 2);
    assert_eq!(state_of(&r, "daemon-dead"), Some("sent"));
    assert!(!r.h.core.sys_alert_health().failing());
}

#[tokio::test]
async fn 回_5xx_退避一分_五分_十五分_一小時() {
    let mut r = rig("room_1").await;
    script(&r, &[(503, "gateway"), (503, "gateway"), (503, "gateway"), (503, "gateway"), (503, "gateway")]);
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    let mut t = T0;
    r.h.core.tick(t).await;
    for (gap, want) in [(59_000u64, 1usize), (2_000, 2), (299_000, 2), (2_000, 3), (899_000, 3), (2_000, 4), (3_599_000, 4), (2_000, 5)] {
        t += gap;
        r.h.core.tick(t).await;
        assert_eq!(reqs(&r).len(), want, "t=+{}", t - T0);
    }
    assert!(!r.h.core.sys_alert_health().failing(), "還在重試：不顯示橫幅");
}

#[tokio::test]
async fn 連線失敗_暫時性_不顯示橫幅() {
    let mut r = rig("room_1").await;
    r.h.core.relay = Arc::new(Relay::new("http://127.0.0.1:1/relay".into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    r.h.core.tick(T0).await;
    assert_eq!(state_of(&r, "daemon-dead"), Some("pending"));
    assert!(r.h.core.log.has("send failed code=daemon_dead attempt=1") && !log_all(&r).contains("fake-test-key"));
    assert!(!r.h.core.sys_alert_health().failing());
}

#[tokio::test]
async fn 一直失敗超過二十四小時放棄_log_與橫幅() {
    let mut r = rig("room_1").await;
    r.h.fr.st.lock().unwrap().sys_alert_script = (0..100).map(|_| (503u16, "gateway".to_string())).collect();
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    for i in 0..=25u64 {
        r.h.core.tick(T0 + i * HOUR).await;
    }
    assert_eq!(state_of(&r, "daemon-dead"), Some("giveup"));
    assert!(r.h.core.log.has("放棄"));
    assert!(r.h.core.sys_alert_health().failing());
    let n = reqs(&r).len();
    r.h.core.tick(T0 + 40 * HOUR).await;
    assert_eq!(reqs(&r).len(), n, "放棄後不再試");
}

#[tokio::test]
async fn 本機限速_一小時最多六則_其餘排到下一小時() {
    let mut r = rig("room_1").await;
    let mut alerts = serde_json::Map::new();
    for (k, _) in CODE_TABLE {
        alerts.insert(k.to_string(), entry("x", T0 - 1_000, "active", 1));
    }
    write_alerts(&r.alert, Value::Object(alerts));
    r.h.core.tick(T0).await;
    r.h.core.tick(T0 + 31_000).await;
    r.h.core.tick(T0 + 30 * 60_000).await;
    assert_eq!(reqs(&r).len(), 6, "同一小時只送 6 則");
    r.h.core.tick(T0 + HOUR + 1_000).await;
    assert_eq!(reqs(&r).len(), 12, "下一小時補完");
    assert_eq!(r.h.core.log.count("本機每小時最多送 6 則"), 1, "log 一小時只記一次");
}

// ---- 畫面狀態（橫幅）----

#[tokio::test]
async fn 被拒後按重試_重寄成功_橫幅收掉() {
    let mut r = rig("room_1").await;
    script(&r, &[(403, "forbidden")]);
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    r.h.core.tick(T0).await;
    let h = r.h.core.sys_alert_health();
    assert!(h.failing());
    assert!(h.request_retry());
    assert!(!h.request_retry(), "進行中再按不多觸發");
    r.h.core.tick(T0 + 5_000).await;
    assert_eq!(reqs(&r).len(), 2, "重試真的重寄了");
    assert!(!h.failing() && !h.retrying(), "成功：橫幅收掉、按鈕恢復");
}

#[tokio::test]
async fn 被拒後告警自己恢復_橫幅收掉() {
    let mut r = rig("room_1").await;
    script(&r, &[(403, "forbidden")]);
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    r.h.core.tick(T0).await;
    assert!(r.h.core.sys_alert_health().failing());
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "resolved", 1) }));
    r.h.core.tick(T0 + 31_000).await;
    assert!(!r.h.core.sys_alert_health().failing(), "恢復就收");
    assert_eq!(reqs(&r).len(), 1);
}

#[tokio::test]
async fn 被拒後換了群組代號_才再試一次() {
    let mut r = rig("room_1").await;
    script(&r, &[(403, "forbidden")]);
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    r.h.core.tick(T0).await;
    r.h.core.tick(T0 + 10 * 60_000).await;
    assert_eq!(reqs(&r).len(), 1, "同一個群組代號不再試");
    set_cfg(&r.dd, "room_new_2", &r.alert);
    r.h.core.tick(T0 + 11 * 60_000).await;
    let q = reqs(&r);
    assert_eq!(q.len(), 2);
    assert_eq!(q[1]["room"], json!("room_new_2"));
    assert!(!r.h.core.sys_alert_health().failing());
}

#[tokio::test]
async fn 群組拿掉後橫幅收掉_重試要求也不會卡住() {
    let mut r = rig("room_1").await;
    script(&r, &[(403, "forbidden")]);
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    r.h.core.tick(T0).await;
    let h = r.h.core.sys_alert_health();
    assert!(h.failing());
    set_cfg(&r.dd, "", &r.alert);
    assert!(h.request_retry());
    r.h.core.tick(T0 + 5_000).await;
    assert!(!h.failing() && !h.retrying(), "沒設群組的那台不顯示");
}

// ---- #2440 後續小項 ----

#[tokio::test]
async fn 回_408_與_425_當暫時性_退避後再試_其他_4xx_不重試() {
    for code in [408u16, 425] {
        let mut r = rig("room_1").await;
        script(&r, &[(code, "try_later")]);
        write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
        r.h.core.tick(T0).await;
        r.h.core.tick(T0 + 30_000).await;
        assert_eq!(reqs(&r).len(), 1, "{code}：一分鐘內不再試");
        r.h.core.tick(T0 + 61_000).await;
        assert_eq!(reqs(&r).len(), 2, "{code}：退避後再試");
        assert_eq!(state_of(&r, "daemon-dead"), Some("sent"), "{code}");
        assert!(!r.h.core.sys_alert_health().failing());
    }
    for code in [401u16, 410, 422] {
        let mut r = rig("room_1").await;
        script(&r, &[(code, "nope")]);
        write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
        r.h.core.tick(T0).await;
        r.h.core.tick(T0 + 2 * HOUR).await;
        assert_eq!(reqs(&r).len(), 1, "{code} 不重試");
        assert_eq!(state_of(&r, "daemon-dead"), Some("rejected"), "{code}");
    }
}

#[tokio::test]
async fn 告警檔被刪掉_還沒寄的停止重試_當作恢復() {
    let mut r = rig("room_1").await;
    script(&r, &[(503, "gateway")]);
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    r.h.core.tick(T0).await;
    assert_eq!(state_of(&r, "daemon-dead"), Some("pending"));
    std::fs::remove_file(&r.alert).unwrap();
    r.h.core.tick(T0 + 31_000).await;
    assert_eq!(state_of(&r, "daemon-dead"), Some("recovered"), "檔案不見＝沒有告警，不補寄");
    r.h.core.tick(T0 + 2 * HOUR).await;
    assert_eq!(reqs(&r).len(), 1, "不再重試");
}

#[tokio::test]
async fn 告警檔被刪掉_放棄或被拒的橫幅收掉() {
    let mut r = rig("room_1").await;
    script(&r, &[(403, "forbidden")]);
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    r.h.core.tick(T0).await;
    assert!(r.h.core.sys_alert_health().failing());
    std::fs::remove_file(&r.alert).unwrap();
    r.h.core.tick(T0 + 31_000).await;
    assert!(!r.h.core.sys_alert_health().failing(), "檔案被刪掉：橫幅不用按重試就收掉");
}

#[tokio::test]
async fn 告警檔讀不到但不是被刪掉_照舊不收橫幅() {
    let mut r = rig("room_1").await;
    script(&r, &[(403, "forbidden")]);
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    r.h.core.tick(T0).await;
    std::fs::remove_file(&r.alert).unwrap();
    std::fs::create_dir(&r.alert).unwrap(); // 同名的資料夾：不是一般檔案
    r.h.core.tick(T0 + 31_000).await;
    assert!(r.h.core.sys_alert_health().failing(), "不是 NotFound：不當成沒有告警");
    assert_eq!(state_of(&r, "daemon-dead"), Some("rejected"));
    std::fs::remove_dir(&r.alert).unwrap();
    std::fs::write(&r.alert, "{壞掉").unwrap();
    r.h.core.tick(T0 + 62_000).await;
    assert!(r.h.core.sys_alert_health().failing(), "壞檔也照舊");
}

#[tokio::test]
async fn 寄成功就立刻存檔_中途被關掉重開不重寄() {
    let mut r = rig("room_1").await;
    write_alerts(&r.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1), "post-failed": entry("x", T0 - 1_000, "active", 1) }));
    r.h.fr.st.lock().unwrap().sys_alert_stall_from = 2; // 第二封卡住，模擬寄到一半程式被關掉
    let cut = tokio::time::timeout(std::time::Duration::from_millis(700), r.h.core.tick(T0)).await;
    assert!(cut.is_err(), "第二封還在等回應時被打斷");
    let saved = std::fs::read_to_string(r.h.work.path().join(SENT_FILE)).expect("第一封收到 200 就該存檔");
    assert!(saved.contains("\"sent\""), "{saved}");
    r.h.fr.st.lock().unwrap().sys_alert_stall_from = 0;
    let mut c2 = new_core(&r.h.fr, r.h.work.path(), r.h.sessions.path(), Arc::new(FakeSink::default()), T0 + 5_000);
    c2.cfg.data_dir = Some(r.dd.path().to_path_buf());
    c2.tick(T0 + 10_000).await;
    let codes: Vec<String> = reqs(&r).iter().map(|q| q["code"].as_str().unwrap_or("").to_string()).collect();
    assert_eq!(codes.iter().filter(|c| *c == "daemon_dead").count(), 1, "已經寄成功的不重寄：{codes:?}");
}

#[tokio::test]
async fn 原因文字改了但_first_at_沒變_不重寄_舊版去重檔也讀得進來() {
    let mut r = rig("room_1").await;
    write_alerts(&r.alert, json!({ "prep-failed": entry("git fetch 失敗", T0 - 60_000, "active", 1) }));
    r.h.core.tick(T0).await;
    write_alerts(&r.alert, json!({ "prep-failed": entry("切到 origin/main 失敗 12345 C:\\tmp\\abc", T0 - 60_000, "active", 2) }));
    r.h.core.tick(T0 + 31_000).await;
    assert_eq!(reqs(&r).len(), 1, "同一個 firstAt：原因文字變了不算新的一件");
    // 新的 firstAt（告警檔因原因改變或恢復後再發生而換新）才是新的一件
    write_alerts(&r.alert, json!({ "prep-failed": entry("別的原因", T0 + 40_000, "active", 1) }));
    r.h.core.tick(T0 + 62_000).await;
    assert_eq!(reqs(&r).len(), 2);
    // 舊版寫的去重檔（有 reason_key 欄位）照樣讀得進來
    let legacy = json!({ "v": 1, "items": { "daemon-dead": { "reason_key": "0123456789ab", "first_at": iso(T0 - 1_000), "first_ms": T0 - 1_000, "state": "sent", "tries": 0, "next_try_at": 0, "first_try_at": T0, "sent_at": T0, "room": "room_1", "cleared": false } } });
    let r2 = rig("room_1").await;
    std::fs::write(r2.h.work.path().join(SENT_FILE), legacy.to_string()).unwrap();
    write_alerts(&r2.alert, json!({ "daemon-dead": entry("x", T0 - 1_000, "active", 1) }));
    let mut c = new_core(&r2.h.fr, r2.h.work.path(), r2.h.sessions.path(), Arc::new(FakeSink::default()), T0);
    c.cfg.data_dir = Some(r2.dd.path().to_path_buf());
    c.tick(T0 + 5_000).await;
    assert!(reqs(&r2).is_empty(), "舊版去重檔記著已寄：不重寄");
}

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

// ---- 守門 ----

fn repo_root() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
}

fn read_repo(rel: &str) -> String {
    std::fs::read_to_string(repo_root().join(rel)).unwrap_or_else(|e| panic!("讀不到 {rel}：{e}")).replace("\r\n", "\n")
}

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() {
            rust_files(&p, out);
        } else if p.extension().is_some_and(|x| x == "rs") {
            out.push(p);
        }
    }
}

#[test]
fn 對照表三方一致_橋的表_通知種類表三_自動發佈的類別_後台的句子() {
    let mine: Vec<(String, String)> = CODE_TABLE.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
    assert_eq!(mine.len(), 12);
    for (cause, code) in &mine {
        assert_eq!(&cause.replace('-', "_"), code, "對照表只是連字號換底線的固定列舉");
        assert_eq!(code_of(cause), Some(code.as_str()));
    }
    // 自動發佈那邊的類別全集（把底線換回連字號）
    let publish = read_repo("release/auto_publish.mjs");
    let line = publish.lines().find(|l| l.starts_with("export const ALERT_CAUSES")).expect("找不到 ALERT_CAUSES");
    let mut causes: Vec<String> = line.split('\'').skip(1).step_by(2).map(str::to_string).collect();
    let mut mine_causes: Vec<String> = mine.iter().map(|(a, _)| a.clone()).collect();
    causes.sort();
    mine_causes.sort();
    assert_eq!(causes, mine_causes, "和 release/auto_publish.mjs 的 ALERT_CAUSES 逐項相同");
    // 通知種類.md 表三
    let doc = read_repo("docs/通知種類.md");
    let t3 = doc.split("## 表三").nth(1).expect("找不到表三");
    let mut doc_codes: Vec<String> = t3.lines().filter(|l| l.starts_with("| `")).filter_map(|l| l.split('`').nth(1)).map(str::to_string).collect();
    let mut mine_codes: Vec<String> = mine.iter().map(|(_, b)| b.clone()).collect();
    doc_codes.sort();
    mine_codes.sort();
    assert_eq!(doc_codes, mine_codes, "和 docs/通知種類.md 表三逐項相同");
    let sql = read_repo("supabase/migrations/20261218010000_patrol_failed_alert.sql");
    let mut sql_codes: Vec<String> = sql.lines().filter_map(|l| l.trim().strip_prefix("when '")).filter_map(|l| l.split('\'').next()).map(str::to_string).collect();
    sql_codes.sort();
    sql_codes.dedup();
    assert_eq!(sql_codes, mine_codes, "和後台登記的 12 句逐項相同");
}

#[test]
fn 守門_system_alert_動作名只出現在登記的出口檔() {
    let src = PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/src"));
    let mut files = vec![];
    rust_files(&src, &mut files);
    let mut hits: Vec<String> = vec![];
    for f in files {
        let rel = f.strip_prefix(&src).unwrap().to_string_lossy().replace('\\', "/");
        let is_test = rel.contains("/tests/") || rel.ends_with("tests.rs") || rel.ends_with("_tests.rs") || rel.starts_with("tests_");
        if !is_test && std::fs::read_to_string(&f).unwrap().contains("\"system_alert\"") {
            hits.push(rel);
        }
    }
    assert_eq!(hits, ["bridge/core/sys_alert.rs"], "system_alert 只准在這個出口呼叫");
}

#[test]
fn 守門_tick_有呼叫系統告警巡檢() {
    let core = crate::settings::src_scan::module_source("bridge/core.rs");
    assert!(core.contains("self.sys_alert_tick(now).await;"), "拿掉 tick 裡的呼叫，上面各個送出測試都會紅；這裡再擋一次原始碼");
}
