//! 登入資料的存放：加解密（DPAPI／明文檔）、檔案儲存、預設儲存位置。
use super::*;

// ---------- 儲存層 ----------

/// 存在磁碟上的登入：只有更新憑證與 email（存取憑證不落地）
#[derive(Clone, PartialEq)]
pub struct StoredLogin {
    pub refresh_token: String,
    pub email: Option<String>,
}

pub trait TokenStore: Send + Sync {
    fn load(&self) -> Result<Option<StoredLogin>, String>;
    fn save(&self, login: &StoredLogin) -> Result<(), String>;
    fn clear(&self) -> Result<(), String>;
    fn locked(&self) -> bool {
        false
    }
    fn unlock(&self) -> Result<(), String> {
        Ok(())
    }
}

pub(crate) fn encode_login(l: &StoredLogin) -> Vec<u8> {
    serde_json::json!({ "refresh_token": l.refresh_token, "email": l.email }).to_string().into_bytes()
}

pub(crate) fn decode_login(b: &[u8]) -> Option<StoredLogin> {
    let v: serde_json::Value = serde_json::from_slice(b).ok()?;
    let rt = v.get("refresh_token")?.as_str()?.to_string();
    if rt.is_empty() {
        return None;
    }
    Some(StoredLogin { refresh_token: rt, email: v.get("email").and_then(|e| e.as_str()).map(String::from) })
}

