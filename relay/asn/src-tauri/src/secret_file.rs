//! 手機上的節點金鑰（`<節點>.key`）與登入資料（`login.bin`）改用系統金鑰庫加密保存（0.2.17）。
//!
//! - 安卓建置拿到金鑰庫（[`platform_aead`]）；登入資料只在安卓走這裡。
//! - Windows 電腦版（0.2.20 起，desk-node-key-protect）拿到 DPAPI（目前使用者，entropy＝節點金鑰檔的 AAD），只用在節點金鑰：
//!   0.2.20 **只讀得懂已加密的檔，預設不加密**（[`SEAL_NODE_KEY_DEFAULT`]；環境變數 `ASN_SEAL_NODE_KEY=1` 可以先打開來試），
//!   免得裝回 0.2.19 以前的候選包時，舊版把加密檔當金鑰、斷線要重新認領。0.2.21 把預設翻成加密。
//!   其他電腦系統（Linux）拿到 `None`，維持原樣（明文、權限 600）。
//! - 核心邏輯都是「路徑＋`&dyn Aead`」的純函式，測試在任何平台都能用假的金鑰庫跑。
//! - 檔案格式：[`PREFIX`]（`ak1:`，和設備金鑰同一個）＋金鑰庫加密後的位元組；各檔案用自己的 AAD，換成別的檔名或別的節點就解不開。
//! - 讀到沒有加密前綴的檔：照樣讀出，順手改存成加密的（寫成同資料夾的暫存檔、寫完同步、再換名蓋掉原檔，
//!   原檔的內容不會留下）。節點金鑰改存不了：原檔一律不動、下次再試。登入資料加密本身失敗：移除沒有加密前綴的檔、這次只用記憶體裡的；
//!   加密成功但寫檔失敗：原檔保留、下次再試。log 只記失敗的步驟名稱。
//! - 存新內容時加密失敗：回錯誤、不寫任何檔（和電腦版一致）；登入的新憑證由 auth 的 pending 留在記憶體，畫面提示「這次登入沒能保存」。
//! - 節點金鑰解不開（金鑰庫裡的包裝金鑰不見了，例如備份還原到別支手機）：回明確的錯誤，畫面走「重新登入／重新配對」；
//!   **不自動刪檔**，重新配對時才會寫新的金鑰檔。
//! - 登入資料解不開：當作沒登入。包裝金鑰確定不見了（[`KEY_LOST`]）時，把檔案改名成 `login.bin.unreadable` 留著診斷
//!   （重新登入存好新的、或登出時清掉）；其他錯誤可能只是金鑰庫暫時忙，檔案原地不動（下次啟動再試，重新登入時才會被蓋掉）。
//! - 節點金鑰與登入資料的內容、金鑰都不進 log。
#![cfg_attr(not(target_os = "android"), allow(dead_code))]
use crate::android_keywrap::{Aead, KEY_LOST, PREFIX, SEAL_STEPS};
use crate::auth::{decode_login, encode_login, StoredLogin, TokenStore};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

/// 登入資料綁定的用途與檔名
pub const LOGIN_AAD: &[u8] = b"asn-login-v1:login.bin";
/// 登入資料解不開時改名留存的檔名後綴
pub const UNREADABLE_SUFFIX: &str = ".unreadable";
/// 登入資料的檔名（放在資料夾裡）
pub const LOGIN_FILE: &str = "login.bin";
/// 節點金鑰解不開時回給畫面的話（走重新登入／重新配對）
#[cfg(target_os = "android")]
pub const NODE_KEY_UNSEAL_MSG: &str = "這支手機上的節點金鑰解不開（系統金鑰庫裡的金鑰可能已重置），請重新登入並重新配對這支手機";
const NODE_KEY_WHAT: &str = "節點金鑰";
const LOGIN_WHAT: &str = "登入資料";
/// 加密失敗時 log 的結果說明（固定文字）
const OUTCOME_REFUSED: &str = "沒有寫檔";
const OUTCOME_DROPPED: &str = "沒有加密前綴的檔已移除，這次只留在記憶體";
const OUTCOME_KEPT: &str = "原檔保留，下次再試";
/// 寫檔那一步（加密本身成功、寫進資料夾失敗）與認不得的失敗
const STEP_WRITE: &str = "寫檔";
const STEP_OTHER: &str = "其他";
/// 寫檔失敗的錯誤文字開頭（加密本身失敗的錯誤不會以它開頭）
const WRITE_FAIL_PREFIX: &str = "寫不進檔案";

/// 加密失敗的 log 一行：只帶「失敗在哪一步」的固定詞，絕不帶金鑰庫回的任何字串、內容、路徑
pub fn seal_fail_line(what: &str, err: &str, outcome: &str) -> String {
    let step = SEAL_STEPS.iter().find(|s| **s == err).copied().unwrap_or(if is_write_fail(err) { STEP_WRITE } else { STEP_OTHER });
    format!("[ASN] {what}沒辦法用系統金鑰庫加密（失敗步驟：{step}），{outcome}")
}

/// 這個錯誤是「加密成功、寫進資料夾失敗」嗎
fn is_write_fail(err: &str) -> bool {
    err.starts_with(WRITE_FAIL_PREFIX)
}

/// 存不下來時給呼叫端（會顯示在畫面上）的話：白話、固定文字，工程細節只進 log
#[cfg(target_os = "android")]
pub const SEAL_REFUSED_MSG: &str = "這支手機暫時無法安全保存登入資料，請稍後再試";
#[cfg(not(target_os = "android"))]
pub const SEAL_REFUSED_MSG: &str = "這台電腦暫時無法安全保存登入資料，請稍後再試";

/// 解不開時的 log 一行：只帶固定的原因詞，不帶金鑰庫回的任何字串
pub fn unseal_fail_line(what: &str, err: &str) -> String {
    let why = if err == KEY_LOST { "包裝金鑰不見了" } else { "解密失敗" };
    format!("[ASN] {what}解不開（{why}）")
}

/// 節點金鑰檔綁定的用途與檔名（含節點代號）
/// 節點金鑰檔的位置（{node}.key）：檔名只在這層與身分／帳號／授權登入出現，其他模組要路徑從這裡拿
pub fn node_key_path(dir: &Path, node: &str) -> PathBuf {
    dir.join(format!("{node}.key"))
}

pub fn node_key_aad(node: &str) -> Vec<u8> {
    format!("asn-node-key-v1:{node}.key").into_bytes()
}

/// 電腦上節點金鑰解不開時回給畫面的話（DPAPI 只認同一個 Windows 使用者：換了使用者、資料夾搬到別台、密碼被強制重設都會這樣）
#[cfg(not(target_os = "android"))]
pub const NODE_KEY_UNSEAL_MSG: &str = "這台電腦上的節點金鑰解不開（可能換了 Windows 使用者，或密碼被重設過），請在 ASN 重新登入，讓這台電腦重新取得金鑰";

/// Windows 電腦版預設要不要把節點金鑰改存成加密：0.2.20 是 false（只讀得懂），0.2.21 翻成 true
pub const SEAL_NODE_KEY_DEFAULT: bool = false;
/// 先打開來試（或在 0.2.21 之後關掉）：`ASN_SEAL_NODE_KEY=1` 加密、`=0` 不加密；其他值或沒設照預設
pub const SEAL_NODE_KEY_ENV: &str = "ASN_SEAL_NODE_KEY";
pub fn seal_node_key_from(v: Option<&str>) -> bool {
    match v.map(str::trim) {
        Some("1") => true,
        Some("0") => false,
        _ => SEAL_NODE_KEY_DEFAULT,
    }
}

/// Windows 的 DPAPI 用的 entropy：AAD 轉小寫。Windows 的檔名不分大小寫，同一個金鑰檔可能被寫成不同大小寫的節點代號讀到
/// （例如環境變數 ASN_RELAY_ID 打的大小寫和檔名不同），entropy 不能因此對不上。安卓的金鑰庫照舊用原本的 AAD（已加密的檔不受影響）
pub fn dpapi_entropy(aad: &[u8]) -> Vec<u8> {
    aad.to_ascii_lowercase()
}

/// Windows 的 DPAPI（目前使用者）做成 [`Aead`]：entropy＝AAD（綁檔名與節點，不分大小寫）。`sealing`＝要不要加密（解密永遠可以）
#[cfg(windows)]
pub struct DpapiAead {
    pub sealing: bool,
}

