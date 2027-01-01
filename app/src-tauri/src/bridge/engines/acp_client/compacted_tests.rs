use super::usage_tests::fake_client_env;
use super::ContextRead;
use std::sync::Arc;

#[tokio::test]
async fn _1917_程式說壓縮好了才算一次_失敗不算_換對話從零算() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().display().to_string();
    let c = fake_client_env(&dir, "", &[("FAKE_ACP_META_USAGE", "9000")], Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let sid = c.new_session(&cwd).await.unwrap();
    c.prompt(&sid, "@@NOCOMPACT", 10_000).await.unwrap();
    assert_eq!(c.compacted(&sid), None, "壓縮沒成功不算");
    c.prompt(&sid, "@@COMPACT", 10_000).await.unwrap();
    c.prompt(&sid, "@@COMPACT", 10_000).await.unwrap();
    let seen = c.compacted(&sid).unwrap();
    assert_eq!((seen.times, c.context_read(&sid)), (2, ContextRead::UsedOnly(9000)));
    assert!(seen.last_ms > 0 && seen.read_ms >= seen.last_ms, "{seen:?}");
    c.new_session(&cwd).await.unwrap();
    assert_eq!(c.compacted(&sid), None);
    c.stop();
}

#[tokio::test]
async fn _1917_壓縮後還沒報新的用量_讀數的時間不往前走() {
    let dir = tempfile::tempdir().unwrap();
    let c = fake_client_env(&dir, "", &[], Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let sid = c.new_session(&dir.path().display().to_string()).await.unwrap();
    c.prompt(&sid, "@@COMPACT", 10_000).await.unwrap();
    assert_eq!(c.compacted(&sid).map(|s| (s.times, s.read_ms)), Some((1, 0)), "沒有新讀數，不能拿壓縮前的來判斷");
    c.stop();
    let c = fake_client_env(&dir, "800,1000", &[], Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let sid = c.new_session(&dir.path().display().to_string()).await.unwrap();
    c.prompt(&sid, "@@COMPACT", 10_000).await.unwrap();
    let seen = c.compacted(&sid).unwrap();
    assert!(seen.read_ms >= seen.last_ms, "會隨時報用量的，照它報的時間：{seen:?}");
    c.stop();
}
