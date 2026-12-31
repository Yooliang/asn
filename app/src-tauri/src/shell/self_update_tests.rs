//! 無視窗版自己更新（#2863）的回歸測試。測試檔是真的用一把測試金鑰簽過的（tests/fixtures/self_update，私鑰沒有進版本庫）。
use super::*;
use crate::relay::tests::fake_server;
use std::collections::HashMap;

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/self_update");

fn fixture(file: &str) -> Vec<u8> {
    std::fs::read(format!("{FIXTURES}/{file}")).unwrap()
}
fn text(file: &str) -> String {
    String::from_utf8(fixture(file)).unwrap()
}
fn pubkey() -> String {
    text("test.pub")
}

pub(super) const BRIDGE: &str = "asn-bridge_9.9.9_linux_x86_64";
pub(super) const CLI: &str = "asn-cli_9.9.9_linux_x86_64";

fn check(file: &str, bytes: &[u8], bin: &str, arch: &str) -> Result<String, &'static str> {
    verify(&pubkey(), bytes, &text(&format!("{file}.sig")), bin, arch).map_err(|e| e.say)
}

#[test]
fn 真的簽過的檔驗得過_版本取自簽章() {
    assert_eq!(check(BRIDGE, &fixture(BRIDGE), "asn-bridge", "x86_64"), Ok("9.9.9".into()));
    assert_eq!(check(CLI, &fixture(CLI), "asn-cli", "x86_64"), Ok("9.9.9".into()));
}

#[test]
fn 內容_註記_處理器_程式_公鑰任一不符就驗章不過() {
    let mut changed = fixture(BRIDGE);
    changed.push(b'\n');
    assert_eq!(check(BRIDGE, &changed, "asn-bridge", "x86_64"), Err(BAD_SIGNATURE));
    // 改簽章裡的檔名註記（版本改大）：全域簽章對不上
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD;
    let inner = String::from_utf8(b64.decode(text(&format!("{BRIDGE}.sig")).trim()).unwrap()).unwrap();
    let edited = b64.encode(inner.replace("_9.9.9_", "_9.9.10_"));
    assert_eq!(verify(&pubkey(), &fixture(BRIDGE), &edited, "asn-bridge", "x86_64").map_err(|e| e.say), Err(BAD_SIGNATURE));
    // 簽章是真的，但簽的是別的處理器、別的程式
    let arm = "asn-bridge_9.9.9_linux_aarch64";
    assert_eq!(check(arm, &fixture(arm), "asn-bridge", "x86_64"), Err(BAD_SIGNATURE));
    assert_eq!(check(CLI, &fixture(CLI), "asn-bridge", "x86_64"), Err(BAD_SIGNATURE));
    // 正式公鑰不認測試金鑰簽的檔
    let official = Source::official().unwrap();
    assert_eq!(verify(&official.pubkey, &fixture(BRIDGE), &text(&format!("{BRIDGE}.sig")), "asn-bridge", "x86_64").map_err(|e| e.say), Err(BAD_SIGNATURE));
}

#[test]
fn 公鑰與下載位置來自電腦版設定與發版腳本() {
    let s = Source::official().unwrap();
    let conf: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    assert_eq!(s.pubkey, conf["plugins"]["updater"]["pubkey"].as_str().unwrap());
    assert_eq!(s.latest_url, "https://asnmessenger.web.app/update/latest.json");
    let release = include_str!("../../../../release/github_release.mjs");
    let repo = release.split("export const REPO = '").nth(1).unwrap().split('\'').next().unwrap();
    assert_eq!(s.release_base, format!("https://github.com/{repo}/releases/download/"));
    let names = include_str!("../../../../release/linux_latest_lib.mjs");
    assert!(names.contains(&format!("export const LINUX_PLATFORM = '{LINUX_SITE_KEY}'")), "官網 latest.json 的 Linux 項要和發版腳本同一個鍵");
    for bin in BINS {
        assert!(names.contains(&format!("`{bin}_${{version}}_linux_${{arch}}`")), "發版腳本的檔名要和這裡一樣：{bin}");
        assert!(vi::url_allowed(&format!("{}v9.9.9/{}", s.release_base, asset_name(bin, "9.9.9", "aarch64")), GITHUB, REPO_PATH));
    }
}