#[cfg(windows)]
impl Aead for DpapiAead {
    fn seal(&self, aad: &[u8], plain: &[u8]) -> Result<Vec<u8>, String> {
        crate::auth::dpapi_protect(plain, &dpapi_entropy(aad))
    }
    fn open(&self, aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, String> {
        crate::auth::dpapi_unprotect(sealed, &dpapi_entropy(aad))
    }
    fn sealing(&self) -> bool {
        self.sealing
    }
}

/// 這個系統的靜態加密後端（只用在節點金鑰；手機的登入資料直接用金鑰庫）：
/// 安卓＝金鑰庫那把；Windows＝DPAPI（0.2.20 預設只解不加）；其他系統沒有（維持原樣）
pub fn platform_aead() -> Option<Box<dyn Aead>> {
    #[cfg(target_os = "android")]
    {
        Some(crate::android_keywrap::android_aead())
    }
    #[cfg(all(windows, not(target_os = "android")))]
    {
        Some(Box::new(DpapiAead { sealing: seal_node_key_from(std::env::var(SEAL_NODE_KEY_ENV).ok().as_deref()) }))
    }
    #[cfg(all(not(windows), not(target_os = "android")))]
    {
        None
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum ReadErr {
    /// 沒有這個檔
    Missing,
    /// 其他讀檔錯誤
    Io(String),
    /// 有前綴、但金鑰庫解不開
    Unseal(String),
}

/// 同一個程序每種失敗只記一行（只帶失敗的步驟名稱）
fn log_seal_fail(flag: &AtomicBool, what: &str, err: &str, outcome: &str) {
    if !flag.swap(true, Ordering::SeqCst) {
        elog!("{}", seal_fail_line(what, err, outcome));
    }
}

/// 加密不了、又把沒有加密前綴的檔移除之後，這次程序還要用的內容（只在記憶體，程序結束就沒了）。以檔案路徑為鍵
static HELD: Mutex<Vec<(PathBuf, Vec<u8>)>> = Mutex::new(Vec::new());

pub(crate) fn held_put(path: &Path, bytes: &[u8]) {
    let mut g = HELD.lock().unwrap_or_else(|p| p.into_inner());
    g.retain(|(p, _)| p != path);
    g.push((path.to_path_buf(), bytes.to_vec()));
}

pub(crate) fn held_get(path: &Path) -> Option<Vec<u8>> {
    HELD.lock().unwrap_or_else(|p| p.into_inner()).iter().find(|(p, _)| p == path).map(|(_, b)| b.clone())
}

fn held_drop(path: &Path) {
    HELD.lock().unwrap_or_else(|p| p.into_inner()).retain(|(p, _)| p != path);
}

/// 這個檔的記憶體副本不要了（檔案被換掉或刪掉之後呼叫）
pub fn forget_held(path: &Path) {
    held_drop(path);
}

/// 沒有加密前綴的檔升級不了：刪檔和放進記憶體在同一把鎖裡做完（登出、存新值都要先拿同一把鎖，插不進中間）。
/// 刪之前再讀一次：讀不出來、內容和當初讀到的不同（中途有人寫了新的）、或已經是加密的，都不動、不放記憶體。
/// 回 true＝真的刪了檔、內容已放進記憶體。測試編譯時，放進記憶體之後、放鎖之前會呼叫一次測試掛的檢查
fn drop_stale_plain(path: &Path, raw: &[u8]) -> bool {
    let _g = lock();
    if raw.starts_with(PREFIX) {
        return false;
    }
    match std::fs::read(path) {
        Ok(cur) if cur == raw && !cur.starts_with(PREFIX) => {}
        Ok(_) => return false,
        Err(e) => {
            // 只記原因代碼（錯誤種類的名稱），不帶路徑和系統回的原文
            elog!("[ASN] 沒有加密前綴的檔讀不出來，不動它（原因：{:?}）", e.kind());
            return false;
        }
    }
    if std::fs::remove_file(path).is_err() {
        elog!("[ASN] 沒有加密前綴的檔刪不掉");
        return false;
    }
    held_put(path, raw);
    #[cfg(test)]
    run_hold_hook();
    true
}

/// 測試專用：每條執行緒各自掛一個檢查，在 drop_stale_plain 放進記憶體之後、放鎖之前執行
#[cfg(test)]
thread_local! {
    static HOLD_HOOK: std::cell::RefCell<Option<Box<dyn Fn()>>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn run_hold_hook() {
    HOLD_HOOK.with(|h| {
        if let Some(f) = h.borrow().as_ref() {
            f();
        }
    });
}
static NODE_KEY_SEAL_LOGGED: AtomicBool = AtomicBool::new(false);
static LOGIN_SEAL_LOGGED: AtomicBool = AtomicBool::new(false);

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 整個程序共用一把鎖：這幾個機密檔（節點金鑰、登入資料）的「改存成加密」「寫新內容」「明文備援寫入」都要先拿它，
/// 才不會讓舊檔升級把剛寫好的新內容蓋回舊的。持有期間不可以再呼叫會拿鎖的函式（不可重入）
static SECRET_LOCK: Mutex<()> = Mutex::new(());

pub fn lock() -> MutexGuard<'static, ()> {
    SECRET_LOCK.lock().unwrap_or_else(|p| p.into_inner())
}

/// 換檔後把所在資料夾也同步到磁碟（只有 unix 有這個操作；盡力而為，失敗不影響已換好的檔）
pub(crate) fn sync_parent(path: &Path) {
    #[cfg(unix)]
    {
        if let Some(p) = path.parent() {
            if let Ok(d) = std::fs::File::open(p) {
                let _ = d.sync_all();
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

/// 換檔暫存檔的名字：`<原檔名>.<行程號>.<序號>.tmp`（和 [`leftover_tmp_pid`] 對得上）
fn tmp_path(path: &Path) -> PathBuf {
    let mut name: OsString = path.as_os_str().to_owned();
    name.push(format!(".{}.{}.tmp", std::process::id(), TMP_SEQ.fetch_add(1, Ordering::SeqCst)));
    PathBuf::from(name)
}

/// 原子換檔：同資料夾寫暫存檔（建檔就是 0600）、`restrict` 限縮暫存檔權限（回 false＝放棄）、寫完同步、
/// 換名前再問一次 `guard`（回 false＝放棄、保留原檔）、換名蓋過原檔、同步資料夾。
/// 回 Ok(true)＝已換好；Ok(false)＝`guard` 要求放棄；失敗或放棄都只刪暫存檔，原檔不動
fn replace_atomic_with(path: &Path, bytes: &[u8], restrict: &dyn Fn(&Path) -> bool, guard: &dyn Fn() -> bool) -> std::io::Result<bool> {
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p)?;
    }
    let tmp = tmp_path(path);
    let _ = std::fs::remove_file(&tmp);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let wrote = (|| -> std::io::Result<()> {
        use std::io::Write;
        drop(opts.open(&tmp)?);
        if !restrict(&tmp) {
            return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "限縮權限失敗"));
        }
        let mut f = std::fs::OpenOptions::new().write(true).open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()
    })();
    let done = wrote.and_then(|_| {
        if !guard() {
            return Ok(false);
        }
        std::fs::rename(&tmp, path)?;
        sync_parent(path);
        Ok(true)
    });
    if !matches!(done, Ok(true)) {
        let _ = std::fs::remove_file(&tmp);
    }
    done
}

/// 原子換檔（沒有額外條件）
fn replace_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    replace_atomic_with(path, bytes, &|_| true, &|| true).map(|_| ())
}

/// 不加密的寫入（這個系統沒有金鑰庫、或只讀得懂不加密時）：先寫同資料夾的暫存檔、限縮暫存檔權限、同步，再換名蓋掉；
/// 任何一步失敗只刪暫存檔，原本的檔案完全不動（不會先清空）
pub fn write_plain_atomic(path: &Path, bytes: &[u8], restrict: &dyn Fn(&Path) -> bool) -> Result<(), String> {
    let refused = std::cell::Cell::new(false);
    let r = |p: &Path| {
        let ok = restrict(p);
        if !ok {
            refused.set(true);
        }
        ok
    };
    let _g = lock();
    match replace_atomic_with(path, bytes, &r, &|| true) {
        Ok(_) => Ok(()),
        Err(_) if refused.get() => Err("沒辦法把金鑰檔限制成只有你能讀，已放棄寫入".to_string()),
        Err(e) => Err(format!("寫不了金鑰檔：{e}")),
    }
}

/// 啟動時清掉上次當掉留下的換檔暫存檔：只認 `<節點>.key`（節點金鑰）與 `login.bin`（登入資料）的暫存檔，
/// 名字要完全符合 `<檔名>.<行程號>.<序號>.tmp`；這個行程自己的不動（可能正在寫）。回清掉幾個
pub fn cleanup_leftover_tmp(relay_home: &Path, data_dir: &Path) -> usize {
    let mut n = 0;
    let me = std::process::id();
    for (i, dir) in [relay_home, data_dir].into_iter().enumerate() {
        if i == 1 && dir == relay_home {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(dir) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if matches!(leftover_tmp_pid(&name), Some(pid) if pid != me) && std::fs::remove_file(e.path()).is_ok() {
                n += 1;
            }
        }
    }
    n
}

/// 檔名是不是換檔留下的暫存檔：是就回行程號。只認節點金鑰檔與登入資料檔
pub fn leftover_tmp_pid(name: &str) -> Option<u32> {
    let rest = name.strip_suffix(".tmp")?;
    let (rest, seq) = rest.rsplit_once('.')?;
    let (base, pid) = rest.rsplit_once('.')?;
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(seq) || !digits(pid) {
        return None;
    }
    let secret = base == LOGIN_FILE || base.strip_suffix(".key").is_some_and(|stem| !stem.is_empty());
    if secret {
        pid.parse().ok()
    } else {
        None
    }
}

/// 加密後原子寫入：檔案內容＝[`PREFIX`]＋金鑰庫加密的位元組
pub fn write_sealed(path: &Path, aad: &[u8], plain: &[u8], aead: &dyn Aead) -> Result<(), String> {
    let mut out = PREFIX.to_vec();
    out.extend(aead.seal(aad, plain)?);
    replace_atomic(path, &out).map_err(|e| format!("{WRITE_FAIL_PREFIX}：{e}"))
}

/// 把沒有前綴的舊明文檔改存成加密的（拿全域鎖；換名前再讀一次檔案，和當初讀到的不同＝中途有人寫了新內容，放棄不蓋）。
/// Ok(true)＝已改存；Ok(false)＝放棄（保留較新的檔）；Err＝加密或寫入失敗。`hook` 在「換名前的再讀」之前呼叫（測試用）
fn migrate_plain(path: &Path, aad: &[u8], raw: &[u8], a: &dyn Aead, hook: &dyn Fn()) -> Result<bool, String> {
    let _g = lock();
    let mut out = PREFIX.to_vec();
    out.extend(a.seal(aad, raw)?);
    let guard = || {
        hook();
        std::fs::read(path).map(|cur| cur == raw).unwrap_or(false)
    };
    replace_atomic_with(path, &out, &|_| true, &guard).map_err(|e| format!("{WRITE_FAIL_PREFIX}：{e}"))
}

/// 讀一個機密檔。`aead` 為 `None`（電腦版）＝原樣讀出。
/// 有前綴＝請金鑰庫解開（不降級）；沒有前綴＝舊的明文：照舊讀出，並盡力改存成加密的
pub fn read_secret(path: &Path, aad: &[u8], aead: Option<&dyn Aead>, seal_fail_flag: &AtomicBool, what: &str) -> Result<Vec<u8>, ReadErr> {
    read_secret_hooked(path, aad, aead, seal_fail_flag, what, &|| {})
}

fn read_secret_hooked(path: &Path, aad: &[u8], aead: Option<&dyn Aead>, seal_fail_flag: &AtomicBool, what: &str, hook: &dyn Fn()) -> Result<Vec<u8>, ReadErr> {
    let raw = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(ReadErr::Missing),
        Err(e) => return Err(ReadErr::Io(e.to_string())),
    };
    let Some(a) = aead else { return Ok(raw) };
    if let Some(body) = raw.strip_prefix(PREFIX) {
        return a.open(aad, body).map_err(ReadErr::Unseal);
    }
    // 只負責讀得懂（電腦版 0.2.20 預設）：明文照舊讀出，不改存
    if !a.sealing() {
        return Ok(raw);
    }
    if !raw.iter().all(|b| b.is_ascii_whitespace()) {
        match migrate_plain(path, aad, &raw, a, hook) {
            Ok(true) => {}
            // 讀到之後檔案被換成較新的內容：不蓋它，改回傳現在的內容。只再讀一次、這次不改存（有次數上限；下次啟動再改存）
            Ok(false) => {
                let now = std::fs::read(path).map_err(|e| ReadErr::Io(e.to_string()))?;
                return match now.strip_prefix(PREFIX) {
                    Some(body) => a.open(aad, body).map_err(ReadErr::Unseal),
                    None => Ok(now),
                };
            }
            // 改存不了：原檔一律不動、不刪，這次照常讀出，下次再試
            Err(e) => log_seal_fail(seal_fail_flag, what, &e, OUTCOME_KEPT),
        }
    }
    Ok(raw)
}

// ---------- 節點金鑰 ----------

/// 讀 `<節點>.key`（`path` 是那個檔）。回金鑰原文（呼叫端自己 trim）
pub fn read_node_key(path: &Path, node: &str, aead: Option<&dyn Aead>) -> Result<String, ReadErr> {
    let raw = read_secret(path, &node_key_aad(node), aead, &NODE_KEY_SEAL_LOGGED, NODE_KEY_WHAT)?;
    String::from_utf8(raw).map_err(|_| ReadErr::Io("金鑰檔不是文字".to_string()))
}

/// 把節點金鑰以加密形式原子寫進 `path`。Ok(true)＝已寫好；
/// Ok(false)＝這個系統沒有金鑰庫、或只讀得懂不加密（Linux、電腦版預設）：呼叫端照原本的寫法；
/// Err＝要加密但加密或寫入失敗：不寫任何檔（記一行只有步驟名稱的 log），和電腦版登入存檔一致
pub fn write_node_key(path: &Path, node: &str, key: &str, aead: Option<&dyn Aead>) -> Result<bool, String> {
    let Some(a) = aead.filter(|a| a.sealing()) else { return Ok(false) };
    let _g = lock();
    match write_sealed(path, &node_key_aad(node), key.as_bytes(), a) {
        Ok(()) => Ok(true),
        Err(e) => {
            log_seal_fail(&NODE_KEY_SEAL_LOGGED, NODE_KEY_WHAT, &e, OUTCOME_REFUSED);
            Err(SEAL_REFUSED_MSG.to_string())
        }
    }
}

// ---------- 登入資料 ----------

/// 手機的登入資料存檔（`login.bin`）：內容經金鑰庫加密
pub struct SealedLoginStore {
    pub path: PathBuf,
    pub aead: Box<dyn Aead>,
}

impl SealedLoginStore {
    fn unreadable_path(&self) -> PathBuf {
        let mut name: OsString = self.path.as_os_str().to_owned();
        name.push(UNREADABLE_SUFFIX);
        PathBuf::from(name)
    }

