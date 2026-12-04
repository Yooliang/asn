//! 給視窗裡 asn-cli 讀的目錄快照檔（`directory/<程序編號>.json`）：橋每輪認完人之後，把名單上有代號、有程序編號的視窗各寫一份；
//! 視窗不在了就把殘檔清掉。檔裡只有代號與來源佐證，沒有名字。
use super::*;

const SID_A: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SID_B: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ID_A: &str = "p_aaaaaaaaaaaaaaaaaaaa";
const ID_B: &str = "p_bbbbbbbbbbbbbbbbbbbb";

/// 快照檔的來源確認：橋端寫的啟動時間與命令列端（asn-cli）查的啟動時間必須是同一個值。
/// 用真的橋（不換掉 `created`）與真的命令列環境，對同一個程序各算一次：單位（毫秒）、來源都要一致，否則命令列端永遠對不上
#[tokio::test]
async fn 橋端與命令列端算同一個程序的啟動時間_單位與來源一致() {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    let relay = Arc::new(Relay::new(fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let alive: Arc<dyn Fn(u32) -> bool + Send + Sync> = Arc::new(|p| p < 90_000);
    // 不呼叫 set_created：用正式的預設值
    let core = Core::new(cfg(work.path(), sessions.path()), relay, Arc::new(FakeSink::default()), NONCE, Arc::new(BridgeLog::new(None)), alive, T0);
    let pid = std::process::id();
    let cli_started = crate::cli::env::real_started();
    let (bridge_side, cli_side) = (core.test_created_ms(pid), cli_started(pid));
    assert!(bridge_side.is_some(), "這台機器上查得到自己的啟動時間");
    assert_eq!(bridge_side, cli_side, "橋端 created 與命令列端 env.started 要相等");
    assert_eq!(core.test_bridge_stamp(), crate::bridge::directory_snapshot::Bridge { pid, started: bridge_side.unwrap() });
}

/// 兩個同名的視窗：各寫各的代號（不是併成一份）；其中一個視窗不在了，下一輪只剩另一份。
/// 對只認名字的舊寫法：寫入以名字為檔名或鍵的話，後寫的會蓋掉前一個，這裡的兩份檔就不會同時對
#[tokio::test]
async fn 快照檔_同名的兩個視窗各寫各的代號_視窗不在了殘檔清掉() {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    put_session_with_id(sessions.path(), 5000, "同名", SID_A);
    put_session_with_id(sessions.path(), 5001, "同名", SID_B);
    // 之前的版本留下的「對話編號 → 夥伴編號」：目錄第一次建檔時照它接號，兩位的代號就是固定值
    let seeded = json!({ "version": 1, "sessions": { SID_A: { "partner_id": ID_A, "seen": T0 }, SID_B: { "partner_id": ID_B, "seen": T0 } } });
    std::fs::write(work.path().join(crate::partner::store::OLD_SESSIONS_FILE), seeded.to_string()).unwrap();
    let sink = Arc::new(FakeSink::default());
    let mut core = new_core(&fr, work.path(), sessions.path(), sink, T0);
    core.refresh_roster(T0).await;
    let dir = work.path().join("directory");
    let id_in = |pid: u32| crate::bridge::directory_snapshot::read(work.path(), pid).map(|e| e.partner_id.to_string());
    assert_eq!(id_in(5000).as_deref(), Some(ID_A), "同名的兩個視窗，5000 是 A");
    assert_eq!(id_in(5001).as_deref(), Some(ID_B), "5001 是 B");
    let text = std::fs::read_to_string(dir.join("5000.json")).unwrap();
    assert!(!text.contains("同名"), "快照檔裡沒有名字");
    std::fs::remove_file(sessions.path().join("5000.json")).unwrap();
    core.refresh_roster(T0 + 1_000).await;
    assert!(!dir.join("5000.json").exists(), "視窗不在了：殘檔清掉");
    assert_eq!(id_in(5001).as_deref(), Some(ID_B));
}
