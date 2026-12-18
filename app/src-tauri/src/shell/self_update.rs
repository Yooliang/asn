use crate::agent_setup::net::{self, Fetch};
use crate::agent_setup::verified_install::{self as vi, Exec};
use crate::bridge::core::BridgeLog;
use crate::relay::Relay;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// 換好檔之後離開用的結束碼：服務設定是失敗就重啟，2、3 是不重啟的那兩個，所以另挑一個
pub const RESTART_CODE: i32 = 75;

/// 一起換的兩個執行檔。換上的順序是反過來的（橋最後換）：中途被打斷時，起來的還是舊版橋，它會把另一個也換回去
const BINS: [&str; 2] = ["asn-bridge", "asn-cli"];
const PENDING: &str = "update-pending";
const ROLLED_BACK: &str = "update-rolled-back";
/// 換回上一版時寫不進檔案：記號留著、這個檔記原文，等回報給手機
const ROLLBACK_FAILED: &str = "update-rollback-failed";
const LOCK: &str = "update.lock";
const DOWNLOAD_DIR: &str = ".update-download";
const REPO_PATH: &str = "/Yooliang/asn/releases/download/";
const LINUX_SITE_KEY: &str = "linux-x86_64";
const GITHUB: &str = "github.com";
/// GitHub 的下載會轉到這些主機
const REDIRECT_HOSTS: &[&str] = &["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"];
const MAX_BIN: u64 = 100 * 1024 * 1024;
/// 新版多久沒成功回報在線就當作起不來
const CONFIRM_WITHIN: Duration = Duration::from_secs(180);
const IDLE_WAIT: Duration = Duration::from_secs(600);
const TRIAL_TIMEOUT: Duration = Duration::from_secs(30);

// ---- 給手機看的原因（後台只轉這一句）------------------------------------------------------------
pub const NOT_MANAGED: &str = "這台的遠端管理沒開，請到那台執行 asn-bridge remote on 後再試";
pub const NOT_SERVICE: &str = "這台的無畫面版不是由系統服務啟動，不能從遠端更新";
pub const NOT_MOVED: &str = "這台的安裝位置不能自己更新，請照說明在那台執行一次搬安裝位置的腳本";
pub const KILLS_PARTNERS: &str = "這台的服務重啟時會一併結束夥伴，沒有更新；請在那台執行一次搬安裝位置的腳本";
pub const NO_RESTART: &str = "這台的服務設定不會在更新後自動重啟，沒有更新；請在那台執行一次搬安裝位置的腳本";
pub const NOT_READY: &str = "這一版給無畫面主機的檔案還沒發出，晚一點再試";
pub const DOWNLOAD_FAILED: &str = "下載沒有成功，沒有更新，請稍後再試";
pub const BAD_SIGNATURE: &str = "下載的檔案驗章沒通過，沒有更新";
pub const NOT_NEWER: &str = "下載的檔案版本不比現在的新，沒有更新";
pub const BAD_ARCH: &str = "這台的處理器沒有提供更新檔";
pub const TRIAL_FAILED: &str = "新版在這台試跑沒通過，沒有更新";
pub const ALREADY_RUNNING: &str = "這台已經有一個更新在進行";
pub const STAYED_BUSY: &str = "這台有夥伴正在開窗或換班，等太久了，這次沒有更新";
pub const SWAP_FAILED: &str = "換上新版時寫不進檔案，沒有更新";
pub const ROLLED_BACK_TEXT: &str = "新版啟動不了，已換回原來的版本";
pub const ROLLBACK_FAILED_TEXT: &str = "新版啟動不了，換回原來的版本時寫不進檔案，請到那台處理";
pub const ALREADY_LATEST: &str = "已是最新版";
pub const OOM_HINT: &str = "這台的服務還沒開「記憶體用完時只停掉那個程序」，記憶體吃緊時可能整個服務一起停掉；請在那台重跑一次安裝（或執行搬安裝位置的腳本）補上";

/// 失敗：`say` 給手機看的固定句子，`raw` 原文只寫 log
#[derive(Debug)]
pub struct Fail {
    pub say: &'static str,
    pub raw: String,
}