    fn set_aside(&self) {
        if let Err(e) = std::fs::rename(&self.path, self.unreadable_path()) {
            elog!("[ASN] 登入存檔沒辦法改名留存：{e}");
        }
    }

    /// 重新登入存好了、或登出：金鑰遺失時留下的舊檔已經沒用，清掉
    fn drop_unreadable(&self) {
        // 本來就沒有的不用說；刪不掉就記一行（不帶路徑與系統訊息），下次存好或登出時會再清
        if let Err(e) = std::fs::remove_file(self.unreadable_path()) {
            if e.kind() != std::io::ErrorKind::NotFound {
                elog!("[ASN] 登入存檔的留存舊檔刪不掉");
            }
        }
    }
}

impl TokenStore for SealedLoginStore {
    fn load(&self) -> Result<Option<StoredLogin>, String> {
        self.load_hooked(&|| {})
    }

    fn save(&self, login: &StoredLogin) -> Result<(), String> {
        let plain = encode_login(login);
        let _g = lock();
        match write_sealed(&self.path, LOGIN_AAD, &plain, &*self.aead) {
            Ok(()) => {
                held_drop(&self.path);
                self.drop_unreadable();
                Ok(())
            }
            // 加密不了：回錯誤、不寫任何檔（和電腦版一致）；新憑證由 auth 的 pending 留在記憶體，之後再試著存
            Err(e) => {
                log_seal_fail(&LOGIN_SEAL_LOGGED, LOGIN_WHAT, &e, OUTCOME_REFUSED);
                Err(SEAL_REFUSED_MSG.to_string())
            }
        }
    }

    fn clear(&self) -> Result<(), String> {
        let _g = lock();
        held_drop(&self.path);
        self.drop_unreadable();
        match std::fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("刪不掉登入存檔：{e}")),
        }
    }
}

