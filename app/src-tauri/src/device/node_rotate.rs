//! 手機換一把新的節點金鑰（0.2.17，只有安卓會跑；電腦版不換）。
//!
//! 為什麼換：手機的節點金鑰檔改存金鑰庫加密之後（secret_file.rs），舊的金鑰（可能曾以明文留在備份或舊檔裡）仍然有效。
//! 手機啟動後自己換一把新的，換完舊的就失效，加密保存才有意義。只做一次（`key_rotated` 記號），換成功後不再換。
//!
//! 流程（每一步都能被中斷，重啟後收斂）：
//! 1. 前提：安卓、節點金鑰檔已是加密的（`ak1:` 開頭）、沒有 `key_rotated` 記號。
//! 2. 產生新金鑰（格式與長度同後台發的：32 位元組的 base64url），加密寫成 `<節點>.key.new`，再寫 `rotation.json`
//!    （換鑰編號、新金鑰的雜湊、已試次數、下次時間；**沒有任何金鑰內容**）。順序固定：先 `.new`、後 `rotation.json`。
//! 3. 用**舊**金鑰呼叫 `node_rotate_key`（帶新雜湊與換鑰編號；後台冪等，同一個編號重送回成功）。
//! 4. 成功：加鎖把 `.key.new` 原子換名蓋過 `<節點>.key`，寫 `key_rotated` 記號，刪 `rotation.json`，
//!    再通知執行中的收發室客戶端換上新金鑰（`Relay::set_key`，不必重啟；之後的請求就帶新的）。
//! 5. 失敗：照舊用舊金鑰；排重試：第 1、2、3 次失敗後分別等 1 分鐘、5 分鐘、30 分鐘（之後每 6 小時）；
//!    24 小時內最多試 3 次，用完就停到視窗結束（後台說太頻繁也是停 24 小時）；下次開 App 再繼續（開 App 那次不等排程）。
//! 6. 啟動時的收斂：
//!    - 有 `.key.new`＋`rotation.json`：照第 3 步重試。舊金鑰被拒（401，例如後台其實已換好、舊金鑰的寬限過了）→ 改用 `.key.new`
//!      打一次輕量的認證呼叫：通過就等於換好了，走第 4 步；兩把都被拒才算壞了，走原本的重新登入／重新配對。
//!    - 只有 `rotation.json`、沒有 `.key.new`：換名已經做完，補寫記號、刪 `rotation.json`。
//!    - 只有 `.key.new`、沒有 `rotation.json`：後台還沒被呼叫過，刪掉重來。
//!
//! 紀錄只有「換節點金鑰：開始／完成／稍後重試」；金鑰與雜湊都不進 log。
#![cfg_attr(not(target_os = "android"), allow(dead_code))]
use crate::android_keywrap::{Aead, PREFIX};
use crate::hex_lower::sha256_hex;
use crate::secret_file::{self, node_key_aad};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::future::Future;
use std::path::{Path, PathBuf};

/// 換完的記號檔（有它就不再換）
pub const MARKER: &str = "key_rotated";
/// 進行中的換鑰狀態（不含金鑰）
pub const STATE_FILE: &str = "rotation.json";
/// 第 1、2、3 次失敗後的等待（毫秒）：1 分鐘、5 分鐘、30 分鐘
pub const DELAYS_MS: [u64; 3] = [60_000, 300_000, 1_800_000];
/// 之後每次失敗的等待：6 小時
pub const LONG_DELAY_MS: u64 = 6 * 3_600_000;
/// 24 小時內最多試幾次
pub const MAX_ATTEMPTS: u32 = 3;
/// 計次的視窗：24 小時
pub const WINDOW_MS: u64 = 24 * 3_600_000;

/// 一次後台呼叫的結果（只分這幾種）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallOutcome {
    Ok,
    /// 401：這把金鑰後台不認
    Unauthorized,
    /// 429：後台說換太頻繁
    RateLimited,
    /// 連線失敗、逾時、其他錯誤
    Failed,
}

/// 這一輪做完的結果
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// 不需要或不該換（原因見 [`Skip`]）
    Skipped(Skip),
    /// 換好了
    Done,
    /// 這次沒成功，到這個時間（毫秒）再試
    Retry(u64),
    /// 次數用完（或後台說太頻繁），不再試
    Paused,
    /// 舊金鑰、新金鑰都被後台拒絕：走原本的重新登入／重新配對
    NeedRelogin,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Skip {
    NotAndroid,
    NoKeystore,
    AlreadyDone,
    KeyMissing,
    NotSealed,
}