fn fail(say: &'static str, raw: impl Into<String>) -> Fail {
    Fail { say, raw: raw.into() }
}

// ---- 從哪裡下載、用哪把公鑰 ------------------------------------------------------------------------

pub struct Source {
    pub latest_url: String,
    /// 後面接 `v<版本>/<檔名>`
    pub release_base: String,
    /// tauri.conf.json 的寫法：minisign 公鑰文字再包一層 base64
    pub pubkey: String,
}

impl Source {
    /// 公鑰與版號位置直接取自電腦版更新器的設定檔（編譯時嵌入），不另抄
    pub fn official() -> Result<Source, Fail> {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).map_err(|e| fail(BAD_SIGNATURE, format!("tauri.conf.json: {e}")))?;
        let up = &conf["plugins"]["updater"];
        let get = |v: &serde_json::Value| v.as_str().map(str::to_string).ok_or_else(|| fail(BAD_SIGNATURE, "tauri.conf.json 沒有更新器設定"));
        Ok(Source { latest_url: get(&up["endpoints"][0])?, release_base: format!("https://{GITHUB}{REPO_PATH}"), pubkey: get(&up["pubkey"])? })
    }

    /// 實跑演練用的本機來源。整段只編進除錯與 test-hooks 建置；發版建置裡沒有這段程式，帶 test-hooks 的發版建置在編譯期就失敗
    #[cfg(any(test, debug_assertions, feature = "test-hooks"))]
    fn rehearsal() -> Option<Source> {
        let root = crate::flags::test_var("ASN_UPDATE_TEST_ROOT").filter(|r| r.starts_with("http://127.0.0.1:"))?;
        let pubkey = crate::flags::test_var("ASN_UPDATE_TEST_PUBKEY")?;
        Some(Source { latest_url: format!("{root}/latest.json"), release_base: format!("{root}/download/"), pubkey })
    }

    #[cfg(not(any(test, debug_assertions, feature = "test-hooks")))]
    fn rehearsal() -> Option<Source> {
        None
    }
}

#[cfg(any(test, debug_assertions, feature = "test-hooks"))]
fn rehearsal_user_unit() -> bool {
    crate::flags::test_var("ASN_UPDATE_TEST_USER_UNIT").as_deref() == Some("1")
}
#[cfg(not(any(test, debug_assertions, feature = "test-hooks")))]
fn rehearsal_user_unit() -> bool {
    false
}

// ---- 這台能不能更新 -------------------------------------------------------------------------------

/// `/proc/self/cgroup` 裡自己所在的服務名。只收系統層（`/system.slice/` 底下）；`user_ok` 只有演練時開
pub fn unit_of(cgroup: &str, user_ok: bool) -> Option<String> {
    let path = cgroup.lines().find_map(|l| l.strip_prefix("0::").or_else(|| l.split_once(":name=systemd:").map(|x| x.1)))?.trim();
    if !(path.starts_with("/system.slice/") || user_ok) {
        return None;
    }
    path.rsplit('/').next().filter(|n| n.ends_with(".service")).map(str::to_string)
}

/// `systemctl show` 的內容合不合：自己是主程序、重啟不會結束夥伴、換好檔會被拉起、啟動前後有換回上一版的步驟
pub fn check_unit(show: &str, pid: u32, exe: &Path) -> Result<(), &'static str> {
    let all = |key: &str| -> Vec<&str> { show.lines().filter_map(|l| l.strip_prefix(key)?.strip_prefix('=')).collect() };
    let one = |key: &str| all(key).first().copied().unwrap_or("");
    if one("MainPID") != pid.to_string() {
        return Err(NOT_SERVICE);
    }
    let Some(dir) = exe.parent().and_then(Path::to_str) else { return Err(NOT_MOVED) };
    let has = |key: &str, step: &str| all(key).iter().any(|l| l.contains(&format!("guard.sh {step} {dir} ")));
    if !all("ExecStart").iter().any(|l| l.contains(&format!("path={} ;", exe.display()))) || !has("ExecStartPre", "prestart") || !has("ExecStopPost", "stopped") || !has("ExecStopPost", "restart") {
        return Err(NOT_MOVED);
    }
    if one("KillMode") != "process" {
        return Err(KILLS_PARTNERS);
    }
    let code = RESTART_CODE.to_string();
    if !matches!(one("Restart"), "on-failure" | "always") || one("RestartPreventExitStatus").split_whitespace().any(|c| c == code) {
        return Err(NO_RESTART);
    }
    Ok(())
}

