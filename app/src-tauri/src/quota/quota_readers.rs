//! - Grok：讀 `~/.grok/auth.json` 的 key 查用量。只讀不換新；被拒就標「要重新登入」，auth.json 沒變之前不再打。
//! - MiniMax：key 由使用者在設定頁輸入，放 Windows 憑證管理員；不寫檔案、不放環境變數，存好後讀不回畫面。HTTP 永遠 200，要看 `base_resp`。
//! - 每 10 分鐘最多讀一次，失敗退避；缺值就不送那個窗，不補 0。
//!
//! 紅線：不碰 `~/.claude`；金鑰、權杖與對方回應內容不進 log，也不進回報，回報只有 email 與數字。
use crate::claude_accounts::normalize_email;
use crate::quota_core::iso_secs;
use crate::settings::QuotaReadersDoc;
use crate::nowin::NoWindow;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const FILE: &str = "quota-readers.json";
const READ_EVERY_MS: i64 = 10 * 60_000;
const BACKOFF_MAX_MS: i64 = 6 * 60 * 60_000;
/// 讀到的數字放太久就不送，不把過時的當成現在的
const KEEP_MS: i64 = 60 * 60_000;
const HTTP_TIMEOUT_SECS: u64 = 20;
const AGY_TIMEOUT_SECS: u64 = 30;
/// 空記憶體低於這個就不開 agy（跟其他會開程序的背景工作同一條線，見 launch/screen_watch.rs 的 PAUSE_BELOW_BYTES）
const AGY_PAUSE_BELOW_BYTES: u64 = 3 * 1024 * 1024 * 1024;
/// MiniMax 帳號最多幾個（回報總筆數有上限）
pub const MAX_MINIMAX: usize = 2;
const GROK_URL: &str = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
const MINIMAX_URL: &str = "https://api.minimax.io/v1/token_plan/remains";
const AGY_GROUP: &str = "Gemini Models";

#[cfg(windows)]
pub mod cred {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::Security::Credentials::{CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC};

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// 測試版的假後端：記憶體裡每個執行緒各一份，測試完全不碰真的憑證管理員
    /// （#2200：憑證管理員是整台機器共用，多行程並行時會弄丟項目，而且開發機上放著真的金鑰）
    #[cfg(test)]
    pub(super) mod fake {
        use std::cell::RefCell;
        use std::collections::HashMap;
        thread_local! {
            pub static STORE: RefCell<HashMap<String, Vec<u8>>> = RefCell::new(HashMap::new());
        }
        pub fn guard(target: &str) {
            assert!(target.starts_with("ASN-TEST/"), "測試碰到非測試前綴的憑證名稱：{target}");
        }
    }

    pub fn read(target: &str) -> Option<String> {
        #[cfg(test)]
        {
            fake::guard(target);
            return fake::STORE.with(|m| m.borrow().get(target).cloned()).and_then(|b| String::from_utf8(b).ok()).filter(|s| !s.is_empty());
        }
        #[cfg(not(test))]
        read_real(target)
    }

    #[cfg(not(test))]
    fn read_real(target: &str) -> Option<String> {
        let name = wide(target);
        let mut p: *mut CREDENTIALW = std::ptr::null_mut();
        // SAFETY: name 以 0 結尾且活到呼叫結束；p 成功時由系統配置，下面讀完就 CredFree。
        unsafe {
            if CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut p) == 0 || p.is_null() {
                return None;
            }
            let c = &*p;
            // 空的憑證 CredentialBlob 可能是 null，不能拿去建 slice
            let bytes = if c.CredentialBlob.is_null() || c.CredentialBlobSize == 0 { vec![] } else { std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize).to_vec() };
            CredFree(p as *const _);
            String::from_utf8(bytes).ok().filter(|s| !s.is_empty())
        }
    }

    pub fn write(target: &str, secret: &str) -> Result<(), String> {
        #[cfg(test)]
        {
            fake::guard(target);
            fake::STORE.with(|m| m.borrow_mut().insert(target.to_string(), secret.as_bytes().to_vec()));
            return Ok(());
        }
        #[cfg(not(test))]
        write_real(target, secret)
    }

    #[cfg(not(test))]
    fn write_real(target: &str, secret: &str) -> Result<(), String> {
        let mut name = wide(target);
        let mut blob = secret.as_bytes().to_vec();
        let c = CREDENTIALW {
            Flags: 0,
            Type: CRED_TYPE_GENERIC,
            TargetName: name.as_mut_ptr(),
            Comment: std::ptr::null_mut(),
            LastWritten: FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 },
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            AttributeCount: 0,
            Attributes: std::ptr::null_mut(),
            TargetAlias: std::ptr::null_mut(),
            UserName: std::ptr::null_mut(),
        };
        // SAFETY: c 指向的緩衝區都活到呼叫結束，系統會自己複製一份。
        if unsafe { CredWriteW(&c, 0) } == 0 {
            return Err("無法存入憑證管理員".into());
        }
        Ok(())
    }

    pub fn delete(target: &str) {
        #[cfg(test)]
        {
            fake::guard(target);
            fake::STORE.with(|m| m.borrow_mut().remove(target));
            return;
        }
        #[cfg(not(test))]
        delete_real(target)
    }

    #[cfg(not(test))]
    fn delete_real(target: &str) {
        let name = wide(target);
        // SAFETY: name 以 0 結尾且活到呼叫結束；沒有這筆時只是回傳失敗。
        unsafe { CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) };
    }
}

