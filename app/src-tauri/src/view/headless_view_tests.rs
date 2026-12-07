// 無視窗版接上共用輪詢（#2863 (4)）。假後台沿用 view_poll 的那一份；金鑰用測試資料夾的純檔案，不碰系統金鑰庫。
use super::*;
use crate::auth;
use crate::view_handshake::Scope;
use crate::view_poll::tests::{request, FakeBackend};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

fn plain_key(dir: &Path) -> Result<device_id::DeviceKey, String> {
    device_id::load_or_create(dir, &auth::PlainFile)
}

/// 一份對照表是空的終端服務：這台任何名字都不是 ASN 開的夥伴
fn empty_terms(dir: &Path) -> Arc<LiveTerms> {
    use crate::launch::wezterm::{RealFs, RealRunner, WezTermDir};
    let none = dir.join("none");
    Arc::new(LiveTerms::fixed(WezTermDir { gui: None, cli: none.clone() }, none.clone(), dir.join("terms.json"), none, RealRunner, RealFs))
}

struct Rig {
    log: Arc<BridgeLog>,
    backend: FakeBackend,
    wake: Arc<tokio::sync::Notify>,
    task: tokio::task::JoinHandle<()>,
    dir: tempfile::TempDir,
}

fn start(batches: Vec<Vec<Value>>, can_view: fn(&Path) -> bool, setup: impl FnOnce(&Path)) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    bridge::update_settings(dir.path(), |s| s.allow_remote_launch = true).unwrap();
    setup(dir.path());
    let backend = FakeBackend::start(batches);
    let relay = Arc::new(Relay::new(backend.url.clone(), "k".into(), "t".into(), "w".into()));
    let (log, wake) = (Arc::new(BridgeLog::new(None)), Arc::new(tokio::sync::Notify::new()));
    let host = Arc::new(HeadlessPollHost { log: log.clone(), rt: tokio::runtime::Handle::current(), relay: relay.clone(), terms: empty_terms(dir.path()), data_dir: dir.path().into(), net: None, key: plain_key });
    let task = tokio::spawn(serve(host, relay, dir.path().into(), "t".into(), wake.clone(), can_view));
    wake.notify_one();
    Rig { log, backend, wake, task, dir }
}

async fn until(what: &str, mut ok: impl FnMut() -> bool) {
    let t = Instant::now();
    while !ok() {
        assert!(t.elapsed() < Duration::from_secs(10), "等不到：{what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn d_key() -> (tempfile::TempDir, device_id::DeviceKey) {
    let d = tempfile::tempdir().unwrap();
    let k = plain_key(d.path()).unwrap();
    (d, k)
}

#[tokio::test]
async fn 不是內建終端的夥伴_接受之前就拒絕_紀錄講白話() {
    let (_dd, d) = d_key();
    let r = start(vec![vec![request(&d, Scope::View)]], |_| true, |_| {});
    until("拒絕", || r.backend.count("term_view_stop") == 1).await;
    assert_eq!(r.backend.count("term_view_accept"), 0, "不能接受");
    assert_eq!(r.backend.bodies("term_view_stop")[0]["reason"], "rejected");
    assert!(r.log.has(NO_WINDOW_LINE) && r.log.has("reason=no_window"), "{:?}", r.log.recent());
    // 安全通知照舊：第一次看到的設備記住並通知本人
    assert_eq!(r.backend.count("device_key_alert"), 1);
    r.task.abort();
}

#[tokio::test]
async fn 金鑰變了_拒絕_通知本人_紀錄講清楚沒有重新認的操作() {
    let (_dd, d) = d_key();
    let (_od, old) = d_key();
    let old_pub = old.public_b64();
    let r = start(vec![vec![request(&d, Scope::Input)]], |_| true, |dir| {
        device_id::live::see(dir, "d", "工作機", &old_pub, 1).unwrap();
    });
    until("拒絕", || r.backend.count("term_view_stop") == 1).await;
    assert_eq!(r.backend.count("term_view_accept"), 0);
    assert_eq!(r.backend.bodies("device_key_alert"), vec![json!({ "peer": "d", "kind": "changed", "fp": device_id::fingerprint(&d.public_b64()) })]);
    assert!(r.log.has("沒有「重新認這台」的操作"), "{:?}", r.log.recent());
    assert_eq!(device_id::live::known(r.dir.path()).unwrap().peer("d").unwrap().sign_pub, old_pub, "記住的公鑰不改");
    r.task.abort();
}

#[tokio::test]
async fn 這台不能被看_寫一行白話_不查後台也不上傳公鑰() {
    let r = start(vec![], |_| false, |_| {});
    tokio::time::timeout(Duration::from_secs(5), r.task).await.expect("該直接結束").unwrap();
    assert!(r.log.has(NOT_VIEWABLE_LINE), "{:?}", r.log.recent());
    assert_eq!(r.backend.count("term_view_pending") + r.backend.count("device_key_publish"), 0);
    let _keep = (r.wake, r.dir);
}

#[test]
fn 能不能被看的說明_要金鑰保護而且遠端管理開著() {
    let d = tempfile::tempdir().unwrap();
    bridge::update_settings(d.path(), |s| s.allow_remote_launch = true).unwrap();
    assert!(!screen_viewable(d.path()), "沒有包過的設備金鑰：不能");
}

#[test]
fn 紀錄的誰_和電腦版紅條同一個組法() {
    let (_dd, d) = d_key();
    let who = input_consent::bar_label(&input_consent::who_of(&device_id::KnownPeers::default(), "d", "工作機", &d.public_b64(), device_id::Tofu::New));
    assert!(who.starts_with("工作機（指紋 ") && who.ends_with("第一次連線）"), "{who}");
}