#[test]
fn 轉址只跟到名單上的主機() {
    let ok = |u: &str| net::redirect_allowed(&reqwest::Url::parse(u).unwrap(), REDIRECT_HOSTS);
    assert!(ok("https://release-assets.githubusercontent.com/github-production-release-asset/1?sp=r"));
    assert!(ok("https://objects.githubusercontent.com/x"));
    for u in ["http://objects.githubusercontent.com/x", "https://example.com/x", "https://githubusercontent.com.example.com/x", "https://a@github.com/x", "https://github.com:8443/x"] {
        assert!(!ok(u), "{u}");
    }
}

#[derive(Default)]
pub(super) struct Files(HashMap<String, Vec<u8>>);
impl Fetch for Files {
    fn get_text(&self, url: &str, max: u64) -> Result<String, String> {
        let mut b = vec![];
        self.download(url, &mut b, max)?;
        Ok(String::from_utf8(b).unwrap())
    }
    fn download(&self, url: &str, out: &mut dyn std::io::Write, _max: u64) -> Result<u64, String> {
        let Some(b) = self.0.get(url) else { return Err("官方下載網站回 404（網址不在預期內或服務暫時不可用）".into()) };
        out.write_all(b).unwrap();
        Ok(b.len() as u64)
    }
}

pub(super) fn source() -> Source {
    Source { latest_url: "https://asnmessenger.web.app/update/latest.json".into(), release_base: "https://github.com/Yooliang/asn/releases/download/".into(), pubkey: pubkey() }
}

/// 官網說最新是 `version`，Release 上 `version` 底下放的是 `signed` 那一版簽過的兩個檔
pub(super) fn site(version: &str, signed: &[(&str, &str)]) -> Files {
    let latest = format!(r#"{{"version":"{version}","platforms":{{"windows-x86_64":{{"signature":"s","url":"u"}},"linux-x86_64":{{"signature":"s","url":"u"}}}}}}"#);
    site_with(version, signed, &latest)
}

pub(super) fn site_with(version: &str, signed: &[(&str, &str)], latest: &str) -> Files {
    let mut f = Files::default();
    f.0.insert(source().latest_url, latest.as_bytes().to_vec());
    for (bin, fixture_name) in signed {
        let url = format!("{}v{version}/{}", source().release_base, asset_name(bin, version, "x86_64"));
        f.0.insert(format!("{url}.sig"), fixture(&format!("{fixture_name}.sig")));
        f.0.insert(url, fixture(fixture_name));
    }
    f
}

#[cfg(unix)]
pub(super) fn plan_with(files: &Files, current: &str, dir: &Path) -> Result<Plan, &'static str> {
    let source = source();
    let env = Env { source: &source, latest: files, assets: files, exec: &vi::RealExec, current, arch: "x86_64" };
    prepare(&env, dir).map_err(|e| e.say)
}

#[cfg(unix)]
pub(super) fn installed() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join("asn-bridge"), "old bridge").unwrap();
    std::fs::write(d.path().join("asn-cli"), "old cli").unwrap();
    d
}

#[cfg(unix)]
pub(super) fn read(d: &Path, file: &str) -> String {
    std::fs::read_to_string(d.join(file)).unwrap_or_default()
}

#[cfg(unix)]
#[test]
fn 下載驗章試跑都過才算準備好_換檔留上一版並寫記號() {
    let d = installed();
    let files = site("9.9.9", &[("asn-bridge", BRIDGE), ("asn-cli", CLI)]);
    let Ok(Plan::Ready { version, files }) = plan_with(&files, "0.3.12", d.path()) else { panic!("要能準備好") };
    assert_eq!(version, "9.9.9");
    assert_eq!(read(d.path(), "asn-bridge"), "old bridge", "準備階段不動現有的檔");
    swap(d.path(), &files, "0.3.12", "9.9.9").unwrap();
    assert_eq!(std::fs::read(d.path().join("asn-bridge")).unwrap(), fixture(BRIDGE));
    assert_eq!(std::fs::read(d.path().join("asn-cli")).unwrap(), fixture(CLI));
    assert_eq!((read(d.path(), "asn-bridge.prev"), read(d.path(), "asn-cli.prev")), ("old bridge".into(), "old cli".into()));
    assert_eq!(read(d.path(), PENDING), "from=0.3.12\nto=9.9.9\ntries=0\n");
}

