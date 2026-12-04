//! 給視窗裡 asn-cli 讀的名字對照檔（`names/<程序編號>.json`）：橋每輪認完人之後，依夥伴目錄記的現名與顯示名寫；
//! 沒有要寫的就把殘檔清掉。目錄的現名與顯示名取自同一個來源，所以正常情況一份都不會有。
use super::*;

const SID_A: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SID_B: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/// windows＝(程序編號, 名字, 對話編號)
async fn rig(windows: &[(u32, &str, &str)]) -> H {
    let fr = FakeRelay::start();
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    for (pid, name, sid) in windows {
        put_session_with_id(sessions.path(), *pid, name, sid);
    }
    let sink = Arc::new(FakeSink::default());
    let mut core = new_core(&fr, work.path(), sessions.path(), sink.clone(), T0);
    // 改名測試不要真的去動終端對照表
    core.set_relabel(Arc::new(|_, _| crate::launch::term::Relabel::NoRows));
    core.refresh_roster(T0).await;
    H { core, fr, sink, work, sessions }
}

/// 名字對照檔的來源確認：橋端寫的啟動時間與命令列端（asn-cli）查的啟動時間必須是同一個值。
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
    assert_eq!(core.test_bridge_stamp(), crate::bridge::name_files::Bridge { pid, started: bridge_side.unwrap() });
}

/// 目錄記的現名與顯示名相同：整輪都沒有要寫的對照檔，不建資料夾；上一版留下的殘檔下一輪重掃就清掉
#[tokio::test]
async fn 對照檔_現名與顯示名相同_不寫_殘檔清掉() {
    let mut h = rig(&[(5000, "T-甲", SID_A), (5001, "T-乙", SID_B)]).await;
    let names_dir = h.work.path().join("names");
    assert!(!names_dir.exists(), "沒有要寫的，從頭到尾不建資料夾");
    std::fs::create_dir_all(&names_dir).unwrap();
    std::fs::write(names_dir.join("5000.json"), json!({"pid": 5000, "sessionId": SID_A, "raw": "my partner", "effective": "T-甲"}).to_string()).unwrap();
    h.core.refresh_roster(T0 + 1_000).await;
    assert!(!names_dir.join("5000.json").exists(), "殘檔清掉");
}