/// 把明文包成只有本人讀得出的位元組（Windows＝DPAPI；其他系統沒有系統層加密，靠 0600 檔案權限）
pub trait Protector: Send + Sync {
    fn protect(&self, plain: &[u8]) -> Result<Vec<u8>, String>;
    fn unprotect(&self, sealed: &[u8]) -> Result<Vec<u8>, String>;
    /// 會把內容包起來（系統金鑰庫）：讀到舊的明文檔時要順手升級
    fn seals(&self) -> bool {
        false
    }
    /// 這段內容已經是這個保護層包過的（不是舊的明文）。預設看 Linux 金鑰庫的前綴
    fn wrapped(&self, sealed: &[u8]) -> bool {
        crate::keystore::is_sealed(sealed)
    }
    /// 解不開的原因是「包裝金鑰確定不在了」（只有手機金鑰庫會回 true）：呼叫端才可以重產一把新的
    fn key_lost(&self, _err: &str) -> bool {
        false
    }
    fn try_later(&self, _err: &str) -> bool {
        false
    }
    fn locked(&self, _kept: bool) -> bool {
        false
    }
    fn unlock(&self) -> Result<(), String> {
        Ok(())
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) const SAVE_FAIL_TEXT: &str = "這台電腦的 Windows 沒辦法保存登入資料。請用平常的方式登入 Windows 再開 ASN（不要用系統管理員或排程啟動）；如果最近被重設過 Windows 密碼，請先用舊密碼登入一次";

/// 寫進 ui.log 的一行：哪個動作失敗、系統回的錯誤碼（只有動作名與碼，沒有任何資料內容）
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn dpapi_err_line(op: &str, code: u32) -> String {
    format!("Windows {op}失敗 0x{code:08X}")
}

/// 機器資料夾（ui.log 所在）：加解密失敗的原因要留紀錄，這幾支函式拿不到 app handle，啟動時設定一次
#[cfg(windows)]
pub(super) static DPAPI_LOG_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

#[cfg(windows)]
pub fn set_dpapi_log_dir(dir: &Path) {
    let _ = DPAPI_LOG_DIR.set(dir.to_path_buf());
}

/// 同一組（動作、錯誤碼）這次啟動已經記過：登入檔一直解不開時，每次查登入狀態都會再解一次，不要讓 ui.log 一直重複同一行
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn dpapi_first_seen(seen: &std::sync::Mutex<std::collections::HashSet<(String, u32)>>, op: &str, code: u32) -> bool {
    seen.lock().unwrap_or_else(|e| e.into_inner()).insert((op.to_string(), code))
}

#[cfg(windows)]
pub(super) fn dpapi_log(op: &str, code: u32) {
    static SEEN: std::sync::LazyLock<std::sync::Mutex<std::collections::HashSet<(String, u32)>>> = std::sync::LazyLock::new(Default::default);
    if !dpapi_first_seen(&SEEN, op, code) {
        return;
    }
    let line = dpapi_err_line(op, code);
    elog!("[ASN] {line}");
    if let Some(dir) = DPAPI_LOG_DIR.get() {
        crate::auth_notice::append_line(dir, &format!("{} info [ASN] {line}", crate::quota_core::iso_secs(now_ms() as i64)));
    }
}

#[cfg(windows)]
pub struct Dpapi;

#[cfg(windows)]
pub(super) const DPAPI_ENTROPY: &[u8] = b"asn-login-v1";

/// Windows 的 DPAPI（目前使用者）：加密。`entropy` 綁用途（登入資料、某個節點的金鑰檔），換別的 entropy 就解不開
#[cfg(windows)]
pub(crate) fn dpapi_protect(plain: &[u8], entropy: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Security::Cryptography::CryptProtectData;
    // CRYPTPROTECT_UI_FORBIDDEN = 1
    dpapi_run(plain, entropy, "加密", SAVE_FAIL_TEXT, |input, ent, out| unsafe { CryptProtectData(input, std::ptr::null(), ent, std::ptr::null(), std::ptr::null(), 1, out) })
}

/// Windows 的 DPAPI（目前使用者）：解密，`entropy` 要和加密時相同
#[cfg(windows)]
pub(crate) fn dpapi_unprotect(sealed: &[u8], entropy: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Security::Cryptography::CryptUnprotectData;
    // 解密失敗不會上畫面（讀不開當作沒登入），文字照舊，只多記錯誤碼
    dpapi_run(sealed, entropy, "解密", "Windows 解密失敗（可能不是這個使用者存的）", |input, ent, out| unsafe { CryptUnprotectData(input, std::ptr::null_mut(), ent, std::ptr::null(), std::ptr::null(), 1, out) })
}

/// DPAPI 的輸入、entropy、輸出都是這種「長度加指標」的結構
#[cfg(windows)]
type DpapiBlob = windows_sys::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB;

/// 加密與解密共同的流程：把輸入與 entropy 包成 blob、呼叫 `call`（各自的 Windows 函式，成功回非 0）；
/// 失敗（回 0 或沒給輸出）就記下 `op` 與系統錯誤碼、回 `fail`；成功就把輸出複製出來
#[cfg(windows)]
fn dpapi_run(data: &[u8], entropy: &[u8], op: &str, fail: &str, call: impl FnOnce(&DpapiBlob, &DpapiBlob, &mut DpapiBlob) -> i32) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::GetLastError;
    let input = dpapi_blob(data);
    let ent = dpapi_blob(entropy);
    let mut out = DpapiBlob { cbData: 0, pbData: std::ptr::null_mut() };
    let ok = call(&input, &ent, &mut out);
    if ok == 0 || out.pbData.is_null() {
        dpapi_log(op, unsafe { GetLastError() });
        return Err(fail.to_string());
    }
    Ok(unsafe { dpapi_take_output(out) })
}

/// 把一段位元組包成 DPAPI 要的 blob：只借指標、不複製，呼叫 DPAPI 的期間 `b` 要一直活著（加解密都是唯讀使用，不會寫入）
#[cfg(windows)]
fn dpapi_blob(b: &[u8]) -> DpapiBlob {
    DpapiBlob { cbData: b.len() as u32, pbData: b.as_ptr() as *mut u8 }
}

/// 加密與解密共同的收尾：把系統配出來的輸出緩衝複製成 `Vec`，緩衝先清零（解密時裡面是解出來的明文）再還給系統。
/// 呼叫端要保證 `out` 是 `CryptProtectData`／`CryptUnprotectData` 剛成功回傳、`pbData` 不是空指標的輸出，而且交進來之後不再使用
#[cfg(windows)]
unsafe fn dpapi_take_output(out: DpapiBlob) -> Vec<u8> {
    let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
    std::ptr::write_bytes(out.pbData, 0, out.cbData as usize);
    windows_sys::Win32::Foundation::LocalFree(out.pbData as _);
    v
}