#[cfg(unix)]
#[test]
fn 換檔中途失敗_兩個檔都回原樣_不留記號() {
    let d = installed();
    let new_cli = d.path().join("new-cli");
    std::fs::write(&new_cli, "new cli").unwrap();
    let files = [("asn-bridge", d.path().join("missing")), ("asn-cli", new_cli)];
    assert_eq!(swap(d.path(), &files, "1.0.0", "2.0.0").unwrap_err().say, SWAP_FAILED);
    assert_eq!((read(d.path(), "asn-bridge"), read(d.path(), "asn-cli")), ("old bridge".into(), "old cli".into()));
    assert!(!d.path().join(PENDING).exists());
}

#[cfg(unix)]
#[test]
fn 沒有新版_檔還沒發_版本不比現在新_簽章版本對不上_都不動現有檔() {
    let d = installed();
    let good = [("asn-bridge", BRIDGE), ("asn-cli", CLI)];
    assert!(matches!(plan_with(&site("9.9.9", &good), "9.9.9", d.path()), Ok(Plan::Latest)));
    assert!(matches!(plan_with(&site("9.9.9", &good), "10.0.0", d.path()), Ok(Plan::Latest)));
    // 電腦版先發、無畫面版的檔還沒附上去；只附了橋、指令列還沒有
    assert_eq!(plan_with(&site("9.9.9", &[]), "0.3.12", d.path()).unwrap_err(), NOT_READY);
    assert_eq!(plan_with(&site("9.9.9", &good[..1]), "0.3.12", d.path()).unwrap_err(), NOT_READY);
    // 官網說 9.9.9，放的卻是真的簽過的舊版：只信簽章裡的版本
    let old = [("asn-bridge", "asn-bridge_0.0.1_linux_x86_64"), ("asn-cli", CLI)];
    assert_eq!(plan_with(&site("9.9.9", &old), "0.3.12", d.path()).unwrap_err(), NOT_NEWER);
    assert_eq!(plan_with(&site("9.9.8", &good), "0.3.12", d.path()).unwrap_err(), BAD_SIGNATURE);
    assert_eq!((read(d.path(), "asn-bridge"), read(d.path(), "asn-cli")), ("old bridge".into(), "old cli".into()));
}

#[cfg(unix)]
#[test]
fn 官網版號較新但那一版沒有_linux_的檔_不提示也不下載() {
    let d = installed();
    let good = [("asn-bridge", BRIDGE), ("asn-cli", CLI)];
    let windows_only = r#"{"version":"9.9.9","platforms":{"windows-x86_64":{"signature":"s","url":"u"}}}"#;
    let files = site_with("9.9.9", &good, windows_only);
    assert!(matches!(plan_with(&files, "0.3.12", d.path()), Ok(Plan::Latest)));
    assert!(!d.path().join(DOWNLOAD_DIR).exists(), "沒有下載任何檔");
    let source = source();
    let env = Env { source: &source, latest: &files, assets: &files, exec: &vi::RealExec, current: "0.3.12", arch: "aarch64" };
    assert!(matches!(prepare(&env, d.path()), Ok(Plan::Latest)), "aarch64 也看同一個 Linux 項");
    for latest in [r#"{"version":"9.9.9"}"#, r#"{"version":"9.9.9","platforms":{"linux-x86_64":null}}"#] {
        assert!(matches!(plan_with(&site_with("9.9.9", &good, latest), "0.3.12", d.path()), Ok(Plan::Latest)), "{latest}");
    }
    assert!(matches!(plan_with(&site("9.9.9", &good), "0.3.12", d.path()), Ok(Plan::Ready { .. })), "有 Linux 項就照常更新");
}

#[cfg(unix)]
pub(super) struct Trial(pub(super) &'static str, pub(super) i32);
#[cfg(unix)]
impl Exec for Trial {
    fn run_installer(&self, _: &Path, args: &[&str], _: &Path, _: Duration) -> Result<i32, String> {
        assert_eq!(args, ["selfcheck"]);
        Ok(self.1)
    }
    fn version_output(&self, _: &Path, _: Duration) -> Result<String, String> {
        Ok(self.0.into())
    }
}

#[cfg(unix)]
#[test]
fn 試跑沒過就不換() {
    let d = installed();
    let files = site("9.9.9", &[("asn-bridge", BRIDGE), ("asn-cli", CLI)]);
    let source = source();
    for exec in [Trial("asn-bridge 9.9.8", 0), Trial("", 0), Trial("asn-bridge 9.9.9", 2)] {
        let env = Env { source: &source, latest: &files, assets: &files, exec: &exec, current: "0.3.12", arch: "x86_64" };
        assert_eq!(prepare(&env, d.path()).unwrap_err().say, TRIAL_FAILED);
    }
}

#[test]
fn 同一時間只准一個更新() {
    let d = tempfile::tempdir().unwrap();
    let held = lock(d.path()).unwrap();
    assert_eq!(lock(d.path()).unwrap_err().say, ALREADY_RUNNING);
    drop(held);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        match lock(d.path()) {
            Ok(_) => break,
            Err(e) if e.say == ALREADY_RUNNING && std::time::Instant::now() < deadline => std::thread::sleep(std::time::Duration::from_millis(10)),
            Err(e) => panic!("放開鎖後 2 秒內應能再拿到：{}", e.say),
        }
    }
}

