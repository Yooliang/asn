// 無視窗版接上共用輪詢（#2863 (4)）。假後台沿用 view_poll 的那一份；金鑰用測試資料夾的純檔案，不碰系統金鑰庫。
use super::*;
use crate::auth;
use crate::bridge;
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

fn start(batches: Vec<Vec<Value>>, can_view: fn(&Path) -> Result<(), String>, setup: impl FnOnce(&Path)) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    crate::settings::account_security::put(dir.path(), "remote_launch", true).unwrap();
    setup(dir.path());
    let backend = FakeBackend::start(batches);
    let relay = Arc::new(Relay::new(backend.url.clone(), "k".into(), "t".into(), "w".into()));
    let (log, wake) = (Arc::new(BridgeLog::new(None)), Arc::new(tokio::sync::Notify::new()));
    let host = Arc::new(HeadlessPollHost { log: log.clone(), rt: tokio::runtime::Handle::current(), relay: relay.clone(), terms: empty_terms(dir.path()), data_dir: dir.path().into(), net: None, key: plain_key, gate_note: Default::default() });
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
    let r = start(vec![vec![request(&d, Scope::View)]], |_| Ok(()), |_| {});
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
    let r = start(vec![vec![request(&d, Scope::Input)]], |_| Ok(()), |dir| {
        device_id::live::see(dir, "d", "工作機", &old_pub, 1).unwrap();
    });
    until("拒絕", || r.backend.count("term_view_stop") == 1).await;
    assert_eq!(r.backend.count("term_view_accept"), 0);
    assert_eq!(r.backend.bodies("device_key_alert"), vec![json!({ "peer": "d", "kind": "changed", "fp": device_id::fingerprint(&d.public_b64()) })]);
    assert!(r.log.has("沒有「重新認這台」的操作；如果是你重裝了那台，把它的 ASN 更新到最新版、登入同一個帳號再連一次，就會自動認得"), "{:?}", r.log.recent());
    assert_eq!(device_id::live::known(r.dir.path()).unwrap().peer("d").unwrap().sign_pub, old_pub, "記住的公鑰不改");
    r.task.abort();
}