impl SealedLoginStore {
    /// `hook`：換名前再讀之前（見 migrate_plain），測試用
    fn load_hooked(&self, hook: &dyn Fn()) -> Result<Option<StoredLogin>, String> {
        let raw = match std::fs::read(&self.path) {
            Ok(b) => b,
            // 升級不了而移除了沒加密的舊檔：這次程序用記憶體裡的
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(held_get(&self.path).and_then(|b| decode_login(&b))),
            Err(e) => return Err(format!("讀不到登入存檔：{e}")),
        };
        if let Some(body) = raw.strip_prefix(PREFIX) {
            return match self.aead.open(LOGIN_AAD, body) {
                Ok(plain) => Ok(decode_login(&plain)),
                Err(e) => {
                    elog!("{}，當作沒登入", unseal_fail_line(LOGIN_WHAT, &e));
                    if e == KEY_LOST {
                        self.set_aside();
                    }
                    Ok(None)
                }
            };
        }
        // 沒加密的檔：讀到的同時升級成加密的。加密本身失敗＝移除沒加密的檔、這次用記憶體裡的（下次開啟要重新登入）；
        // 加密成功但寫檔失敗＝原檔保留，下次再升級
        let login = decode_login(&raw);
        if login.is_some() {
            match migrate_plain(&self.path, LOGIN_AAD, &raw, &*self.aead, hook) {
                Ok(true) => {}
                // 讀到之後檔案被換成較新的內容：不蓋它，只再讀一次、這次不改存（有次數上限；下次啟動再改存）
                Ok(false) => {
                    let now = std::fs::read(&self.path).map_err(|e| format!("讀不到登入存檔：{e}"))?;
                    return match now.strip_prefix(PREFIX) {
                        Some(body) => Ok(self.aead.open(LOGIN_AAD, body).ok().and_then(|p| decode_login(&p))),
                        None => Ok(decode_login(&now)),
                    };
                }
                Err(e) if is_write_fail(&e) => log_seal_fail(&LOGIN_SEAL_LOGGED, LOGIN_WHAT, &e, OUTCOME_KEPT),
                Err(e) => {
                    log_seal_fail(&LOGIN_SEAL_LOGGED, LOGIN_WHAT, &e, OUTCOME_DROPPED);
                    drop_stale_plain(&self.path, &raw);
                }
            }
        }
        Ok(login)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;

    /// 假的金鑰庫：AAD 的雜湊綁在密文前面（AAD 不同就解不開）；可設成加密失敗／包裝金鑰不見／暫時忙
    #[derive(Clone, Default)]
    struct Strict {
        fail_seal: Arc<AtomicBool>,
        lost: Arc<AtomicBool>,
        busy: Arc<AtomicBool>,
        seals: Arc<AtomicUsize>,
    }
    impl Aead for Strict {
        fn seal(&self, aad: &[u8], plain: &[u8]) -> Result<Vec<u8>, String> {
            if self.fail_seal.load(Ordering::SeqCst) {
                return Err("金鑰庫忙".into());
            }
            self.seals.fetch_add(1, Ordering::SeqCst);
            let mut out = Sha256::digest(aad)[..8].to_vec();
            out.extend(plain.iter().map(|b| b ^ 0x5a));
            Ok(out)
        }
        fn open(&self, aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, String> {
            if self.lost.load(Ordering::SeqCst) {
                return Err(KEY_LOST.into());
            }
            if self.busy.load(Ordering::SeqCst) || sealed.len() < 8 || sealed[..8] != Sha256::digest(aad)[..8] {
                return Err("解不開".into());
            }
            Ok(sealed[8..].iter().map(|b| b ^ 0x5a).collect())
        }
    }

    const KEY: &str = "NODE-KEY-PLAINTEXT-value_1";

    /// 模擬「加密成功、寫檔失敗」：換名之前把資料夾裡的暫存檔拿走，換名就會失敗
    fn remove_tmp_files(d: &Path) {
        for e in std::fs::read_dir(d).unwrap().flatten() {
            if e.file_name().to_string_lossy().ends_with(".tmp") {
                std::fs::remove_file(e.path()).unwrap();
            }
        }
    }

    fn files(d: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(d).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        v.sort();
        v
    }

    #[test]
    fn 節點金鑰_舊的明文檔_讀出並改存成加密的_不留暫存檔() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("n1.key");
        std::fs::write(&f, KEY).unwrap();
        let ks = Strict::default();
        assert_eq!(read_node_key(&f, "n1", Some(&ks)).unwrap(), KEY);
        let raw = std::fs::read(&f).unwrap();
        assert!(raw.starts_with(PREFIX), "檔案已經是加密的");
        assert!(!String::from_utf8_lossy(&raw).contains(KEY), "明文不在了");
        assert_eq!(ks.open(&node_key_aad("n1"), &raw[PREFIX.len()..]).unwrap(), KEY.as_bytes(), "解開是原本的金鑰");
        assert_eq!(files(d.path()), vec!["n1.key"], "沒有留下暫存檔");
    }

    #[test]
    fn 節點金鑰_已經加密的_讀出來不重寫() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("n1.key");
        let ks = Strict::default();
        assert!(write_node_key(&f, "n1", KEY, Some(&ks)).unwrap());
        let before = std::fs::read(&f).unwrap();
        let n = ks.seals.load(Ordering::SeqCst);
        assert_eq!(read_node_key(&f, "n1", Some(&ks)).unwrap(), KEY);
        assert_eq!(ks.seals.load(Ordering::SeqCst), n, "沒有再加密一次");
        assert_eq!(std::fs::read(&f).unwrap(), before);
        assert_eq!(files(d.path()), vec!["n1.key"]);
    }