#[cfg(windows)]
impl Protector for Dpapi {
    fn protect(&self, plain: &[u8]) -> Result<Vec<u8>, String> {
        dpapi_protect(plain, DPAPI_ENTROPY)
    }
    fn unprotect(&self, sealed: &[u8]) -> Result<Vec<u8>, String> {
        dpapi_unprotect(sealed, DPAPI_ENTROPY)
    }
}

/// 非 Windows：不加密（沒有統一的系統金鑰庫可用），只靠檔案權限 0600
#[cfg_attr(any(windows, target_os = "android"), allow(dead_code))]
pub struct PlainFile;

impl Protector for PlainFile {
    fn protect(&self, plain: &[u8]) -> Result<Vec<u8>, String> {
        Ok(plain.to_vec())
    }
    fn unprotect(&self, sealed: &[u8]) -> Result<Vec<u8>, String> {
        Ok(sealed.to_vec())
    }
}

/// 資料夾裡的 login.bin；內容經 Protector 包過（手機改用 secret_file::SealedLoginStore）
#[cfg_attr(target_os = "android", allow(dead_code))]
pub struct FileStore<P: Protector> {
    pub path: PathBuf,
    pub prot: P,
}

impl<P: Protector> TokenStore for FileStore<P> {
    fn load(&self) -> Result<Option<StoredLogin>, String> {
        let sealed = match std::fs::read(&self.path) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("讀不到登入存檔：{e}")),
        };
        let login = match self.prot.unprotect(&sealed) {
            Ok(p) => decode_login(&p),
            Err(e) if self.prot.try_later(&e) => return Err(e),
            Err(_) => None,
        };
        if let Some(l) = &login {
            if self.prot.seals() && !self.prot.wrapped(&sealed) {
                if let Err(e) = self.save(l) {
                    elog!("[ASN] 登入存檔升級失敗（照舊可用）：{e}");
                }
            }
        }
        Ok(login)
    }
    fn save(&self, login: &StoredLogin) -> Result<(), String> {
        let sealed = self.prot.protect(&encode_login(login))?;
        if let Some(p) = self.path.parent() {
            std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        // 暫存檔建立時就是 0600、寫完再換名（和設備金鑰同一套，不是寫好才改權限）
        crate::private_fs::write_private(&self.path, &sealed).map_err(|e| e.to_string())
    }
    fn clear(&self) -> Result<(), String> {
        match std::fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("刪不掉登入存檔：{e}")),
        }
    }
    fn locked(&self) -> bool {
        self.prot.locked(std::fs::read(&self.path).is_ok_and(|b| self.prot.wrapped(&b)))
    }
    fn unlock(&self) -> Result<(), String> {
        self.prot.unlock()
    }
}

pub fn default_store(data_dir: &Path) -> Box<dyn TokenStore> {
    let path = crate::own_data::shared(data_dir).join("login.bin");
    #[cfg(windows)]
    {
        Box::new(FileStore { path, prot: Dpapi })
    }
    #[cfg(not(windows))]
    {
        // Linux：有系統金鑰庫（或用過）就用它包；完全沒有才只靠檔案權限（0.2.9）
        #[cfg(target_os = "linux")]
        if let Some(w) = crate::keystore::wrap_for(data_dir, crate::keystore::Purpose::AuthToken, "login.bin") {
            return Box::new(FileStore { path, prot: w });
        }
        // 手機：登入資料用系統金鑰庫加密（secret_file.rs）
        #[cfg(target_os = "android")]
        {
            Box::new(crate::secret_file::SealedLoginStore { path, aead: crate::android_keywrap::android_aead() })
        }
        #[cfg(not(target_os = "android"))]
        {
            Box::new(FileStore { path, prot: PlainFile })
        }
    }
}