#[path = "quota_readers/tests.rs"]
#[cfg(test)]
mod tests;
#[path = "quota_readers/agy_tests.rs"]
#[cfg(test)]
mod agy_tests;
#[path = "quota_readers/default_on_tests.rs"]
#[cfg(test)]
mod default_on_tests;
#[path = "../vendors/muse/quota_tests.rs"]
#[cfg(test)]
mod muse_tests;

#[path = "quota_readers/settings.rs"]
mod settings;
#[path = "quota_readers/parse.rs"]
mod parse;
#[path = "quota_readers/store.rs"]
mod store;
#[path = "quota_readers/readers.rs"]
mod readers;
#[path = "quota_readers/creds.rs"]
mod creds;
#[path = "quota_readers/run.rs"]
mod run;
#[path = "quota_readers/agy.rs"]
mod agy;
#[path = "../vendors/muse/quota.rs"]
mod muse;
pub use self::muse::Muse;
pub use self::agy::{note_agy_reply, note_agy_roster};
use self::agy::{agy_log_path, agy_watch, read_agy_with, terminal_read_since, AgyWatch};
#[cfg(test)]
use self::agy::{judge_agy, log_emails, signed_out, usable_partner};
#[allow(unused_imports)]
#[cfg(not(test))]
use self::creds::{cred_target};
#[allow(unused_imports)]
#[cfg(not(windows))]
use self::creds::{delete_minimax_key, minimax_key, store_minimax_key};
#[allow(unused_imports)]
#[cfg(test)]
use self::creds::{CRED_TEST_PREFIX, cred_target};
#[allow(unused_imports)]
#[cfg(windows)]
use self::creds::{delete_minimax_key, minimax_key, store_minimax_key};
#[allow(unused_imports)]
#[cfg_attr(not(windows), allow(dead_code))]
use self::creds::{CRED_PREFIX};
#[allow(unused_imports)]
pub use self::parse::{agy_statusline, grok_login, parse_grok, parse_minimax};
#[allow(unused_imports)]
pub(crate) use self::parse::{grok_reset_shape, iso_or_none, iso_shape, parse_iso_flex, window};
#[allow(unused_imports)]
use self::readers::{agy_paused, modified_ms, read_agy, read_grok, read_minimax, run_with_timeout, Cut};
#[allow(unused_imports)]
#[cfg(not(windows))]
use self::readers::{kill_tree};
#[allow(unused_imports)]
#[cfg(windows)]
use self::readers::{kill_tree};
#[allow(unused_imports)]
pub(crate) use self::readers::{client, get_json};
#[allow(unused_imports)]
use self::run::{AgyEnv, Gates, note, note_minimax, tick};
#[allow(unused_imports)]
pub use self::run::{run_loop};
#[allow(unused_imports)]
use self::settings::{CHANGES, changed, clean_key, dir_of, from_doc, update_settings, view_with};
#[allow(unused_imports)]
pub use self::settings::{Settings, add_minimax, load_settings, remove_minimax, set_source, view};
#[allow(unused_imports)]
#[cfg(test)]
pub use self::settings::{settings_path};
#[allow(unused_imports)]
use self::store::{FAILURES, STORE, plain_other, set_failure, store};
#[allow(unused_imports)]
pub use self::store::{Failure, Gate, ReaderExtras, Source, Store, report_extras};