#[test]
fn 只認系統層服務() {
    assert_eq!(unit_of("0::/system.slice/asn-bridge.service\n", false).as_deref(), Some("asn-bridge.service"));
    let user = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/x.service\n";
    assert_eq!(unit_of(user, false), None);
    assert_eq!(unit_of(user, true).as_deref(), Some("x.service"));
    assert_eq!(unit_of("0::/user.slice/user-1000.slice/session-3.scope\n", true), None);
    assert_eq!(unit_of("0::/system.slice/docker-abc.scope\n", false), None);
}

fn show(kill: &str, restart: &str, prevent: &str) -> String {
    // 照 `systemctl show` 實際的輸出格式
    let step = |key: &str, argv: &str| format!("{key}={{ path={} ; argv[]={argv} ; ignore_errors=yes ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }}\n", argv.split(' ').next().unwrap());
    format!("MainPID=42\nKillMode={kill}\nRestart={restart}\nRestartPreventExitStatus={prevent}\n")
        + &step("ExecStart", "/h/lib/asn-bridge run")
        + &step("ExecStartPre", "/usr/local/lib/asn-bridge/guard.sh prestart /h/lib")
        + &step("ExecStopPost", "/usr/local/lib/asn-bridge/guard.sh stopped /h/lib")
        + &step("ExecStopPost", "/usr/local/lib/asn-bridge/guard.sh restart /h/lib asn-bridge.service")
}

#[test]
fn 服務設定不符就拒絕() {
    let exe = Path::new("/h/lib/asn-bridge");
    let good = show("process", "on-failure", "3 2");
    assert_eq!(check_unit(&good, 42, exe), Ok(()));
    assert_eq!(check_unit(&good, 43, exe), Err(NOT_SERVICE), "不是主程序");
    assert_eq!(check_unit(&good, 42, Path::new("/usr/local/bin/asn-bridge")), Err(NOT_MOVED));
    assert_eq!(check_unit(&good.replace("guard.sh prestart", "other.sh prestart"), 42, exe), Err(NOT_MOVED));
    assert_eq!(check_unit(&good.replace("guard.sh stopped", "other.sh stopped"), 42, exe), Err(NOT_MOVED));
    assert_eq!(check_unit(&show("control-group", "on-failure", "3 2"), 42, exe), Err(KILLS_PARTNERS));
    assert_eq!(check_unit(&show("process", "no", "3 2"), 42, exe), Err(NO_RESTART));
    assert_eq!(check_unit(&show("process", "on-failure", "75 2"), 42, exe), Err(NO_RESTART));
}

#[test]
fn _5087_沒開記憶體用完只停那個程序_更新結果多帶一句白話_不擋更新() {
    let exe = Path::new("/h/lib/asn-bridge");
    let on = |v: &str| format!("{}OOMPolicy={v}\n", show("process", "on-failure", "3 2"));
    for v in ["stop", "kill"] {
        assert_eq!(check_unit(&on(v), 42, exe), Ok(()), "只提示、不擋更新");
        let said = oom_hint(&on(v), "asn-inbox.service").unwrap();
        assert!(said.contains("--unit asn-inbox.service"), "{v}");
    }
    assert_eq!(oom_hint(&on("continue"), "a.service"), None);
    assert_eq!(oom_hint(&on(""), "a.service"), None, "空值是 systemd 太舊不認得，沒有東西可補");
    assert_eq!(oom_hint(&show("process", "on-failure", "3 2"), "a.service"), None);
    assert_eq!(latest_text(None), ALREADY_LATEST);
    assert_eq!(latest_text(Some("提示")), format!("{ALREADY_LATEST}。提示"));
}