pub fn oom_hint(show: &str) -> Option<&'static str> {
    let value = show.lines().find_map(|l| l.strip_prefix("OOMPolicy=")).map(str::trim)?;
    (!value.is_empty() && value != "continue").then_some(OOM_HINT)
}

pub fn latest_text(hint: Option<&str>) -> String {
    hint.map_or_else(|| ALREADY_LATEST.to_string(), |h| format!("{ALREADY_LATEST}。{h}"))
}

fn system_service(exe: &Path) -> Result<Option<&'static str>, Fail> {
    let user = rehearsal_user_unit();
    let cgroup = std::fs::read_to_string("/proc/self/cgroup").map_err(|e| fail(NOT_SERVICE, format!("cgroup: {e}")))?;
    let unit = unit_of(&cgroup, user).ok_or_else(|| fail(NOT_SERVICE, format!("cgroup: {}", cgroup.trim())))?;
    use crate::nowin::NoWindow as _;
    let mut c = std::process::Command::new("systemctl");
    c.no_window();
    if user {
        c.arg("--user");
    }
    c.arg("show").arg(&unit);
    for p in ["MainPID", "KillMode", "OOMPolicy", "Restart", "RestartPreventExitStatus", "ExecStart", "ExecStartPre", "ExecStopPost"] {
        c.arg(format!("--property={p}"));
    }
    let out = c.output().map_err(|e| fail(NOT_SERVICE, format!("systemctl: {e}")))?;
    let show = String::from_utf8_lossy(&out.stdout);
    check_unit(&show, std::process::id(), exe).map_err(|say| fail(say, format!("unit {unit}: {}", show.replace('\n', " | "))))?;
    Ok(oom_hint(&show))
}

// ---- 驗章 -------------------------------------------------------------------------------------

pub fn asset_name(bin: &str, version: &str, arch: &str) -> String {
    format!("{bin}_{version}_linux_{arch}")
}

/// 驗一個檔，回**簽章涵蓋的**版號。`sig` 是 `.sig` 檔原文（minisign 簽章再包一層 base64）。
/// 版本、處理器、是哪一個程式，全部只認簽章裡的檔名註記，不信下載網址
pub fn verify(pubkey: &str, bytes: &[u8], sig: &str, bin: &str, arch: &str) -> Result<String, Fail> {
    use base64::Engine as _;
    let unwrap = |s: &str, what: &str| {
        base64::engine::general_purpose::STANDARD.decode(s.trim()).ok().and_then(|b| String::from_utf8(b).ok()).ok_or_else(|| fail(BAD_SIGNATURE, format!("{what} 不是 base64")))
    };
    let bad = |e: minisign_verify::Error| fail(BAD_SIGNATURE, format!("{bin}: {e}"));
    let key = minisign_verify::PublicKey::decode(&unwrap(pubkey, "公鑰")?).map_err(bad)?;
    let signature = minisign_verify::Signature::decode(&unwrap(sig, "簽章")?).map_err(bad)?;
    key.verify(bytes, &signature, false).map_err(bad)?;
    let comment = signature.trusted_comment();
    let name = comment.split('\t').find_map(|f| f.strip_prefix("file:")).unwrap_or("");
    name.strip_prefix(&format!("{bin}_"))
        .and_then(|n| n.strip_suffix(&format!("_linux_{arch}")))
        .filter(|v| vi::valid_version(v))
        .map(str::to_string)
        .ok_or_else(|| fail(BAD_SIGNATURE, format!("{bin}: 簽章裡的檔名是 {name:?}，不是這台要的")))
}

fn newer(current: &str, found: &str) -> bool {
    crate::agent_tools::compare_versions(current, found) == crate::agent_tools::VersionState::Behind
}

