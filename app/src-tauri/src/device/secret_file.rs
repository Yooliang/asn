//! 手機上的節點金鑰（`<節點>.key`）與登入資料（`login.bin`）改用系統金鑰庫加密保存（0.2.17）。
//!
//! - 安卓建置拿到金鑰庫（[`platform_aead`]）；登入資料只在安卓走這裡。
//! - Windows 電腦版（0.2.20 起，desk-node-key-protect）拿到 DPAPI（目前使用者，entropy＝節點金鑰檔的 AAD），只用在節點金鑰：
//!   **預設加密**（[`SEAL_NODE_KEY_DEFAULT`]；環境變數 `ASN_SEAL_NODE_KEY=0` 可以關掉，已加密的檔照樣讀得懂、只是不再改存）。
//!   0.2.20 起的版本都讀得懂加密檔；裝回 0.2.19 以前的版本，舊版會把加密檔當金鑰、斷線要重新登入。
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

/// Windows 電腦版預設要不要把節點金鑰改存成加密（0.2.20 起讀得懂加密檔）
pub const SEAL_NODE_KEY_DEFAULT: bool = true;
/// 開關：`ASN_SEAL_NODE_KEY=1` 加密、`=0` 不加密（只讀得懂）；其他值或沒設照預設（加密）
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
/// 安卓＝金鑰庫那把；Windows＝DPAPI（預設加密，開關關掉時只解不加）；其他系統沒有（維持原樣）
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
        crate::private_fs::create_dir_all(p)?;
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
    // 只負責讀得懂（電腦版關掉開關時）：明文照舊讀出，不改存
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
/// Ok(false)＝這個系統沒有金鑰庫、或只讀得懂不加密（Linux、電腦版關掉開關時）：呼叫端照原本的寫法；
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
pub fn stored_node_key(relay_home: &Path, node: &str) -> String {
    let f = relay_home.join(format!("{node}.key"));
    let raw = std::fs::read(&f).unwrap();
    let aead = platform_aead();
    if aead.as_deref().is_some_and(|a| a.sealing()) {
        assert!(raw.starts_with(PREFIX), "預設加密：檔案是密文");
    }
    read_node_key(&f, node, aead.as_deref()).unwrap()
}

#[path = "secret_file/tests.rs"]
#[cfg(test)]
mod tests;