#[cfg(unix)]
#[test]
fn 啟動時看記號_新版等確認_換到一半就換回去() {
    let d = installed();
    std::fs::write(d.path().join("asn-bridge.prev"), "old bridge").unwrap();
    std::fs::write(d.path().join("asn-cli.prev"), "old cli").unwrap();
    std::fs::write(d.path().join("asn-cli"), "new cli").unwrap();
    std::fs::write(d.path().join(PENDING), mark("1.0.0", "2.0.0")).unwrap();
    assert!(Install::at(d.path().join("asn-bridge"), "2.0.0").check_pending());
    assert_eq!(read(d.path(), "asn-cli"), "new cli");
    assert!(!Install::at(d.path().join("asn-bridge"), "1.0.0").check_pending());
    assert_eq!(read(d.path(), "asn-cli"), "old cli");
    assert!(!d.path().join(PENDING).exists() && d.path().join(ROLLED_BACK).exists());
}

pub(super) fn relay(url: String) -> Arc<Relay> {
    Arc::new(Relay::new(url, "k".into(), "H".into(), "H-ASN".into()))
}

#[tokio::test]
async fn 回報成功後_新版清記號_換回的舊版回報失敗且送到才清() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join(PENDING), mark("1.0.0", "2.0.0")).unwrap();
    std::fs::write(d.path().join(ROLLED_BACK), mark("0.9.0", "1.0.0")).unwrap();
    let install = Install::at(d.path().join("asn-bridge"), "2.0.0");
    let (down, _) = fake_server(500);
    install.after_report(&relay(down)).await;
    assert!(!d.path().join(PENDING).exists(), "新版確認起得來");
    assert!(d.path().join(ROLLED_BACK).exists(), "沒送到就留著下次再報");
    let (url, seen) = fake_server(200);
    install.after_report(&relay(url)).await;
    assert!(!d.path().join(ROLLED_BACK).exists());
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 1);
    assert!(s[0].starts_with("POST /relay?action=asn_update_result") && s[0].contains(r#""ok":false"#) && s[0].contains(ROLLED_BACK_TEXT), "{}", s[0]);
}

#[tokio::test]
async fn 在線回報成功才接更新_遠端管理沒開就回原因() {
    let d = tempfile::tempdir().unwrap();
    crate::settings::account_security::put(d.path(), "remote_launch", false).unwrap();
    let (url, seen) = fake_server(200);
    let r = relay(url);
    let agent = Agent::new(r.clone(), Install::at(d.path().join("asn-bridge"), "1.0.0"), d.path().to_path_buf(), Arc::new(|| false));
    agent.update(Duration::ZERO, Duration::from_millis(1)).await;
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 1);
    assert!(s[0].contains(r#""ok":false"#) && s[0].contains(NOT_MANAGED), "{}", s[0]);
    assert!(read_log(d.path()).contains("remote management is off"), "原文寫進 log");
}

pub(super) fn read_log(d: &Path) -> String {
    std::fs::read_to_string(d.join("bridge.log")).unwrap_or_default()
}

#[tokio::test]
async fn 遠端管理開著但不是系統服務_回原因() {
    let d = tempfile::tempdir().unwrap();
    crate::settings::account_security::put(d.path(), "remote_launch", true).unwrap();
    let (url, seen) = fake_server(200);
    let agent = Agent::new(relay(url), Install::at(d.path().join("asn-bridge"), "1.0.0"), d.path().to_path_buf(), Arc::new(|| false));
    agent.update(Duration::ZERO, Duration::from_millis(1)).await;
    let s = seen.lock().unwrap();
    assert!(s.len() == 1 && s[0].contains(NOT_SERVICE), "{s:?}");
}

#[cfg(unix)]
#[tokio::test]
async fn 開窗或換班做到一半先等_做完才換檔並要求重啟() {
    let d = installed();
    let new = d.path().join("new");
    std::fs::write(&new, "new bridge").unwrap();
    let files = [("asn-bridge", new)];
    let busy = Arc::new(AtomicBool::new(true));
    let b = busy.clone();
    let agent = Agent::new(relay("http://127.0.0.1:1/relay".into()), Install::at(d.path().join("asn-bridge"), "1.0.0"), d.path().to_path_buf(), Arc::new(move || b.load(Ordering::SeqCst)));
    let stuck = agent.apply("2.0.0", &files, Duration::from_millis(30), Duration::from_millis(5)).await;
    assert_eq!(stuck.unwrap_err().say, STAYED_BUSY);
    assert_eq!(read(d.path(), "asn-bridge"), "old bridge");
    let (a, f) = (agent.clone(), files.clone());
    let job = tokio::spawn(async move { a.apply("2.0.0", &f, Duration::from_secs(10), Duration::from_millis(5)).await });
    tokio::time::sleep(Duration::from_millis(60)).await;
    assert_eq!(read(d.path(), "asn-bridge"), "old bridge", "忙的時候不換");
    busy.store(false, Ordering::SeqCst);
    job.await.unwrap().unwrap();
    assert_eq!(read(d.path(), "asn-bridge"), "new bridge");
    assert!(tokio::time::timeout(Duration::from_secs(1), agent.restart.notified()).await.is_ok());
}

#[tokio::test]
async fn 剛換上的新版沒在時限內回報就到點處理_回報過就不處理() {
    let d = tempfile::tempdir().unwrap();
    let waiting = || std::fs::write(d.path().join(PENDING), mark("1.0.0", "2.0.0")).unwrap();
    let run = |confirm: bool| {
        waiting();
        let install = Install::at(d.path().join("asn-bridge"), "2.0.0");
        let (tx, rx) = std::sync::mpsc::channel();
        install.watch(Duration::from_millis(150), move || tx.send(()).unwrap());
        (install, confirm, rx)
    };
    let (_i, _, rx) = run(false);
    assert!(rx.recv_timeout(Duration::from_secs(5)).is_ok(), "沒回報就到點");
    let (install, _, rx) = run(true);
    install.after_report(&relay("http://127.0.0.1:1/relay".into())).await;
    assert!(rx.recv_timeout(Duration::from_millis(600)).is_err(), "回報過就不處理");
    // 沒有記號（平常的啟動）：不限時
    let install = Install::at(d.path().join("asn-bridge"), "2.0.0");
    let (tx, rx) = std::sync::mpsc::channel();
    install.watch(Duration::ZERO, move || tx.send(()).unwrap());
    assert!(rx.recv_timeout(Duration::from_millis(300)).is_err());
}

#[tokio::test]
async fn 手機按了更新_回報迴圈收到後接手_只接一次() {
    let d = tempfile::tempdir().unwrap();
    crate::settings::account_security::put(d.path(), "remote_launch", false).unwrap();
    let (url, seen) = crate::relay::tests::fake_server_with(200, r#"{"ok":true,"update_requested":true}"#);
    let r = relay(url);
    let agent = Agent::new(r.clone(), Install::at(d.path().join("asn-bridge"), "1.0.0"), d.path().to_path_buf(), Arc::new(|| false));
    agent.clone().on_report().await;
    assert!(seen.lock().unwrap().is_empty(), "還沒回報成功什麼都不做");
    r.report_presence("1.0.0", Duration::from_secs(5)).await;
    agent.clone().on_report().await;
    agent.clone().on_report().await;
    for _ in 0..500 {
        if seen.lock().unwrap().len() >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    let s = seen.lock().unwrap();
    assert_eq!(s.len(), 2, "{s:?}");
    assert!(s[1].contains("asn_update_result") && s[1].contains(NOT_MANAGED), "{}", s[1]);
}

#[test]
fn 檔還沒發_認得真的下載器回的_404() {
    let (url, _) = fake_server(404);
    let mut out = vec![];
    let e = net::RedirectFetch(REDIRECT_HOSTS).download(&url, &mut out, 10).unwrap_err();
    assert!(net::is_missing(&e), "{e}");
}

/// 演練用的本機來源與「使用者層服務也收」只能編進除錯與 test-hooks 建置；發版建置（兩者都沒有）拿到的是固定回「沒有」的那一版
#[test]
fn 演練開關不編進發版建置() {
    let src = include_str!("self_update.rs");
    const ON: &str = "#[cfg(any(test, debug_assertions, feature = \"test-hooks\"))]";
    const OFF: &str = "#[cfg(not(any(test, debug_assertions, feature = \"test-hooks\")))]";
    for f in ["fn rehearsal() -> Option<Source>", "fn rehearsal_user_unit() -> bool"] {
        let at: Vec<_> = src.match_indices(f).map(|(i, _)| src[..i].trim_end().lines().last().unwrap().trim()).collect();
        assert_eq!(at, [ON, OFF], "{f}");
    }
    // 每一個測試變數的讀取都在開著的那兩段裡
    let reads = src.matches("test_var(").count();
    let gated: usize = src.split(ON).skip(1).map(|s| s.split(OFF).next().unwrap().matches("test_var(").count()).sum();
    assert_eq!((reads, gated), (3, 3));
}