// ---- 下載、驗、試跑 -----------------------------------------------------------------------------

pub struct Env<'a> {
    pub source: &'a Source,
    /// 版號清單（不跟轉址）與發版檔（只跟 GitHub 自己的轉址）
    pub latest: &'a dyn Fetch,
    pub assets: &'a dyn Fetch,
    pub exec: &'a dyn Exec,
    pub current: &'a str,
    pub arch: &'a str,
}

#[derive(Debug)]
pub enum Plan {
    Latest,
    /// 兩個新檔已經放在下載資料夾、驗過也試跑過
    Ready { version: String, files: Vec<(&'static str, PathBuf)> },
}

/// 到換檔之前為止的每一步；任何一步不過，現有的檔完全不動，下載資料夾也當場清掉
pub fn prepare(env: &Env, dir: &Path) -> Result<Plan, Fail> {
    let plan = prepare_in(env, dir);
    if plan.is_err() {
        clean_download(dir);
    }
    plan
}

/// 清下載資料夾。清不掉不擋更新（下次啟動與下次更新還會再清），但原因寫進 log
fn clean_download(dir: &Path) {
    let work = dir.join(DOWNLOAD_DIR);
    if let Err(e) = std::fs::remove_dir_all(&work) {
        if e.kind() != std::io::ErrorKind::NotFound {
            elog!("self-update: cannot remove {}: {e}", work.display());
        }
    }
}

fn prepare_in(env: &Env, dir: &Path) -> Result<Plan, Fail> {
    if !matches!(env.arch, "x86_64" | "aarch64") {
        return Err(fail(BAD_ARCH, env.arch));
    }
    let text = env.latest.get_text(&env.source.latest_url, 64 * 1024).map_err(|e| fail(DOWNLOAD_FAILED, e))?;
    let latest = serde_json::from_str::<serde_json::Value>(&text).ok();
    let version = latest
        .as_ref()
        .and_then(|v| v["version"].as_str().map(str::to_string))
        .filter(|v| vi::valid_version(v))
        .ok_or_else(|| fail(DOWNLOAD_FAILED, "latest.json 讀不出版號"))?;
    if !newer(env.current, &version) {
        return Ok(Plan::Latest);
    }
    if !linux_released(latest.as_ref()) {
        elog!("self-update: latest.json {version} has no {LINUX_SITE_KEY} entry, treating as latest");
        return Ok(Plan::Latest);
    }
    let work = dir.join(DOWNLOAD_DIR);
    clean_download(dir);
    std::fs::create_dir_all(&work).map_err(|e| fail(NOT_MOVED, format!("{}: {e}", work.display())))?;
    let mut files = vec![];
    for bin in BINS {
        let name = asset_name(bin, &version, env.arch);
        let url = format!("{}v{version}/{name}", env.source.release_base);
        let official = env.source.release_base.starts_with("https://");
        if official && !vi::url_allowed(&url, GITHUB, REPO_PATH) {
            return Err(fail(DOWNLOAD_FAILED, format!("網址不在名單：{url}")));
        }
        let get = |u: &str, max: u64| {
            let mut buf = vec![];
            env.assets.download(u, &mut buf, max).map(|_| buf).map_err(|e| fail(if net::is_missing(&e) { NOT_READY } else { DOWNLOAD_FAILED }, format!("{u}: {e}")))
        };
        let sig = String::from_utf8(get(&format!("{url}.sig"), 4096)?).map_err(|_| fail(BAD_SIGNATURE, "簽章不是文字"))?;
        let bytes = get(&url, MAX_BIN)?;
        let signed = verify(&env.source.pubkey, &bytes, &sig, bin, env.arch)?;
        if !newer(env.current, &signed) {
            return Err(fail(NOT_NEWER, format!("{bin}: 簽章版本 {signed}，目前 {}", env.current)));
        }
        if signed != version {
            return Err(fail(BAD_SIGNATURE, format!("{bin}: 要的是 {version}，簽章寫 {signed}")));
        }
        let path = work.join(name);
        write_executable(&path, &bytes).map_err(|e| fail(SWAP_FAILED, format!("{}: {e}", path.display())))?;
        trial(env.exec, &path, bin, &version, &work)?;
        files.push((bin, path));
    }
    Ok(Plan::Ready { version, files })
}

fn linux_released(latest: Option<&serde_json::Value>) -> bool {
    latest.is_some_and(|v| v["platforms"][LINUX_SITE_KEY].is_object())
}

fn write_executable(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut f = std::fs::File::create(path)?;
    f.write_all(bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        f.set_permissions(std::fs::Permissions::from_mode(0o755))?;
    }
    f.sync_all()
}

/// 試跑：版本印得出而且相符；橋另外做自我檢查（在這台讀得到節點設定）
fn trial(exec: &dyn Exec, path: &Path, bin: &str, version: &str, work: &Path) -> Result<(), Fail> {
    let out = exec.version_output(path, TRIAL_TIMEOUT).map_err(|e| fail(TRIAL_FAILED, format!("{bin} --version: {e}")))?;
    if out.trim() != format!("{bin} {version}") {
        return Err(fail(TRIAL_FAILED, format!("{bin} --version 印出 {:?}", out.trim())));
    }
    if bin == "asn-bridge" {
        let code = exec.run_installer(path, &["selfcheck"], work, TRIAL_TIMEOUT).map_err(|e| fail(TRIAL_FAILED, format!("selfcheck: {e}")))?;
        if code != 0 {
            return Err(fail(TRIAL_FAILED, format!("selfcheck 結束碼 {code}")));
        }
    }
    Ok(())
}

// ---- 換檔與記號 ---------------------------------------------------------------------------------

fn mark(from: &str, to: &str) -> String {
    format!("from={from}\nto={to}\ntries=0\n")
}

fn field(text: &str, key: &str) -> Option<String> {
    text.lines().find_map(|l| l.strip_prefix(key)?.strip_prefix('=')).map(str::to_string)
}

/// 留上一版 → 寫「等確認」記號 → 改名換上。每一步都是改名，任何時候被打斷都有完整可跑的檔
pub fn swap(dir: &Path, files: &[(&'static str, PathBuf)], from: &str, to: &str) -> Result<(), Fail> {
    let io = |what: &str, e: std::io::Error| fail(SWAP_FAILED, format!("{what}: {e}"));
    for bin in BINS {
        let (cur, prev) = (dir.join(bin), dir.join(format!("{bin}.prev")));
        if cur.exists() {
            copy_over(&cur, &prev).map_err(|e| io("留上一版", e))?;
        } else {
            let _ = std::fs::remove_file(&prev);
        }
    }
    crate::settings::atomic::write(&dir.join(PENDING), mark(from, to).as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| io("寫記號", e))?;
    for (bin, new) in files.iter().rev() {
        if let Err(e) = std::fs::rename(new, dir.join(bin)) {
            // 換回去也失敗時記號留著，由啟動時或啟動前步驟再換一次
            return Err(match rollback(dir) {
                Ok(()) => {
                    let _ = std::fs::remove_file(dir.join(PENDING));
                    io("換上", e)
                }
                Err(back) => fail(SWAP_FAILED, format!("換上: {e}；換回: {back}")),
            });
        }
    }
    Ok(())
}

/// 複製成暫存檔再改名蓋過去：保留可執行權限，正在跑的舊檔也蓋得過
fn copy_over(from: &Path, to: &Path) -> std::io::Result<()> {
    let tmp = to.with_extension("tmp");
    std::fs::copy(from, &tmp)?;
    std::fs::rename(&tmp, to)
}

/// 兩個檔換回上一版（沒有上一版的不動）。先把兩個都複製成暫存檔，全部成功才改名蓋過去；
/// 複製失敗（例如磁碟滿了）就一個都不動，不會留下新的指令列配舊的橋
fn restore(dir: &Path) -> std::io::Result<()> {
    let mut staged = vec![];
    for bin in BINS {
        let prev = dir.join(format!("{bin}.prev"));
        if prev.exists() {
            let tmp = dir.join(format!("{bin}.back.tmp"));
            if let Err(e) = std::fs::copy(&prev, &tmp) {
                for (t, _) in &staged {
                    let _ = std::fs::remove_file(t);
                }
                let _ = std::fs::remove_file(&tmp);
                return Err(e);
            }
            staged.push((tmp, dir.join(bin)));
        }
    }
    // 改名蓋過去之前，現在的檔先留一個硬連結（.undo）：後面的改名失敗時，已經換過的用它換回原狀，不留半套
    let mut swapped: Vec<(PathBuf, Option<PathBuf>)> = vec![];
    let mut failed = None;
    for (tmp, to) in &staged {
        let undo = PathBuf::from(format!("{}.undo", to.display()));
        let _ = std::fs::remove_file(&undo); // 上次留下的殘檔；清不掉（例如被資料夾佔住）時下一行的連結會失敗而中止
        let had = to.exists(); // 現在的檔不見了也要能換回
        let step = (if had { std::fs::hard_link(to, &undo) } else { Ok(()) }).and_then(|_| {
            std::fs::rename(tmp, to).inspect_err(|_| {
                let _ = std::fs::remove_file(&undo);
            })
        });
        match step {
            Ok(()) => swapped.push((to.clone(), had.then_some(undo))),
            Err(e) => {
                failed = Some(e);
                break;
            }
        }
    }
    if let Some(e) = failed {
        for (to, undo) in swapped.iter().rev() {
            let back = match undo {
                Some(undo) => std::fs::rename(undo, to),
                None => std::fs::remove_file(to),
            };
            if let Err(back) = back {
                elog!("self-update: cannot undo {}: {back}", to.display());
            }
        }
        for (tmp, _) in &staged {
            let _ = std::fs::remove_file(tmp);
        }
        return Err(e);
    }
    for undo in swapped.into_iter().filter_map(|(_, u)| u) {
        let _ = std::fs::remove_file(undo);
    }
    Ok(())
}

/// 換回上一版；失敗時把原文記進「換回失敗」記號檔（等回報給手機），並回原文。呼叫端失敗時不准清「等確認」記號
fn rollback(dir: &Path) -> Result<(), String> {
    let Err(e) = restore(dir) else {
        // 換回成功：先前換回失敗留下的記號作廢，不然之後會向手機回報「寫不進檔案」，跟「已換回」互相矛盾
        let _ = std::fs::remove_file(dir.join(ROLLBACK_FAILED));
        return Ok(());
    };
    let raw = e.to_string();
    elog!("self-update: rollback failed: {raw}");
    // 記號寫不進去（磁碟滿了）也只能留 log：「等確認」記號還在，下次啟動會再換一次
    let _ = crate::settings::atomic::write(&dir.join(ROLLBACK_FAILED), format!("error={raw}\n").as_bytes(), crate::settings::atomic::SETTINGS);
    Err(raw)
}

/// 跨程序鎖：拿得到回握著的檔（放掉＝解鎖，程序結束也會放）
pub fn lock(dir: &Path) -> Result<std::fs::File, Fail> {
    let f = std::fs::OpenOptions::new().create(true).write(true).truncate(false).open(dir.join(LOCK)).map_err(|e| fail(NOT_MOVED, format!("{}: {e}", dir.display())))?;
    f.try_lock().map_err(|e| fail(ALREADY_RUNNING, format!("{e}")))?;
    Ok(f)
}

// ---- 這個執行檔裝在哪裡、啟動時看記號 --------------------------------------------------------------

#[derive(Clone)]
pub struct Install {
    pub exe: PathBuf,
    pub version: &'static str,
    confirmed: Arc<AtomicBool>,
}

impl Install {
    pub fn here() -> Install {
        Install::at(std::env::current_exe().unwrap_or_default(), env!("CARGO_PKG_VERSION"))
    }

    pub fn at(exe: PathBuf, version: &'static str) -> Install {
        Install { exe, version, confirmed: Arc::new(AtomicBool::new(false)) }
    }

    pub fn dir(&self) -> PathBuf {
        self.exe.parent().map(Path::to_path_buf).unwrap_or_default()
    }

    /// 啟動時看「等確認」記號。回 true＝自己是剛換上的新版，要限時確認。
    /// 記號寫的不是自己的版本（換到一半被打斷）：把兩個檔換回上一版，交給之後的回報
    pub fn check_pending(&self) -> bool {
        let dir = self.dir();
        let Ok(text) = std::fs::read_to_string(dir.join(PENDING)) else { return false };
        if field(&text, "to").as_deref() == Some(self.version) {
            return true;
        }
        if rollback(&dir).is_ok() {
            let _ = crate::settings::atomic::write(&dir.join(ROLLED_BACK), text.as_bytes(), crate::settings::atomic::SETTINGS);
            let _ = std::fs::remove_file(dir.join(PENDING));
        }
        false
    }

    /// `run` 一開始呼叫：剛換上的新版在時限內沒回報成功，就自己離開讓服務重新拉起（次數到了由啟動前步驟換回上一版）
    pub fn on_start(&self) {
        // 同一個資料夾可能還有別的橋（asn-bridge 與 asn-inbox）正在下載或等開窗：拿不到鎖就不清
        match lock(&self.dir()) {
            Ok(_held) => clean_download(&self.dir()),
            Err(e) => elog!("self-update: skip cleaning the download folder: {} ({})", e.say, e.raw),
        }
        self.watch(CONFIRM_WITHIN, || {
            elog!("self-update: the new version did not report presence in time, exiting");
            std::process::exit(RESTART_CODE);
        });
    }

    /// [`Install::on_start`] 的本體，時限與逾時要做的事由呼叫端給。用獨立執行緒：非同步工作整個卡住時也照樣到點
    fn watch(&self, within: Duration, expired: impl FnOnce() + Send + 'static) {
        if !self.check_pending() {
            return;
        }
        let confirmed = self.confirmed.clone();
        std::thread::spawn(move || {
            std::thread::sleep(within);
            if !confirmed.load(Ordering::SeqCst) {
                expired();
            }
        });
    }

    /// 在線回報成功之後：新版確認自己起得來（清記號）；換回舊版的向手機回報失敗（送到了才清記號）
    pub async fn after_report(&self, r: &Relay) {
        let dir = self.dir();
        self.confirmed.store(true, Ordering::SeqCst);
        let confirmed_new = std::fs::read_to_string(dir.join(PENDING)).is_ok_and(|t| field(&t, "to").as_deref() == Some(self.version));
        if confirmed_new {
            let _ = std::fs::remove_file(dir.join(PENDING));
        }
        if let Ok(raw) = std::fs::read_to_string(dir.join(ROLLBACK_FAILED)) {
            if confirmed_new {
                // 新版自己起得來了，換回失敗已經不重要，只留 log
                elog!("self-update: stale rollback failure ignored ({})", raw.trim());
                let _ = std::fs::remove_file(dir.join(ROLLBACK_FAILED));
            } else if r.try_report_update_result(false, ROLLBACK_FAILED_TEXT).await {
                elog!("self-update: reported rollback failure ({})", raw.trim());
                let _ = std::fs::remove_file(dir.join(ROLLBACK_FAILED));
            }
        }
        if dir.join(ROLLED_BACK).exists() && r.try_report_update_result(false, ROLLED_BACK_TEXT).await {
            let _ = std::fs::remove_file(dir.join(ROLLED_BACK));
        }
    }
}

// ---- 接手機的更新請求 ----------------------------------------------------------------------------

pub struct Agent {
    relay: Arc<Relay>,
    install: Install,
    work_dir: PathBuf,
    window_busy: Arc<dyn Fn() -> bool + Send + Sync>,
    running: AtomicBool,
    /// 換好檔了，請主程序收尾後以 [`RESTART_CODE`] 離開
    pub restart: Arc<tokio::sync::Notify>,
}

impl Agent {
    pub fn new(relay: Arc<Relay>, install: Install, work_dir: PathBuf, window_busy: Arc<dyn Fn() -> bool + Send + Sync>) -> Arc<Agent> {
        Arc::new(Agent { relay, install, work_dir, window_busy, running: AtomicBool::new(false), restart: Default::default() })
    }

    fn log(&self, line: &str) {
        BridgeLog::new(Some(self.work_dir.join("bridge.log"))).line(&format!("self-update: {line}"));
    }

    /// 每次在線回報之後。更新另開一個工作，不擋回報（下載要一陣子，停著手機會以為這台離線）
    pub async fn on_report(self: Arc<Self>) {
        if !self.relay.presence_reported() {
            return;
        }
        self.install.after_report(&self.relay).await;
        if !self.relay.take_update_request() {
            return;
        }
        if self.running.swap(true, Ordering::SeqCst) {
            // 手機按了第二次：正在更新的那一個照常做，這一次回一句話，不要讓手機等不到回音
            self.log("requested again while an update is running");
            return self.relay.report_update_result(false, ALREADY_RUNNING).await;
        }
        let me = self.clone();
        crate::rt::spawn(async move {
            me.update(IDLE_WAIT, Duration::from_secs(5)).await;
            me.running.store(false, Ordering::SeqCst);
        });
    }

    /// 能不能更新（遠端管理、服務設定），能就下載到換檔之前。回握著的鎖與計畫
    fn plan(&self) -> Result<(std::fs::File, Plan, Option<&'static str>), Fail> {
        if !crate::bridge::remote_management_on(&self.work_dir) {
            return Err(fail(NOT_MANAGED, "remote management is off"));
        }
        let hint = system_service(&self.install.exe)?;
        let dir = self.install.dir();
        let held = lock(&dir)?;
        let official = Source::official()?;
        let rehearsal = Source::rehearsal();
        let (assets, source): (Box<dyn Fetch>, Source) = match rehearsal {
            Some(s) => (Box::new(net::RealFetch), s),
            None => (Box::new(net::RedirectFetch(REDIRECT_HOSTS)), official),
        };
        let env = Env { source: &source, latest: &net::RealFetch, assets: assets.as_ref(), exec: &vi::RealExec, current: self.install.version, arch: std::env::consts::ARCH };
        let plan = prepare(&env, &dir)?;
        Ok((held, plan, hint))
    }

    pub async fn update(self: &Arc<Self>, idle_wait: Duration, step: Duration) {
        self.log(&format!("requested; current {}", self.install.version));
        let me = self.clone();
        let planned = tokio::task::spawn_blocking(move || me.plan()).await.unwrap_or_else(|e| Err(fail(SWAP_FAILED, e.to_string())));
        let done = match planned {
            Ok((_held, Plan::Latest, hint)) => {
                self.log("already latest");
                return self.relay.report_update_result(true, &latest_text(hint)).await;
            }
            Ok((_held, Plan::Ready { version, files }, _)) => self.apply(&version, &files, idle_wait, step).await,
            Err(e) => Err(e),
        };
        if let Err(e) = done {
            self.log(&format!("failed: {} ({})", e.say, e.raw));
            self.relay.report_update_result(false, e.say).await;
        }
    }

    /// 等開窗、換班做完才換檔並要求重啟；沒換成就當場清掉下載資料夾（檔案還握著鎖時清，不會清到別人的下載）
    async fn apply(&self, version: &str, files: &[(&'static str, PathBuf)], idle_wait: Duration, step: Duration) -> Result<(), Fail> {
        let done = self.apply_in(version, files, idle_wait, step).await;
        if done.is_err() {
            clean_download(&self.install.dir());
        }
        done
    }

    async fn apply_in(&self, version: &str, files: &[(&'static str, PathBuf)], idle_wait: Duration, step: Duration) -> Result<(), Fail> {
        let end = tokio::time::Instant::now() + idle_wait;
        if (self.window_busy)() {
            self.log("waiting: a window launch or handover is in progress");
        }
        while (self.window_busy)() {
            if tokio::time::Instant::now() >= end {
                return Err(fail(STAYED_BUSY, "still busy"));
            }
            tokio::time::sleep(step).await;
        }
        swap(&self.install.dir(), files, self.install.version, version)?;
        self.log(&format!("swapped to {version}, restarting"));
        self.restart.notify_one();
        Ok(())
    }
}

#[cfg(test)]
#[path = "self_update_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "self_update_followup_tests.rs"]
mod followup_tests;