#[tokio::test]
async fn 這台不能被看_寫一行白話原因_不查後台也不上傳公鑰_不重複刷() {
    let r = start(vec![], |_| Err("測試".to_string()), |_| {});
    until("寫原因", || r.log.has(NOT_VIEWABLE_LINE)).await;
    for _ in 0..3 {
        r.wake.notify_one();
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(!r.task.is_finished(), "權限之後改好要能自動放行，不能結束");
    assert_eq!(r.log.recent().iter().filter(|l| l.contains(NOT_VIEWABLE_LINE)).count(), 1, "{:?}", r.log.recent());
    assert_eq!(r.backend.count("term_view_pending") + r.backend.count("device_key_publish"), 0);
    r.task.abort();
}

#[cfg(all(unix, not(feature = "gui")))]
#[test]
fn 能不能被看的說明_條件齊備為真_缺一為假() {
    use std::os::unix::fs::PermissionsExt;
    let d = tempfile::tempdir().unwrap();
    std::fs::set_permissions(d.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    plain_key(d.path()).unwrap();
    crate::settings::account_security::put(d.path(), "remote_launch", true).unwrap();
    assert!(screen_viewable(d.path()), "金鑰檔 0600、資料夾只有本人可寫、遠端管理開：可被看");
    crate::settings::account_security::put(d.path(), "remote_launch", false).unwrap();
    assert!(!screen_viewable(d.path()), "遠端管理關");
    crate::settings::account_security::put(d.path(), "remote_launch", true).unwrap();
    let key = d.path().join(device_id::KEY_FILE);
    std::fs::set_permissions(&key, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(!screen_viewable(d.path()), "金鑰檔太寬");
    std::fs::set_permissions(&key, std::fs::Permissions::from_mode(0o600)).unwrap();
    std::fs::set_permissions(d.path(), std::fs::Permissions::from_mode(0o775)).unwrap();
    assert!(!screen_viewable(d.path()), "資料夾同群組可寫");
}

#[cfg(all(unix, not(feature = "gui")))]
#[tokio::test]
async fn 真的判斷接在輪詢上_合格就上傳公鑰開始輪詢_不合格不啟動() {
    let ok = start(vec![], headless_view_gate::verdict, |dir| {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    });
    until("合格：上傳公鑰", || ok.backend.count("device_key_publish") >= 1).await;
    ok.task.abort();
    let bad = start(vec![], headless_view_gate::verdict, |dir| {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o777)).unwrap();
    });
    until("不合格：寫原因", || bad.log.has("資料夾別人也能寫入")).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(bad.backend.count("device_key_publish") + bad.backend.count("term_view_pending"), 0);
    assert!(!bad.task.is_finished());
    bad.task.abort();
}

#[test]
fn 紀錄的誰_和電腦版紅條同一個組法() {
    let (_dd, d) = d_key();
    let who = input_consent::bar_label(&input_consent::who_of(&device_id::KnownPeers::default(), "d", "工作機", &d.public_b64(), device_id::Tofu::New));
    assert!(who.starts_with("工作機（指紋 ") && who.ends_with("第一次連線）"), "{who}");
}

#[cfg(all(unix, not(feature = "gui")))]
mod gate_log {
    use super::*;
    use crate::view_poll::ViewPollHost;
    use std::os::unix::fs::PermissionsExt;

    fn chmod(p: &Path, mode: u32) {
        std::fs::set_permissions(p, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    fn host_in(dir: &Path) -> (Arc<HeadlessPollHost>, Arc<BridgeLog>) {
        let log = Arc::new(BridgeLog::new(None));
        let relay = Arc::new(Relay::new("http://127.0.0.1:1".into(), "k".into(), "t".into(), "w".into()));
        let host = HeadlessPollHost { log: log.clone(), rt: tokio::runtime::Handle::current(), relay, terms: empty_terms(dir), data_dir: dir.into(), net: None, key: plain_key, gate_note: Default::default() };
        (Arc::new(host), log)
    }

    fn ready(dir: &Path) {
        crate::settings::account_security::put(dir, "remote_launch", true).unwrap();
        let key = dir.join(device_id::KEY_FILE);
        std::fs::write(&key, "k").unwrap();
        chmod(&key, 0o600);
        chmod(dir, 0o700);
    }

    #[tokio::test]
    async fn 三個條件各少一項_紀錄各有一句不同的白話原因() {
        let mut seen = Vec::new();
        for (what, phrase) in [("遠端管理關", "遠端管理關著"), ("金鑰檔權限", "設備金鑰檔的權限不合格（要只有本人可讀寫"), ("資料夾別人可寫", "資料夾別人也能寫入")] {
            let d = tempfile::tempdir().unwrap();
            ready(d.path());
            let (host, log) = host_in(d.path());
            host.gate_result(d.path(), &headless_view_gate::verdict(d.path()));
            assert!(!log.has(NOT_VIEWABLE_LINE), "{what}：齊備時不該寫不能被看 {:?}", log.recent());
            match what {
                "遠端管理關" => crate::settings::account_security::put(d.path(), "remote_launch", false).unwrap(),
                "金鑰檔權限" => chmod(&d.path().join(device_id::KEY_FILE), 0o644),
                _ => chmod(d.path(), 0o777),
            }
            let verdict = headless_view_gate::verdict(d.path());
            assert!(verdict.is_err(), "{what}");
            host.gate_result(d.path(), &verdict);
            host.gate_result(d.path(), &verdict);
            let lines: Vec<String> = log.recent().into_iter().filter(|l| l.contains(NOT_VIEWABLE_LINE)).collect();
            assert_eq!(lines.len(), 1, "{what}：同一個原因只寫一次 {lines:?}");
            assert!(lines[0].contains(phrase), "{what}：{lines:?}");
            assert!(!lines[0].contains(d.path().to_str().unwrap()), "紀錄不含路徑");
            seen.push(phrase);
        }
        seen.sort();
        seen.dedup();
        assert_eq!(seen.len(), 3);
    }

    #[tokio::test]
    async fn 權限改好之後_紀錄寫一行恢復() {
        let d = tempfile::tempdir().unwrap();
        ready(d.path());
        let (host, log) = host_in(d.path());
        chmod(&d.path().join(device_id::KEY_FILE), 0o644);
        host.gate_result(d.path(), &headless_view_gate::verdict(d.path()));
        chmod(&d.path().join(device_id::KEY_FILE), 0o600);
        host.gate_result(d.path(), &headless_view_gate::verdict(d.path()));
        assert!(log.has("現在可以讓同一個本人的別台看畫面與打字了"), "{:?}", log.recent());
    }
}

#[cfg(not(feature = "gui"))]
mod key_state_tests {
    use super::*;
    use crate::key_bind::tests::FakeApi;
    use crate::key_bind::{read_state, KeyState};

    fn serve_with(api: &FakeApi) -> Rig {
        let dir = tempfile::tempdir().unwrap();
        crate::settings::account_security::put(dir.path(), "remote_launch", true).unwrap();
        let relay = Arc::new(Relay::new(api.url.clone(), "k".into(), "t".into(), "w".into()));
        let (log, wake) = (Arc::new(BridgeLog::new(None)), Arc::new(tokio::sync::Notify::new()));
        let host = Arc::new(HeadlessPollHost { log: log.clone(), rt: tokio::runtime::Handle::current(), relay: relay.clone(), terms: empty_terms(dir.path()), data_dir: dir.path().into(), net: None, key: plain_key, gate_note: Default::default() });
        let task = tokio::spawn(serve(host, relay, dir.path().into(), "t".into(), wake.clone(), |_| Ok(())));
        wake.notify_one();
        Rig { log, backend: crate::view_poll::tests::FakeBackend::start(vec![]), wake, task, dir }
    }

    #[tokio::test]
    async fn 啟動上傳公鑰_signed_為假_bridge_log_寫提示_狀態檔記下_不自動要短碼() {
        let api = FakeApi::start();
        api.on("device_key_publish", 200, r#"{"ok":true,"signed":false}"#).on("term_view_pending", 200, r#"{"requests":[],"active":[]}"#);
        let r = serve_with(&api);
        until("提示", || r.log.has("asn-bridge remote bind")).await;
        assert!(r.log.has("bind: 這台的設備金鑰還沒有登記為你本人"));
        assert_eq!(read_state(r.dir.path()), Some(KeyState::Unsigned));
        assert_eq!(api.count("device_key_bind_start"), 0);
        r.task.abort();
    }

    #[tokio::test]
    async fn 啟動上傳公鑰_被擋_當成待核准_bridge_log_寫原因_不洪水重試() {
        let api = FakeApi::start();
        api.on("device_key_publish", 409, r#"{"error":"sign_required"}"#).on("term_view_pending", 200, r#"{"requests":[],"active":[]}"#);
        let r = serve_with(&api);
        until("原因", || r.log.has("換過了")).await;
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(api.count("device_key_publish"), 1, "第一次之後至少隔 10 分鐘才會再試");
        assert_eq!(read_state(r.dir.path()), Some(KeyState::NeedsBind));
        r.task.abort();
    }
}