    #[test]
    fn 節點金鑰_存新的加密失敗_回錯誤_資料夾裡不產生任何檔案() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        ks.fail_seal.store(true, Ordering::SeqCst);
        let r = write_node_key(&d.path().join("n2.key"), "n2", KEY, Some(&ks));
        assert!(r.is_err(), "加密失敗：回錯誤");
        assert!(!r.unwrap_err().contains(KEY), "錯誤文字不帶金鑰");
        assert!(files(d.path()).is_empty(), "資料夾裡沒有任何檔案（含暫存檔）");
    }

    #[test]
    fn 節點金鑰_升級失敗_舊檔還在內容不變_沒有新檔_下次再試() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("n1.key");
        std::fs::write(&f, KEY).unwrap();
        let ks = Strict::default();
        // 加密本身失敗
        ks.fail_seal.store(true, Ordering::SeqCst);
        assert_eq!(read_node_key(&f, "n1", Some(&ks)).unwrap(), KEY, "這次照樣讀得到");
        assert_eq!(std::fs::read(&f).unwrap(), KEY.as_bytes(), "舊檔還在、內容不變");
        assert_eq!(files(d.path()), vec!["n1.key"], "沒有新檔、沒有暫存檔");
        // 加密成功、寫檔失敗（換名前暫存檔被拿走）：一樣不刪
        ks.fail_seal.store(false, Ordering::SeqCst);
        let flag = AtomicBool::new(false);
        let hook = || remove_tmp_files(d.path());
        assert_eq!(read_secret_hooked(&f, &node_key_aad("n1"), Some(&ks), &flag, NODE_KEY_WHAT, &hook).unwrap(), KEY.as_bytes());
        assert_eq!(std::fs::read(&f).unwrap(), KEY.as_bytes(), "寫檔失敗：舊檔還在、內容不變");
        assert_eq!(files(d.path()), vec!["n1.key"]);
        // 下次再試：金鑰庫好了就升級
        assert_eq!(read_node_key(&f, "n1", Some(&ks)).unwrap(), KEY);
        assert!(std::fs::read(&f).unwrap().starts_with(PREFIX), "下次升級成功");
    }

    #[test]
    fn 節點金鑰_解不開_回明確錯誤_檔案不動() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("n1.key");
        let ks = Strict::default();
        assert!(write_node_key(&f, "n1", KEY, Some(&ks)).unwrap());
        let before = std::fs::read(&f).unwrap();
        ks.lost.store(true, Ordering::SeqCst);
        assert_eq!(read_node_key(&f, "n1", Some(&ks)), Err(ReadErr::Unseal(KEY_LOST.to_string())));
        let e = crate::identity::read_key_with(d.path(), "n1", None, Some(&ks)).unwrap_err();
        assert_eq!(e, NODE_KEY_UNSEAL_MSG);
        #[cfg(target_os = "android")]
        assert!(e.contains("重新配對"));
        #[cfg(not(target_os = "android"))]
        assert!(e.contains("重新登入"), "電腦版：重新登入就會重新取得金鑰");
        assert_eq!(std::fs::read(&f).unwrap(), before, "不自動刪、不改");
        assert_eq!(read_node_key(&d.path().join("none.key"), "none", Some(&ks)), Err(ReadErr::Missing));
    }

    #[test]
    fn 節點金鑰_檔名或節點代號對不上就解不開() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        assert!(write_node_key(&d.path().join("aa.key"), "aa", KEY, Some(&ks)).unwrap());
        std::fs::copy(d.path().join("aa.key"), d.path().join("bb.key")).unwrap();
        assert!(matches!(read_node_key(&d.path().join("bb.key"), "bb", Some(&ks)), Err(ReadErr::Unseal(_))), "換成別的節點的檔名");
        assert!(matches!(read_node_key(&d.path().join("aa.key"), "bb", Some(&ks)), Err(ReadErr::Unseal(_))), "節點代號不同");
        assert_eq!(read_node_key(&d.path().join("aa.key"), "aa", Some(&ks)).unwrap(), KEY);
    }

    #[test]
    fn 節點金鑰_沒有金鑰庫_電腦版原樣() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("n1.key");
        std::fs::write(&f, KEY).unwrap();
        assert_eq!(read_node_key(&f, "n1", None).unwrap(), KEY);
        assert_eq!(std::fs::read(&f).unwrap(), KEY.as_bytes(), "不改檔");
        assert_eq!(write_node_key(&f, "n1", "X", None), Ok(false));
        assert_eq!(std::fs::read(&f).unwrap(), KEY.as_bytes());
        #[cfg(all(not(target_os = "android"), not(windows)))]
        assert!(platform_aead().is_none(), "Linux 電腦版沒有這一層");
        #[cfg(all(windows, not(target_os = "android")))]
        assert!(platform_aead().is_some(), "Windows 有 DPAPI（0.2.20 起，預設只讀得懂）");
    }

    // account 模組只在有畫面的建置裡（headless 沒有）
    #[cfg(feature = "gui")]
    #[test]
    fn 節點金鑰_寫節點檔案走加密() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        crate::account::write_node_files_with(d.path(), "t5-ab12cd34", KEY, |_| false, Some(&ks)).unwrap();
        let raw = std::fs::read(d.path().join("t5-ab12cd34.key")).unwrap();
        assert!(raw.starts_with(PREFIX) && !String::from_utf8_lossy(&raw).contains(KEY));
        assert_eq!(std::fs::read_to_string(d.path().join("node")).unwrap(), "t5-ab12cd34");
        assert_eq!(crate::identity::read_key_with(d.path(), "t5-ab12cd34", None, Some(&ks)).unwrap(), KEY);
        assert_eq!(files(d.path()), vec!["node", "t5-ab12cd34.key"]);
        // 加密失敗：回錯誤、資料夾裡不產生任何檔案（不退回不加密的寫法）
        let d2 = tempfile::tempdir().unwrap();
        ks.fail_seal.store(true, Ordering::SeqCst);
        assert!(crate::account::write_node_files_with(d2.path(), "t5-ab12cd34", KEY, |_| true, Some(&ks)).is_err());
        assert!(files(d2.path()).is_empty());
    }

    fn login() -> StoredLogin {
        StoredLogin { refresh_token: "SECRET-REFRESH-TOKEN-123".into(), email: Some("a@b.c".into()) }
    }
    fn store(d: &Path, ks: &Strict) -> SealedLoginStore {
        SealedLoginStore { path: d.join("login.bin"), aead: Box::new(ks.clone()) }
    }

    #[test]
    fn 登入資料_存讀清_檔案裡看不到明文() {
        let d = tempfile::tempdir().unwrap();
        let st = store(d.path(), &Strict::default());
        assert!(st.load().unwrap().is_none());
        st.save(&login()).unwrap();
        let raw = std::fs::read(d.path().join("login.bin")).unwrap();
        assert!(raw.starts_with(PREFIX) && !String::from_utf8_lossy(&raw).contains("SECRET-REFRESH-TOKEN-123"));
        assert!(st.load().unwrap().unwrap() == login());
        st.clear().unwrap();
        st.clear().unwrap();
        assert!(st.load().unwrap().is_none());
        assert!(files(d.path()).is_empty(), "沒有留下暫存檔");
    }

    #[test]
    fn 登入資料_舊的明文檔_讀一次就改存成加密的() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        std::fs::write(d.path().join("login.bin"), encode_login(&login())).unwrap();
        let st = store(d.path(), &ks);
        assert!(st.load().unwrap().unwrap() == login());
        let raw = std::fs::read(d.path().join("login.bin")).unwrap();
        assert!(raw.starts_with(PREFIX) && !String::from_utf8_lossy(&raw).contains("SECRET-REFRESH-TOKEN-123"), "明文不在了");
        assert_eq!(files(d.path()), vec!["login.bin"]);
        let n = ks.seals.load(Ordering::SeqCst);
        assert!(st.load().unwrap().unwrap() == login());
        assert_eq!(ks.seals.load(Ordering::SeqCst), n, "已加密的不重寫");
    }

    #[test]
    fn 登入資料_存新的加密失敗_回錯誤_資料夾裡不產生任何檔案() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        ks.fail_seal.store(true, Ordering::SeqCst);
        let st = store(d.path(), &ks);
        let e = st.save(&login()).unwrap_err();
        assert!(!e.contains("SECRET-REFRESH-TOKEN-123"), "錯誤文字不帶內容");
        assert!(files(d.path()).is_empty(), "資料夾裡沒有任何檔案（含暫存檔）");
        assert!(st.load().unwrap().is_none(), "沒有存下任何東西");
    }

    #[test]
    fn 登入資料_加密失敗_沒有加密前綴的檔移除_這次程序仍讀得到_登出後清掉() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        ks.fail_seal.store(true, Ordering::SeqCst);
        std::fs::write(d.path().join("login.bin"), encode_login(&login())).unwrap();
        let st = store(d.path(), &ks);
        assert!(st.load().unwrap().unwrap() == login(), "這次程序照樣讀得到");
        assert!(files(d.path()).is_empty(), "沒加密的舊檔已不在，也沒有暫存檔");
        assert!(st.load().unwrap().unwrap() == login(), "同一個程序再讀，用記憶體裡的");
        st.clear().unwrap();
        assert!(st.load().unwrap().is_none(), "登出後記憶體裡的也清掉");
    }

    #[test]
    fn 登入資料_加密成功寫檔失敗_舊檔保留_下次再升級() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        let plain = encode_login(&login());
        std::fs::write(d.path().join("login.bin"), &plain).unwrap();
        let st = store(d.path(), &ks);
        let hook = || remove_tmp_files(d.path());
        assert!(st.load_hooked(&hook).unwrap().unwrap() == login(), "這次照樣讀得到");
        assert_eq!(std::fs::read(d.path().join("login.bin")).unwrap(), plain, "寫檔失敗：舊檔還在、內容不變");
        assert_eq!(files(d.path()), vec!["login.bin"], "沒有暫存檔");
        assert!(held_get(&st.path).is_none(), "舊檔還在，不用放記憶體");
        assert!(st.load().unwrap().unwrap() == login());
        assert!(std::fs::read(d.path().join("login.bin")).unwrap().starts_with(PREFIX), "下次升級成功");
    }

    /// 兩支時序測試共用的排隊鎖：每支一開始就拿、整支跑完才放，不會互相干擾（測試專用，和正式的鎖無關）
    static TIMING_QUEUE: Mutex<()> = Mutex::new(());

    fn timing_queue() -> MutexGuard<'static, ()> {
        TIMING_QUEUE.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// 一輪時序的結果
    struct Interleaved {
        st: SealedLoginStore,
        /// 檢查點執行的那一刻，記憶體裡已經有這個檔的內容嗎
        held_at_hook: bool,
        /// 檢查點通知另一條執行緒之後，它在檢查點結束前就做完了嗎
        done_before_hook_end: bool,
        /// 這一輪載入的結果是不是「已登入」
        loaded_login: bool,
    }

    /// 跑一次「加密失敗、移除舊檔」。檢查點在放進記憶體之後、放鎖之前（仍在鎖內）：
    /// (一) 記下此刻記憶體裡是否已有內容；(二) 通知另一條執行緒做 `act`，再等它做完的訊號（最多 2 秒，只是上限）：
    /// 鎖握得住，它被擋著、一定等到逾時；鎖提早放掉，它馬上做完、訊號立刻到
    fn load_with_interleaved(d: &Path, act: impl FnOnce(SealedLoginStore) + Send) -> Interleaved {
        let broken = Strict::default();
        broken.fail_seal.store(true, Ordering::SeqCst);
        std::fs::write(d.join("login.bin"), encode_login(&login())).unwrap();
        let st = store(d, &broken);
        let other = store(d, &Strict::default());
        let (go_tx, go_rx) = std::sync::mpsc::channel::<()>();
        let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
        let held_at_hook = Arc::new(AtomicBool::new(false));
        let done_before_hook_end = Arc::new(AtomicBool::new(false));
        let mut loaded_login = false;
        std::thread::scope(|s| {
            s.spawn(move || {
                go_rx.recv().unwrap();
                act(other);
                let _ = done_tx.send(());
            });
            let path = st.path.clone();
            let (held_w, done_w) = (held_at_hook.clone(), done_before_hook_end.clone());
            HOLD_HOOK.with(|h| {
                *h.borrow_mut() = Some(Box::new(move || {
                    held_w.store(held_get(&path).is_some(), Ordering::SeqCst);
                    go_tx.send(()).unwrap();
                    done_w.store(done_rx.recv_timeout(std::time::Duration::from_secs(2)).is_ok(), Ordering::SeqCst);
                }));
            });
            loaded_login = st.load().unwrap().map(|l| l == login()).unwrap_or(false);
            HOLD_HOOK.with(|h| *h.borrow_mut() = None);
        });
        Interleaved {
            st,
            held_at_hook: held_at_hook.load(Ordering::SeqCst),
            done_before_hook_end: done_before_hook_end.load(Ordering::SeqCst),
            loaded_login,
        }
    }

    /// 兩支共同的判斷：放鎖前記憶體已有內容，而且另一條的動作在放鎖前進不來
    fn assert_blocked_until_after_hold(r: &Interleaved) {
        assert!(r.loaded_login, "這一輪載入應該讀得到登入資料");
        assert!(r.held_at_hook, "第一項不成立：放鎖之前，記憶體裡還沒有放進內容（放進記憶體被挪到鎖外了）");
        assert!(!r.done_before_hook_end, "第二項不成立：放鎖之前，另一條的動作就做完了（鎖沒握到放進記憶體之後）");
    }

    #[test]
    fn 登入資料_移除舊檔的途中登出_結果仍是已登出() {
        let _q = timing_queue();
        let d = tempfile::tempdir().unwrap();
        let r = load_with_interleaved(d.path(), |o| o.clear().unwrap());
        assert_blocked_until_after_hold(&r);
        assert!(held_get(&r.st.path).is_none(), "登出插在中間：記憶體裡不能又被放回舊值");
        assert!(r.st.load().unwrap().is_none(), "最後應該是已登出，卻又讀到登入資料");
    }

    #[test]
    fn 登入資料_移除舊檔的途中存了新的_舊值不會又被塞回記憶體() {
        let _q = timing_queue();
        let d = tempfile::tempdir().unwrap();
        let newer = StoredLogin { refresh_token: "NEWER-TOKEN".into(), email: None };
        let n2 = newer.clone();
        let r = load_with_interleaved(d.path(), move |o| o.save(&n2).unwrap());
        assert_blocked_until_after_hold(&r);
        assert!(held_get(&r.st.path).is_none(), "新的存好之後，記憶體裡不能還有舊值");
        assert!(r.st.load().unwrap().unwrap() == newer, "最後應該讀到新存的內容");
    }

    #[test]
    fn 移除沒加密的舊檔_讀不出來或檔案同時被換掉就不刪_也不放記憶體() {
        let d = tempfile::tempdir().unwrap();
        // 讀檔失敗（路徑是個資料夾）：不刪、不放
        let dir_as_file = d.path().join("a.key");
        std::fs::create_dir(&dir_as_file).unwrap();
        assert!(!drop_stale_plain(&dir_as_file, b"OLD-PLAIN"));
        assert!(dir_as_file.is_dir(), "沒動它");
        assert!(held_get(&dir_as_file).is_none());
        // 檔案不見了：不放
        let gone = d.path().join("b.key");
        assert!(!drop_stale_plain(&gone, b"OLD-PLAIN"));
        assert!(held_get(&gone).is_none());
        // 檔案同時被換成別的內容：不刪、不放
        let swapped = d.path().join("c.key");
        std::fs::write(&swapped, b"NEWER-PLAIN").unwrap();
        assert!(!drop_stale_plain(&swapped, b"OLD-PLAIN"));
        assert_eq!(std::fs::read(&swapped).unwrap(), b"NEWER-PLAIN", "較新的內容還在");
        assert!(held_get(&swapped).is_none());
        // 內容一樣才刪、才放
        let same = d.path().join("d.key");
        std::fs::write(&same, b"OLD-PLAIN").unwrap();
        assert!(drop_stale_plain(&same, b"OLD-PLAIN"));
        assert!(!same.exists());
        assert_eq!(held_get(&same).unwrap(), b"OLD-PLAIN");
        forget_held(&same);
        assert!(held_get(&same).is_none());
    }

    #[test]
    fn 解不開的log_只帶原因詞_不帶金鑰庫回的字串() {
        let dirty = "手機金鑰庫操作失敗：alias=asn_device_key_wrap path=/data/user/0/x/login.bin token=SECRET-REFRESH-TOKEN-123";
        let line = unseal_fail_line("節點金鑰", dirty);
        for v in ["asn_device_key_wrap", "/data/user", "login.bin", "SECRET-REFRESH-TOKEN-123", "alias", "手機金鑰庫操作失敗"] {
            assert!(!line.contains(v), "log 不能帶 {v}：{line}");
        }
        assert!(line.contains("解密失敗"), "{line}");
        assert!(unseal_fail_line("節點金鑰", KEY_LOST).contains("包裝金鑰不見了"));
    }

    #[test]
    fn 存不下來給畫面的話_白話_不帶工程細節() {
        assert!(SEAL_REFUSED_MSG.ends_with("暫時無法安全保存登入資料，請稍後再試"), "{SEAL_REFUSED_MSG}");
        for w in ["金鑰庫", "加密", "放棄寫入", "Keystore", "alias"] {
            assert!(!SEAL_REFUSED_MSG.contains(w), "{w}");
        }
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        ks.fail_seal.store(true, Ordering::SeqCst);
        assert_eq!(store(d.path(), &ks).save(&login()).unwrap_err(), SEAL_REFUSED_MSG);
        assert_eq!(write_node_key(&d.path().join("n1.key"), "n1", KEY, Some(&ks)).unwrap_err(), SEAL_REFUSED_MSG);
    }

    #[cfg(not(target_os = "android"))]
    #[test]
    fn 電腦版存不下來給畫面的話_固定這一句() {
        assert_eq!(SEAL_REFUSED_MSG, "這台電腦暫時無法安全保存登入資料，請稍後再試");
    }

    #[test]
    fn 登入資料_存好新的加密檔_記憶體裡的舊值作廢() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        ks.fail_seal.store(true, Ordering::SeqCst);
        std::fs::write(d.path().join("login.bin"), encode_login(&login())).unwrap();
        let st = store(d.path(), &ks);
        assert!(st.load().unwrap().unwrap() == login());
        ks.fail_seal.store(false, Ordering::SeqCst);
        let newer = StoredLogin { refresh_token: "NEWER-TOKEN".into(), email: None };
        st.save(&newer).unwrap();
        assert!(st.load().unwrap().unwrap() == newer);
        assert_eq!(files(d.path()), vec!["login.bin"]);
    }

    #[test]
    fn 加密失敗的log_只帶步驟名稱_不帶值() {
        use crate::android_keywrap::SEAL_STEPS;
        for step in SEAL_STEPS {
            let line = seal_fail_line("登入資料", step, OUTCOME_REFUSED);
            assert!(line.contains(&format!("失敗步驟：{step}")), "{line}");
        }
        // 金鑰庫回了帶值的字串（別名、路徑、長度、內容）：log 一個字都不能帶出來
        let dirty = "手機金鑰庫操作失敗：alias=asn_device_key_wrap path=/data/user/0/x/login.bin len=4096 token=SECRET-REFRESH-TOKEN-123";
        let line = seal_fail_line("節點金鑰", dirty, OUTCOME_DROPPED);
        for v in ["asn_device_key_wrap", "/data/user", "login.bin", "4096", "SECRET-REFRESH-TOKEN-123", "alias", "手機金鑰庫操作失敗"] {
            assert!(!line.contains(v), "log 不能帶 {v}：{line}");
        }
        assert!(line.contains("失敗步驟：其他"), "{line}");
        assert!(seal_fail_line("登入資料", "寫不進檔案：Access is denied (os error 5) C:\\x\\login.bin", OUTCOME_REFUSED).contains("失敗步驟：寫檔"));
        assert!(!seal_fail_line("登入資料", "寫不進檔案：Access is denied (os error 5) C:\\x\\login.bin", OUTCOME_REFUSED).contains("denied"));
    }

    #[test]
    fn 登入資料_包裝金鑰不見_當作沒登入_檔案改名留著() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        let st = store(d.path(), &ks);
        st.save(&login()).unwrap();
        let before = std::fs::read(d.path().join("login.bin")).unwrap();
        ks.lost.store(true, Ordering::SeqCst);
        assert!(st.load().unwrap().is_none());
        assert_eq!(files(d.path()), vec!["login.bin.unreadable"]);
        assert_eq!(std::fs::read(d.path().join("login.bin.unreadable")).unwrap(), before, "內容原封不動");
        assert!(st.load().unwrap().is_none(), "之後就是沒登入的狀態");
        // 重新登入存好新的：金鑰遺失時留下的舊檔一起清掉
        ks.lost.store(false, Ordering::SeqCst);
        st.save(&login()).unwrap();
        assert_eq!(files(d.path()), vec!["login.bin"], "留存的舊檔已清掉");
    }

    #[test]
    fn 登入資料_登出一併清掉金鑰遺失留下的舊檔() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        let st = store(d.path(), &ks);
        st.save(&login()).unwrap();
        ks.lost.store(true, Ordering::SeqCst);
        assert!(st.load().unwrap().is_none());
        assert_eq!(files(d.path()), vec!["login.bin.unreadable"]);
        st.clear().unwrap();
        assert!(files(d.path()).is_empty());
    }

    #[test]
    fn 登入資料_其他解不開的錯誤_當作沒登入但檔案原地不動() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        // 用別的用途加密的內容放進 login.bin（AAD 對不上）
        let other = d.path().join("login.bin");
        write_sealed(&other, b"asn-node-key-v1:x.key", b"{}", &ks).unwrap();
        let before = std::fs::read(&other).unwrap();
        let st = store(d.path(), &ks);
        assert!(st.load().unwrap().is_none());
        assert_eq!(std::fs::read(&other).unwrap(), before);
        assert_eq!(files(d.path()), vec!["login.bin"]);
    }

    #[test]
    fn 舊明文改存加密_讀到之後檔案被換成新內容_放棄不蓋() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("n1.key");
        std::fs::write(&f, KEY).unwrap();
        let ks = Strict::default();
        let flag = AtomicBool::new(false);
        // 模擬：讀到明文之後、換名之前，另一邊寫入了新的（加密的）金鑰
        let hook = || write_sealed(&f, &node_key_aad("n1"), b"NEWER-KEY", &ks).unwrap();
        let got = read_secret_hooked(&f, &node_key_aad("n1"), Some(&ks), &flag, "x", &hook).unwrap();
        assert_eq!(got, b"NEWER-KEY", "回傳的是較新的內容，不是舊明文");
        let raw = std::fs::read(&f).unwrap();
        assert!(raw.starts_with(PREFIX));
        assert_eq!(ks.open(&node_key_aad("n1"), &raw[PREFIX.len()..]).unwrap(), b"NEWER-KEY", "較新的檔案完好");
        assert_eq!(files(d.path()), vec!["n1.key"], "暫存檔已刪");
        assert!(!flag.load(Ordering::SeqCst), "放棄不算加密失敗");
    }

    #[test]
    fn 登入資料_舊明文改存加密_中途被換成新內容_放棄不蓋() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        let st = store(d.path(), &ks);
        std::fs::write(d.path().join("login.bin"), encode_login(&login())).unwrap();
        let newer = StoredLogin { refresh_token: "NEWER-TOKEN".into(), email: None };
        let hook = || {
            let mut out = PREFIX.to_vec();
            out.extend(ks.seal(LOGIN_AAD, &encode_login(&newer)).unwrap());
            std::fs::write(d.path().join("login.bin"), out).unwrap();
        };
        assert!(st.load_hooked(&hook).unwrap().unwrap() == newer);
        assert!(st.load().unwrap().unwrap() == newer, "檔案是較新的那份");
        assert_eq!(files(d.path()), vec!["login.bin"]);
    }

    #[test]
    fn 明文備援寫入_失敗不動原檔_成功換新且不留暫存檔() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("n1.key");
        let ks = Strict::default();
        assert!(write_node_key(&f, "n1", KEY, Some(&ks)).unwrap());
        let before = std::fs::read(&f).unwrap();
        assert!(write_plain_atomic(&f, b"NEW-PLAIN", &|_| false).is_err());
        assert_eq!(std::fs::read(&f).unwrap(), before, "原本的金鑰檔不動");
        assert_eq!(files(d.path()), vec!["n1.key"], "只刪暫存檔");
        let seen = std::cell::Cell::new(usize::MAX);
        write_plain_atomic(&f, b"NEW-PLAIN", &|p| { seen.set(std::fs::metadata(p).unwrap().len() as usize); true }).unwrap();
        assert_eq!(seen.get(), 0, "限縮權限時暫存檔還是空的");
        assert_eq!(std::fs::read(&f).unwrap(), b"NEW-PLAIN");
        assert_eq!(files(d.path()), vec!["n1.key"], "沒有留下暫存檔");
    }

    #[cfg(feature = "gui")]
    #[test]
    fn 節點金鑰_加密失敗_原本的金鑰檔不動() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        crate::account::write_node_files_with(d.path(), "t5-ab12cd34", KEY, |_| false, Some(&ks)).unwrap();
        let before = std::fs::read(d.path().join("t5-ab12cd34.key")).unwrap();
        ks.fail_seal.store(true, Ordering::SeqCst);
        assert!(crate::account::write_node_files_with(d.path(), "t5-ab12cd34", "OTHER-KEY-2", |_| false, Some(&ks)).is_err());
        assert_eq!(std::fs::read(d.path().join("t5-ab12cd34.key")).unwrap(), before);
        assert_eq!(files(d.path()), vec!["node", "t5-ab12cd34.key"]);
        ks.fail_seal.store(false, Ordering::SeqCst);
        crate::account::write_node_files_with(d.path(), "t5-ab12cd34", "OTHER-KEY-2", |_| true, Some(&ks)).unwrap();
        assert_eq!(crate::identity::read_key_with(d.path(), "t5-ab12cd34", None, Some(&ks)).unwrap(), "OTHER-KEY-2");
        assert_eq!(files(d.path()), vec!["node", "t5-ab12cd34.key"]);
    }

    #[cfg(feature = "gui")]
    #[test]
    fn 節點檔案寫到一半失敗_金鑰檔清掉_記憶體裡的副本也一起清() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        std::fs::create_dir(d.path().join("node")).unwrap(); // 節點代號檔寫不了
        let kf = d.path().join("t5-ab12cd34.key");
        held_put(&kf, b"OLD-HELD-KEY");
        assert!(crate::account::write_node_files_with(d.path(), "t5-ab12cd34", KEY, |_| true, Some(&ks)).is_err());
        assert!(!kf.exists(), "金鑰檔已清掉");
        assert!(held_get(&kf).is_none(), "記憶體裡的副本也要清");
    }

    #[test]
    fn 解不開的log_身分那一層也只用固定句子() {
        let id = include_str!("identity.rs").replace("\r\n", "\n");
        let body = id.split("pub fn read_key_with(").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(body.contains("unseal_fail_line(\"節點金鑰\", &e)"), "解不開的 log 走固定句子");
        assert!(!body.contains("解不開：{e}") && !body.contains("{e}\"") , "不能把金鑰庫的錯誤原文寫進 log");
    }

    #[test]
    fn 登入資料_已加密的檔_加密壞了也不動它() {
        let d = tempfile::tempdir().unwrap();
        let ks = Strict::default();
        let st = store(d.path(), &ks);
        st.save(&login()).unwrap();
        let before = std::fs::read(d.path().join("login.bin")).unwrap();
        ks.fail_seal.store(true, Ordering::SeqCst);
        assert!(st.load().unwrap().unwrap() == login());
        assert!(st.save(&StoredLogin { refresh_token: "NEWER".into(), email: None }).is_err());
        assert_eq!(std::fs::read(d.path().join("login.bin")).unwrap(), before, "存不了新的：原本加密的檔原封不動");
        assert_eq!(files(d.path()), vec!["login.bin"]);
    }

    #[test]
    fn 已加密的檔_讀不出來或解不開_絕不刪() {
        let d = tempfile::tempdir().unwrap();
        // 直接問清除函式：內容是加密格式、而且和傳進去的一樣，也不能刪
        let sealed = d.path().join("x.key");
        let mut body = PREFIX.to_vec();
        body.extend(b"cannot-open");
        std::fs::write(&sealed, &body).unwrap();
        assert!(!drop_stale_plain(&sealed, &body));
        assert_eq!(std::fs::read(&sealed).unwrap(), body, "已加密的檔原封不動");
        // 節點金鑰：加密格式但解不開（含加密壞掉的情況）
        let ks = Strict::default();
        ks.fail_seal.store(true, Ordering::SeqCst);
        let f = d.path().join("n9.key");
        std::fs::write(&f, &body).unwrap();
        assert!(read_node_key(&f, "n9", Some(&ks)).is_err());
        assert_eq!(std::fs::read(&f).unwrap(), body, "節點金鑰檔還在");
        // 登入資料：加密格式但解不開
        let dl = tempfile::tempdir().unwrap();
        std::fs::write(dl.path().join("login.bin"), &body).unwrap();
        let st = store(dl.path(), &ks);
        assert!(st.load().unwrap().is_none());
        assert_eq!(std::fs::read(dl.path().join("login.bin")).unwrap(), body, "登入檔還在");
    }

    #[test]
    fn 換檔暫存檔的名字比對_只認兩種機密檔() {
        assert_eq!(leftover_tmp_pid("n1.key.123.0.tmp"), Some(123));
        assert_eq!(leftover_tmp_pid("t5-ab12cd34.key.9.17.tmp"), Some(9));
        assert_eq!(leftover_tmp_pid("login.bin.42.3.tmp"), Some(42));
        for no in ["notes.txt.1.2.tmp", "n1.key.tmp", "n1.key.1.tmp", "n1.key.x.2.tmp", "n1.key.1.y.tmp", ".key.1.2.tmp", "n1.key.1.2", "login.bin", "login.bin.unreadable.1.2.tmp", "login.bin.1.tmp", "xlogin.bin.1.2.tmp", "n1.key.1.2.tmp.bak"] {
            assert_eq!(leftover_tmp_pid(no), None, "{no}");
        }
    }

    #[test]
    fn 啟動清理_只刪別的行程留下的機密檔暫存檔() {
        let rh = tempfile::tempdir().unwrap();
        let dd = tempfile::tempdir().unwrap();
        let other = std::process::id().wrapping_add(1);
        let mine = std::process::id();
        let stale_key = format!("n1.key.{other}.0.tmp");
        let stale_login = format!("login.bin.{other}.5.tmp");
        let live = format!("n1.key.{mine}.9.tmp");
        std::fs::write(rh.path().join(&stale_key), "x").unwrap();
        std::fs::write(rh.path().join("n1.key"), "keep").unwrap();
        std::fs::write(rh.path().join("other.txt.1.2.tmp"), "keep").unwrap();
        std::fs::write(rh.path().join(&live), "keep").unwrap();
        std::fs::write(dd.path().join(&stale_login), "x").unwrap();
        std::fs::write(dd.path().join("settings.json.tmp"), "keep").unwrap();
        assert_eq!(cleanup_leftover_tmp(rh.path(), dd.path()), 2);
        assert_eq!(files(rh.path()), vec!["n1.key".to_string(), live.clone(), "other.txt.1.2.tmp".to_string()]);
        assert_eq!(files(dd.path()), vec!["settings.json.tmp"]);
        assert_eq!(cleanup_leftover_tmp(rh.path(), rh.path()), 0);
        assert_eq!(cleanup_leftover_tmp(&rh.path().join("none"), dd.path()), 0, "資料夾不存在不出錯");
    }

    #[test]
    fn 守門_兩個檔案只經這一層讀寫() {
        fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
            for e in std::fs::read_dir(dir).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.extension().is_some_and(|x| x == "rs") {
                    out.push(p);
                }
            }
        }
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut all = Vec::new();
        walk(&root, &mut all);
        assert!(all.len() > 20, "掃得到原始碼");
        // 允許直接提到節點金鑰檔名的：身分（讀）、帳號（寫）、裝置授權登入（寫）、這個模組
        let key_owners = ["identity.rs", "account.rs", "device_login.rs", "secret_file.rs"];
        // 允許提到 login.bin 的：登入（預設存檔）、金鑰庫偵測（keystore，只看前綴）、這個模組
        let login_owners = ["auth.rs", "keystore.rs", "secret_file.rs"];
        // 只比對文字、不讀寫任何檔的：權限框危險字判斷（#1445）要認得指令裡提到的金鑰檔名與 login.bin。只准這一個檔，路徑寫死
        let text_only = ["launch/perm_risk.rs"];
        for p in all {
            let rel = p.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/");
            if rel.contains("tests") || text_only.contains(&rel.as_str()) {
                continue;
            }
            let text = std::fs::read_to_string(&p).unwrap();
            let body = &crate::settings::src_scan::prod_source(&text);
            let name = rel.rsplit('/').next().unwrap();
            let no_anon = body.replace("anon.key", "");
            if !key_owners.contains(&name) {
                assert!(!no_anon.contains(".key\""), "{rel} 不能直接碰節點金鑰檔");
            }
            if !login_owners.contains(&name) {
                assert!(!body.contains("login.bin"), "{rel} 不能直接碰 login.bin");
            }
            if name == "identity.rs" {
                for l in no_anon.lines().filter(|l| l.contains(".key\"")) {
                    assert!(!l.contains("read_to_string") && !l.contains("fs::read("), "身分讀節點金鑰要走 secret_file：{l}");
                }
            }
        }
        let auth = include_str!("auth.rs");
        let ds = auth.split("pub fn default_store(").nth(1).unwrap().split("\n}").next().unwrap();
        assert!(ds.contains("SealedLoginStore"), "手機的登入存檔走金鑰庫");
    }

    // ---------- 電腦版（desk-node-key-protect，0.2.20）：只讀得懂、預設不加密 ----------

    /// 只負責讀得懂的假金鑰庫（電腦版 0.2.20 預設）
    struct ReadOnly(Strict);
    impl Aead for ReadOnly {
        fn seal(&self, aad: &[u8], plain: &[u8]) -> Result<Vec<u8>, String> {
            self.0.seal(aad, plain)
        }
        fn open(&self, aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, String> {
            self.0.open(aad, sealed)
        }
        fn sealing(&self) -> bool {
            false
        }
    }

    #[test]
    fn 只讀得懂_明文檔照舊讀出_不改存_不留暫存檔() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("n1.key");
        std::fs::write(&f, KEY).unwrap();
        let a = ReadOnly(Strict::default());
        assert_eq!(read_node_key(&f, "n1", Some(&a)).unwrap(), KEY);
        assert_eq!(std::fs::read(&f).unwrap(), KEY.as_bytes(), "檔案原封不動（裝回舊版照樣能用）");
        assert_eq!(a.0.seals.load(Ordering::SeqCst), 0, "沒有加密過");
        assert_eq!(files(d.path()), vec!["n1.key".to_string()]);
    }

    #[test]
    fn 只讀得懂_已加密的檔照樣解得開_換節點解不開() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("n1.key");
        let s = Strict::default();
        assert!(write_node_key(&f, "n1", KEY, Some(&s)).unwrap(), "先用會加密的寫一份（例如 0.2.21 或先打開開關的時候）");
        assert!(std::fs::read(&f).unwrap().starts_with(PREFIX));
        let a = ReadOnly(s);
        assert_eq!(read_node_key(&f, "n1", Some(&a)).unwrap(), KEY, "關掉開關後照樣讀得懂");
        let g = d.path().join("n2.key");
        std::fs::copy(&f, &g).unwrap();
        assert!(matches!(read_node_key(&g, "n2", Some(&a)), Err(ReadErr::Unseal(_))), "改名成別的節點就解不開");
    }

    #[test]
    fn 只讀得懂_寫新金鑰時回false_呼叫端寫明文() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("n1.key");
        let a = ReadOnly(Strict::default());
        assert_eq!(write_node_key(&f, "n1", KEY, Some(&a)), Ok(false));
        assert!(!f.exists(), "沒有寫任何東西，交給呼叫端照舊寫明文");
        assert_eq!(a.0.seals.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn 加密開關_預設不加密_環境變數1開0關_其他值照預設() {
        assert!(!SEAL_NODE_KEY_DEFAULT, "0.2.20 預設不加密（0.2.21 再翻）");
        assert_eq!(SEAL_NODE_KEY_ENV, "ASN_SEAL_NODE_KEY");
        assert!(seal_node_key_from(Some("1")));
        assert!(seal_node_key_from(Some(" 1 ")));
        assert!(!seal_node_key_from(Some("0")));
        for v in [None, Some(""), Some("yes"), Some("true"), Some("2")] {
            assert_eq!(seal_node_key_from(v), SEAL_NODE_KEY_DEFAULT, "{v:?}");
        }
        assert!(Strict::default().sealing(), "手機的金鑰庫照舊會加密（trait 預設）");
    }

    #[test]
    fn 電腦解不開時的說明_寫電腦_叫人重新登入() {
        if cfg!(target_os = "android") {
            return;
        }
        assert!(NODE_KEY_UNSEAL_MSG.contains("這台電腦"));
        assert!(NODE_KEY_UNSEAL_MSG.contains("重新登入"));
        assert!(!NODE_KEY_UNSEAL_MSG.contains("手機"));
    }

    #[cfg(windows)]
    #[test]
    fn windows_dpapi_加密讀回_綁節點_檔案裡沒有明文() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("w1.key");
        std::fs::write(&f, KEY).unwrap();
        let on = DpapiAead { sealing: true };
        assert_eq!(read_node_key(&f, "w1", Some(&on)).unwrap(), KEY, "舊的明文讀出");
        let raw = std::fs::read(&f).unwrap();
        assert!(raw.starts_with(PREFIX), "改存成加密");
        assert!(!raw.windows(KEY.len()).any(|w| w == KEY.as_bytes()), "檔案裡沒有明文");
        let off = DpapiAead { sealing: false };
        assert_eq!(read_node_key(&f, "w1", Some(&off)).unwrap(), KEY, "關掉開關照樣讀得懂");
        let g = d.path().join("w2.key");
        std::fs::copy(&f, &g).unwrap();
        assert!(matches!(read_node_key(&g, "w2", Some(&off)), Err(ReadErr::Unseal(_))), "entropy 綁節點：改名就解不開");
        assert_eq!(files(d.path()), vec!["w1.key".to_string(), "w2.key".to_string()], "沒有留暫存檔");
    }

    #[test]
    fn dpapi_entropy_不分大小寫_只動英文字母() {
        assert_eq!(dpapi_entropy(&node_key_aad("H")), dpapi_entropy(&node_key_aad("h")));
        assert_eq!(dpapi_entropy(&node_key_aad("t5-AB12cd34")), node_key_aad("t5-ab12cd34"));
        assert_ne!(dpapi_entropy(&node_key_aad("aa")), dpapi_entropy(&node_key_aad("bb")), "不同節點還是不同");
    }

    #[cfg(windows)]
    #[test]
    fn windows_dpapi_節點代號大小寫不同也解得開() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("Hx.key");
        let on = DpapiAead { sealing: true };
        assert!(write_node_key(&f, "Hx", KEY, Some(&on)).unwrap());
        assert_eq!(read_node_key(&f, "hX", Some(&DpapiAead { sealing: false })).unwrap(), KEY, "Windows 檔名不分大小寫，讀的人代號大小寫不同也要解得開");
    }

    #[cfg(windows)]
    #[test]
    fn windows_平台後端_預設只讀得懂() {
        // 不改環境變數（測試會並行）：沒設 ASN_SEAL_NODE_KEY 時照預設
        if std::env::var(SEAL_NODE_KEY_ENV).is_err() {
            let a = platform_aead().expect("Windows 有 DPAPI 後端");
            assert_eq!(a.sealing(), SEAL_NODE_KEY_DEFAULT);
        }
    }
}
