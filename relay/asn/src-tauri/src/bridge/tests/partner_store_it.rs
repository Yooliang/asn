//! #2479 步驟 0：夥伴編號持久保存接到橋上。
//! partner_sync 成功就記「對話編號 → 夥伴編號」、重建橋之後還在、名單上的視窗帶夥伴編號；
//! 既有以名字為鍵的行為（`partner_id(名字)`）、上傳給後台的內容都不變。
use super::*;
use crate::bridge::partner_store::{PartnerStore, PARTNER_SESSIONS_FILE};

const SID: &str = "sess-0001-aaaa";

fn answer(fr: &FakeRelay, name: &str) {
    fr.st.lock().unwrap().partner_resp = Some(json!({"ok": true, "partners": [{"name": name, "partner_id": PID_B}]}));
}

fn win_pid(core: &Core, name: &str) -> Option<String> {
    core.roster.iter().find(|w| w.name == name).and_then(|w| w.partner_id.clone())
}

fn stored(work: &std::path::Path, sid: &str) -> Option<String> {
    PartnerStore::load(&work.join(PARTNER_SESSIONS_FILE), T0).0.get(sid).map(String::from)
}

#[tokio::test]
async fn partner_sync_成功就存檔_視窗帶夥伴編號_既有名字對照不變() {
    let fr = FakeRelay::start();
    answer(&fr, "T-乙");
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    put_session_with_id(sessions.path(), 5001, "T-乙", SID);
    let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), T0);
    core.refresh_roster(T0).await;
    assert_eq!(stored(work.path(), SID).as_deref(), Some(PID_B), "存檔：對話編號 → 夥伴編號");
    assert_eq!(win_pid(&core, "T-乙").as_deref(), Some(PID_B), "同一輪回應之後視窗就帶夥伴編號");
    assert_eq!(core.partner_id("T-乙"), Some(PID_B), "名字為鍵的對照照舊");
    // 上傳給後台的內容沒有多欄位
    let posts = fr.st.lock().unwrap().partner_posts.clone();
    assert_eq!(posts, vec![json!({"windows": [{"name": "T-乙", "engine": "claude", "session_id": SID}, {"name": "T-ASN", "engine": "asn"}]})]);
    for r in fr.rosters() {
        assert!(!r.to_string().contains("partner_id"), "名單上傳不帶夥伴編號：{r}");
    }
}

#[tokio::test]
async fn 重建橋之後還在_後台不通也帶得出夥伴編號() {
    let fr = FakeRelay::start();
    answer(&fr, "T-乙");
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    put_session_with_id(sessions.path(), 5001, "T-乙", SID);
    {
        let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), T0);
        core.refresh_roster(T0).await;
    }
    // 重開：新的橋、後台不支援 partner_sync（404）
    let fr2 = FakeRelay::start();
    let mut core2 = new_core(&fr2, work.path(), sessions.path(), Arc::new(FakeSink::default()), T0 + 60_000);
    core2.refresh_roster(T0 + 60_000).await;
    assert_eq!(core2.partner_id("T-乙"), None, "名字為鍵的記憶體對照重開就沒了（這張不改它）");
    assert_eq!(win_pid(&core2, "T-乙").as_deref(), Some(PID_B), "存檔還在：視窗仍帶夥伴編號");
}

#[tokio::test]
async fn 改名之後同一段對話仍是同一個夥伴編號() {
    let fr = FakeRelay::start();
    answer(&fr, "T-乙");
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    put_session_with_id(sessions.path(), 5001, "T-乙", SID);
    let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), T0);
    core.refresh_roster(T0).await;
    put_session_with_id(sessions.path(), 5001, "T-新名", SID);
    fr.st.lock().unwrap().partner_resp = None; // 後台這一輪不回
    core.refresh_roster(T0 + 10_000).await;
    assert_eq!(win_pid(&core, "T-新名").as_deref(), Some(PID_B), "對話編號沒變，名字不重要");
}

#[tokio::test]
async fn 壞檔不影響收發_記一行_下一次同步就換成好檔() {
    let fr = FakeRelay::start();
    answer(&fr, "T-乙");
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    put_session_with_id(sessions.path(), 5001, "T-乙", SID);
    std::fs::write(work.path().join(PARTNER_SESSIONS_FILE), "壞掉了{").unwrap();
    let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), T0);
    assert_eq!(core.log.count("partner store unreadable"), 1);
    core.refresh_roster(T0).await;
    assert_eq!(core.partner_id("T-乙"), Some(PID_B), "夥伴編號照常拿到");
    assert_eq!(stored(work.path(), SID).as_deref(), Some(PID_B));
}

#[tokio::test]
async fn 後台不支援時不建檔_視窗沒有夥伴編號() {
    let fr = FakeRelay::start(); // partner_resp 沒設定＝404
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    put_session_with_id(sessions.path(), 5001, "T-乙", SID);
    let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), T0);
    core.refresh_roster(T0).await;
    assert!(!work.path().join(PARTNER_SESSIONS_FILE).exists());
    assert_eq!(win_pid(&core, "T-乙"), None);
}

#[tokio::test]
async fn 同名兩個視窗_後台整批跳過_不存也不猜() {
    let fr = FakeRelay::start();
    answer(&fr, "T-乙");
    let work = tempfile::tempdir().unwrap();
    let sessions = tempfile::tempdir().unwrap();
    put_session_with_id(sessions.path(), 5001, "T-乙", SID);
    put_session_with_id(sessions.path(), 5002, "T-乙", "sess-0002-bbbb");
    let mut core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), T0);
    core.refresh_roster(T0).await;
    assert_eq!(stored(work.path(), SID), None);
    assert_eq!(stored(work.path(), "sess-0002-bbbb"), None);
}
