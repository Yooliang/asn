//! asn#3061：有 Claude 設定資料夾讀不開時的收發橋
use super::*;

#[tokio::test]
async fn _3061_有claude資料夾讀不開_名單照常更新_看不到的狀態檔不清() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    let broken = h.work.path().join("broken-sessions");
    std::fs::write(&broken, "x").unwrap();
    h.core.cfg.sessions_dir = vec![h.sessions.path().to_path_buf(), broken].into();
    // 讀不開那邊某段對話的狀態檔，舊到平常會被清掉
    let st = h.work.path().join("mod-status");
    std::fs::create_dir_all(&st).unwrap();
    std::fs::write(st.join("sid-unseen.json"), json!({"sessionId":"sid-unseen","state":"busy","at":T0 - 31 * 60 * 1000}).to_string()).unwrap();
    put_session(h.sessions.path(), 5001, "T-乙", "idle", 200);
    h.core.refresh_roster(T0 + 1).await;
    assert!(h.core.roster.iter().any(|w| w.pid == 5001), "讀得開的照常更新");
    assert!(st.join("sid-unseen.json").exists());
}