/// 換鑰要用到的外部東西（時間、亂數、加密、後台呼叫、通知客戶端）；正式版是 [`Live`]，測試換假的
pub trait Deps: Sync {
    fn is_android(&self) -> bool;
    fn now_ms(&self) -> u64;
    /// 新的節點金鑰（和後台發的同一種：32 位元組亂數的 base64url）
    fn new_key(&self) -> String;
    /// 新的換鑰編號（UUID）
    fn new_rotation_id(&self) -> String;
    fn aead(&self) -> Option<&dyn Aead>;
    /// 用 `key` 呼叫 node_rotate_key
    fn call_rotate(&self, key: &str, rotation_id: &str, new_hash: &str) -> impl Future<Output = CallOutcome> + Send;
    /// 用 `key` 打一次輕量的認證呼叫（通過＝Ok、被拒＝Unauthorized）
    fn call_probe(&self, key: &str) -> impl Future<Output = CallOutcome> + Send;
    fn sleep(&self, ms: u64) -> impl Future<Output = ()> + Send;
    /// 通知執行中的客戶端：之後請用這把新金鑰
    fn adopt(&self, new_key: &str);
}

/// 金鑰的雜湊（後台存的就是這個：金鑰字串的 SHA-256，小寫十六進位）
pub fn key_hash(key: &str) -> String {
    sha256_hex(key.as_bytes())
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct RotationState {
    pub rotation_id: String,
    pub new_hash: String,
    pub attempts: u32,
    /// 計次視窗的起點（毫秒）
    pub window_start: u64,
    pub next_at: u64,
}

struct Paths {
    key: PathBuf,
    new_key: PathBuf,
    state: PathBuf,
    marker: PathBuf,
}

fn paths(dir: &Path, node: &str) -> Paths {
    Paths {
        key: secret_file::node_key_path(dir, node),
        new_key: dir.join(format!("{node}.key.new")),
        state: dir.join(STATE_FILE),
        marker: dir.join(MARKER),
    }
}

/// 第 `failures` 次失敗後的等待（failures 從 1 起算）
pub fn delay_after(failures: u32) -> u64 {
    match failures {
        0 => 0,
        n if (n as usize) <= DELAYS_MS.len() => DELAYS_MS[n as usize - 1],
        _ => LONG_DELAY_MS,
    }
}

fn read_state(p: &Path) -> Option<RotationState> {
    serde_json::from_slice(&std::fs::read(p).ok()?).ok()
}

fn write_state(p: &Path, st: &RotationState) -> Result<(), String> {
    let text = serde_json::to_vec(st).map_err(|e| e.to_string())?;
    crate::private_fs::write_private(p, &text).map_err(|e| format!("寫不了換鑰狀態：{e}"))
}

/// 檔案開頭是不是加密前綴（只看開頭，不讀內容）
fn is_sealed_file(p: &Path) -> Option<bool> {
    use std::io::Read;
    let mut f = std::fs::File::open(p).ok()?;
    let mut buf = vec![0u8; PREFIX.len()];
    let n = f.read(&mut buf).ok()?;
    Some(n == PREFIX.len() && buf == PREFIX)
}

/// 跑到結束（含排程等待）：每一輪 [`run_once`]，要重試就睡到時間再來；其餘結果就收工
pub async fn run<D: Deps>(d: &D, dir: &Path, node: &str) -> Outcome {
    loop {
        let out = run_once(d, dir, node).await;
        match out {
            Outcome::Retry(at) => {
                elog!("換節點金鑰：稍後重試");
                d.sleep(at.saturating_sub(d.now_ms())).await;
            }
            Outcome::Done => {
                elog!("換節點金鑰：完成");
                return out;
            }
            _ => return out,
        }
    }
}

/// 做一輪（一次後台呼叫為限）。不睡、不重複
pub async fn run_once<D: Deps>(d: &D, dir: &Path, node: &str) -> Outcome {
    if !d.is_android() {
        return Outcome::Skipped(Skip::NotAndroid);
    }
    let Some(aead) = d.aead() else { return Outcome::Skipped(Skip::NoKeystore) };
    let p = paths(dir, node);
    if p.marker.exists() {
        return Outcome::Skipped(Skip::AlreadyDone);
    }
    match is_sealed_file(&p.key) {
        None => return Outcome::Skipped(Skip::KeyMissing),
        Some(false) => return Outcome::Skipped(Skip::NotSealed),
        Some(true) => {}
    }
    let now = d.now_ms();
    let state = match (read_state(&p.state), p.new_key.exists()) {
        (Some(st), true) => st,
        (Some(_), false) => {
            // 換名已經做完（先換名、才刪狀態）：補完收尾
            return match finish_marker(&p) {
                Ok(()) => Outcome::Done,
                Err(_) => Outcome::Retry(now + delay_after(1)),
            };
        }
        (None, leftover_new) => {
            if leftover_new {
                // 狀態檔是在呼叫後台之前寫的：沒有狀態檔＝後台還沒被呼叫過，這把可以丟
                let _ = std::fs::remove_file(&p.new_key);
            }
            match start_fresh(d, &p, node, aead, now) {
                Ok(st) => st,
                Err(_) => return Outcome::Retry(now + delay_after(1)),
            }
        }
    };
    attempt(d, &p, node, aead, state, now).await
}

/// 產生新金鑰、加密寫 `.key.new`、再寫狀態檔（順序不可對調）
fn start_fresh<D: Deps>(d: &D, p: &Paths, node: &str, aead: &dyn Aead, now: u64) -> Result<RotationState, String> {
    let key = d.new_key();
    {
        let _g = secret_file::lock();
        secret_file::write_sealed(&p.new_key, &node_key_aad(node), key.as_bytes(), aead)?;
    }
    let st = RotationState { rotation_id: d.new_rotation_id(), new_hash: key_hash(&key), attempts: 0, window_start: now, next_at: now };
    if let Err(e) = write_state(&p.state, &st) {
        let _ = std::fs::remove_file(&p.new_key);
        return Err(e);
    }
    Ok(st)
}

fn read_sealed_key(path: &Path, node: &str, aead: &dyn Aead) -> Option<String> {
    let k = secret_file::read_node_key(path, node, Some(aead)).ok()?;
    Some(k.trim().to_string()).filter(|s| !s.is_empty())
}

async fn attempt<D: Deps>(d: &D, p: &Paths, node: &str, aead: &dyn Aead, state: RotationState, now: u64) -> Outcome {
    // 計次視窗過了就重新計
    let state = if now.saturating_sub(state.window_start) >= WINDOW_MS {
        RotationState { attempts: 0, window_start: now, ..state }
    } else {
        state
    };
    // 次數用完：不再打換鑰，只用 .key.new 看一眼（後台可能其實已經換好、只是回應沒收到）
    if state.attempts >= MAX_ATTEMPTS {
        return match probe_new(d, p, node, aead).await {
            Some(true) => complete(d, p, node, aead),
            _ => Outcome::Paused,
        };
    }
    elog!("換節點金鑰：開始");
    // 先記下這次嘗試再呼叫（呼叫到一半被殺掉也算一次）
    let tried = RotationState { attempts: state.attempts + 1, next_at: now + delay_after(state.attempts + 1), ..state };
    if write_state(&p.state, &tried).is_err() {
        return Outcome::Retry(now + delay_after(tried.attempts));
    }
    let Some(old) = read_sealed_key(&p.key, node, aead) else {
        // 舊金鑰讀不出來（金鑰庫的包裝金鑰不見）：沒辦法用舊金鑰換，走重新登入／重新配對
        return Outcome::NeedRelogin;
    };
    let res = d.call_rotate(&old, &tried.rotation_id, &tried.new_hash).await;
    match res {
        CallOutcome::Ok => complete(d, p, node, aead),
        CallOutcome::Unauthorized => match probe_new(d, p, node, aead).await {
            Some(true) => complete(d, p, node, aead),
            Some(false) => Outcome::NeedRelogin,
            None => after_failure(&tried),
        },
        CallOutcome::RateLimited => {
            let paused = RotationState { attempts: MAX_ATTEMPTS, next_at: tried.window_start + WINDOW_MS, ..tried };
            let _ = write_state(&p.state, &paused);
            Outcome::Paused
        }
        CallOutcome::Failed => after_failure(&tried),
    }
}

/// 失敗後：第 3 次（用完次數）就停；其餘排下一次
fn after_failure(tried: &RotationState) -> Outcome {
    if tried.attempts >= MAX_ATTEMPTS {
        Outcome::Paused
    } else {
        Outcome::Retry(tried.next_at)
    }
}

/// 用 `.key.new` 打認證呼叫：Some(true)＝通過、Some(false)＝被拒、None＝沒辦法判斷（連線失敗、讀不出新金鑰）
async fn probe_new<D: Deps>(d: &D, p: &Paths, node: &str, aead: &dyn Aead) -> Option<bool> {
    let key = read_sealed_key(&p.new_key, node, aead)?;
    match d.call_probe(&key).await {
        CallOutcome::Ok => Some(true),
        CallOutcome::Unauthorized => Some(false),
        _ => None,
    }
}

/// 後台已經換好：把新金鑰換名蓋過舊的，寫記號、刪狀態，最後通知客戶端
fn complete<D: Deps>(d: &D, p: &Paths, node: &str, aead: &dyn Aead) -> Outcome {
    // 先確認新金鑰讀得出來（換名之後才發現讀不出來就來不及了）
    let Some(new_key) = read_sealed_key(&p.new_key, node, aead) else { return Outcome::NeedRelogin };
    {
        let _g = secret_file::lock();
        if std::fs::rename(&p.new_key, &p.key).is_err() {
            return Outcome::Retry(d.now_ms() + delay_after(1));
        }
        secret_file::sync_parent(&p.key);
        secret_file::forget_held(&p.key);   // 換成新金鑰了：記憶體裡這個檔的舊副本不能再被讀到
    }
    // 換名之後的收尾失敗也不要緊：重啟時「只有狀態檔、沒有 .key.new」會補完
    let _ = finish_marker(p);
    d.adopt(&new_key);
    Outcome::Done
}

/// 收尾：先寫記號、再刪狀態檔（反過來的話，中間被中斷會再換一次）
fn finish_marker(p: &Paths) -> Result<(), String> {
    crate::private_fs::write_private(&p.marker, b"1").map_err(|e| format!("寫不了換鑰記號：{e}"))?;
    let _ = std::fs::remove_file(&p.state);
    Ok(())
}

// ---------- 正式版 ----------

/// 手機上的正式依賴：金鑰庫、系統亂數與時鐘、收發室客戶端
pub struct Live {
    relay: std::sync::Arc<crate::relay::Relay>,
    aead: Option<Box<dyn Aead>>,
}

impl Live {
    pub fn new(relay: std::sync::Arc<crate::relay::Relay>) -> Live {
        Live { relay, aead: secret_file::platform_aead() }
    }
}

impl Deps for Live {
    fn is_android(&self) -> bool {
        cfg!(target_os = "android")
    }
    fn now_ms(&self) -> u64 {
        crate::heartbeat::now_ms()
    }
    fn new_key(&self) -> String {
        use base64::Engine;
        let mut b = [0u8; 32];
        getrandom::fill(&mut b).expect("系統亂數不可用");
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
    }
    fn new_rotation_id(&self) -> String {
        crate::relay::new_client_id()
    }
    fn aead(&self) -> Option<&dyn Aead> {
        self.aead.as_deref()
    }
    async fn call_rotate(&self, key: &str, rotation_id: &str, new_hash: &str) -> CallOutcome {
        let body = json!({ "new_hash": new_hash, "rotation_id": rotation_id });
        outcome_of(self.relay.call_with_key(key, "node_rotate_key", Some(body)).await)
    }
    async fn call_probe(&self, key: &str) -> CallOutcome {
        outcome_of(self.relay.call_with_key(key, "whoami", None).await)
    }
    async fn sleep(&self, ms: u64) {
        tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
    }
    fn adopt(&self, new_key: &str) {
        self.relay.set_key(new_key.to_string());
    }
}

fn outcome_of(r: Result<(u16, Value), String>) -> CallOutcome {
    match r {
        Ok((200..=299, _)) => CallOutcome::Ok,
        Ok((s, v)) if crate::relay::key_tenant_inactive(s, &v) => CallOutcome::Failed,
        Ok((401, _)) => CallOutcome::Unauthorized,
        Ok((429, _)) => CallOutcome::RateLimited,
        _ => CallOutcome::Failed,
    }
}

/// 手機啟動後在背景呼叫一次（lib.rs 只在安卓建置裡呼叫；電腦版連這個函式都不會被叫到，這裡也自己擋一次）
pub async fn run_live(relay: std::sync::Arc<crate::relay::Relay>, dir: PathBuf, node: String) {
    let live = Live::new(relay);
    let _ = run(&live, &dir, &node).await;
}

#[path = "node_rotate/tests.rs"]
#[cfg(test)]
mod tests;
