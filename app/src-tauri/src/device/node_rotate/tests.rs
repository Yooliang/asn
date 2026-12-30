use super::*;
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;

/// 假的金鑰庫：AAD 的雜湊綁在密文前面；密文不含明文（XOR）
struct Fake;
impl Aead for Fake {
    fn seal(&self, aad: &[u8], plain: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = Sha256::digest(aad)[..8].to_vec();
        out.extend(plain.iter().map(|b| b ^ 0x5a));
        Ok(out)
    }
    fn open(&self, aad: &[u8], sealed: &[u8]) -> Result<Vec<u8>, String> {
        if sealed.len() < 8 || sealed[..8] != Sha256::digest(aad)[..8] {
            return Err("解不開".into());
        }
        Ok(sealed[8..].iter().map(|b| b ^ 0x5a).collect())
    }
}

const NODE: &str = "ph-test01";
const OLD: &str = "OLD-KEY-plaintext_value-0123456789abcdefghij";

/// 假的後台＋假的時鐘：照真後台的規則（現用／寬限中的舊雜湊都認、冪等、用新金鑰成功一次就清掉舊的、換鑰次數上限）
struct Sim {
    android: bool,
    now: AtomicU64,
    seq: AtomicUsize,
    cur: Mutex<String>,
    prev: Mutex<Option<String>>,
    rid: Mutex<Option<String>>,
    rotations: AtomicUsize,
    net_down: AtomicBool,
    /// 後台做了、但回應沒收到
    lose_response: AtomicBool,
    server_rate_limited: AtomicBool,
    rotate_calls: AtomicUsize,
    probe_calls: AtomicUsize,
    adopted: Mutex<Vec<String>>,
    sleeps: Mutex<Vec<u64>>,
    keys_seen_in_calls: Mutex<Vec<String>>,
}
impl Sim {
    fn new() -> Sim {
        Sim {
            android: true,
            now: AtomicU64::new(1_000_000),
            seq: AtomicUsize::new(0),
            cur: Mutex::new(key_hash(OLD)),
            prev: Mutex::new(None),
            rid: Mutex::new(None),
            rotations: AtomicUsize::new(0),
            net_down: AtomicBool::new(false),
            lose_response: AtomicBool::new(false),
            server_rate_limited: AtomicBool::new(false),
            rotate_calls: AtomicUsize::new(0),
            probe_calls: AtomicUsize::new(0),
            adopted: Mutex::new(vec![]),
            sleeps: Mutex::new(vec![]),
            keys_seen_in_calls: Mutex::new(vec![]),
        }
    }
    /// 認證：現用的雜湊→過；寬限中的舊雜湊→過；用現用的成功就清掉舊的
    fn auth(&self, key: &str) -> bool {
        let h = key_hash(key);
        if *self.cur.lock().unwrap() == h {
            *self.prev.lock().unwrap() = None;
            return true;
        }
        self.prev.lock().unwrap().as_deref() == Some(h.as_str())
    }
    /// 寬限過了
    fn expire_grace(&self) {
        *self.prev.lock().unwrap() = None;
    }
    fn advance(&self, ms: u64) {
        self.now.fetch_add(ms, Ordering::SeqCst);
    }
}
impl Deps for Sim {
    fn is_android(&self) -> bool {
        self.android
    }
    fn now_ms(&self) -> u64 {
        self.now.load(Ordering::SeqCst)
    }
    fn new_key(&self) -> String {
        format!("NEW-KEY-plaintext_value-{:02}-abcdefghijklmnopqrstuvwxyz", self.seq.fetch_add(1, Ordering::SeqCst))
    }
    fn new_rotation_id(&self) -> String {
        format!("00000000-0000-4000-8000-{:012}", self.seq.fetch_add(1, Ordering::SeqCst))
    }
    fn aead(&self) -> Option<&dyn Aead> {
        Some(&Fake)
    }
    async fn call_rotate(&self, key: &str, rotation_id: &str, new_hash: &str) -> CallOutcome {
        self.rotate_calls.fetch_add(1, Ordering::SeqCst);
        self.keys_seen_in_calls.lock().unwrap().push(key.to_string());
        if self.net_down.load(Ordering::SeqCst) {
            return CallOutcome::Failed;
        }
        if !self.auth(key) {
            return CallOutcome::Unauthorized;
        }
        // 冪等：同一次換鑰重送
        let same = self.rid.lock().unwrap().as_deref() == Some(rotation_id) && *self.cur.lock().unwrap() == new_hash;
        if !same {
            if self.server_rate_limited.load(Ordering::SeqCst) || self.rotations.load(Ordering::SeqCst) >= 3 {
                return CallOutcome::RateLimited;
            }
            let old = std::mem::replace(&mut *self.cur.lock().unwrap(), new_hash.to_string());
            *self.prev.lock().unwrap() = Some(old);
            *self.rid.lock().unwrap() = Some(rotation_id.to_string());
            self.rotations.fetch_add(1, Ordering::SeqCst);
        }
        if self.lose_response.load(Ordering::SeqCst) {
            return CallOutcome::Failed;
        }
        CallOutcome::Ok
    }
    async fn call_probe(&self, key: &str) -> CallOutcome {
        self.probe_calls.fetch_add(1, Ordering::SeqCst);
        self.keys_seen_in_calls.lock().unwrap().push(key.to_string());
        if self.net_down.load(Ordering::SeqCst) {
            return CallOutcome::Failed;
        }
        if self.auth(key) {
            CallOutcome::Ok
        } else {
            CallOutcome::Unauthorized
        }
    }
    async fn sleep(&self, ms: u64) {
        self.sleeps.lock().unwrap().push(ms);
        self.advance(ms);
    }
    fn adopt(&self, new_key: &str) {
        self.adopted.lock().unwrap().push(new_key.to_string());
    }
}

/// 一台已加密存好舊金鑰的手機
fn phone() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    assert!(secret_file::write_node_key(&d.path().join(format!("{NODE}.key")), NODE, OLD, Some(&Fake)).unwrap());
    d
}
fn key_file(d: &Path) -> String {
    secret_file::read_node_key(&d.join(format!("{NODE}.key")), NODE, Some(&Fake)).unwrap()
}
fn names(d: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(d).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
    v.sort();
    v
}
fn sorted(mut v: Vec<String>) -> Vec<String> {
    v.sort();
    v
}
fn cur_is(s: &Sim, key: &str) -> bool {
    *s.cur.lock().unwrap() == key_hash(key)
}
/// 每個檔案都不含任何金鑰明文
fn no_plaintext(d: &Path) {
    for n in names(d) {
        let b = std::fs::read(d.join(&n)).unwrap();
        let t = String::from_utf8_lossy(&b);
        assert!(!t.contains("plaintext_value"), "{n} 含有金鑰明文");
    }
}
fn st_file(d: &Path) -> RotationState {
    read_state(&d.join(STATE_FILE)).unwrap()
}

#[tokio::test]
async fn 一帆風順_換好_新金鑰接手_舊的失效_留記號_沒有殘檔() {
    let d = phone();
    let s = Sim::new();
    assert_eq!(run(&s, d.path(), NODE).await, Outcome::Done);
    let k = key_file(d.path());
    assert!(k.starts_with("NEW-KEY"), "金鑰檔換成新的");
    assert!(cur_is(&s, &k) && !cur_is(&s, OLD));
    assert_eq!(s.adopted.lock().unwrap().as_slice(), [k.clone()], "客戶端換上新金鑰");
    assert_eq!(names(d.path()), sorted(vec![format!("{NODE}.key"), MARKER.to_string()]));
    assert!(s.auth(&k), "新金鑰後台認");
    assert!(!s.auth(OLD), "用過新金鑰後舊的失效");
    no_plaintext(d.path());
    // 之後不再換
    assert_eq!(run_once(&s, d.path(), NODE).await, Outcome::Skipped(Skip::AlreadyDone));
    assert_eq!(s.rotate_calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn 換好新金鑰後_記憶體裡這個檔的舊副本清掉() {
    let d = phone();
    let kf = d.path().join(format!("{NODE}.key"));
    secret_file::held_put(&kf, OLD.as_bytes());
    assert_eq!(run(&Sim::new(), d.path(), NODE).await, Outcome::Done);
    assert!(secret_file::held_get(&kf).is_none(), "換名之後不能再讀到舊的");
}

#[test]
fn 新金鑰格式_和後台發的一樣_三十二位元組_base64url() {
    // 正式版的產生方式
    use base64::Engine;
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).unwrap();
    let k = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b);
    assert_eq!(k.len(), 43);
    assert!(k.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'));
    let h = key_hash(&k);
    assert_eq!(h.len(), 64);
    assert!(h.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)), "小寫十六進位");
    assert_eq!(key_hash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
}

#[tokio::test]
async fn 電腦版不換_沒有加密的金鑰檔不換_有記號不換_沒有金鑰檔不換() {
    let d = phone();
    let mut s = Sim::new();
    s.android = false;
    assert_eq!(run_once(&s, d.path(), NODE).await, Outcome::Skipped(Skip::NotAndroid));
    assert_eq!(names(d.path()), vec![format!("{NODE}.key")], "什麼都沒寫");
    assert_eq!(s.rotate_calls.load(Ordering::SeqCst) + s.probe_calls.load(Ordering::SeqCst), 0);

    let d2 = tempfile::tempdir().unwrap();
    std::fs::write(d2.path().join(format!("{NODE}.key")), OLD).unwrap();
    let s2 = Sim::new();
    assert_eq!(run_once(&s2, d2.path(), NODE).await, Outcome::Skipped(Skip::NotSealed));
    assert_eq!(names(d2.path()), vec![format!("{NODE}.key")]);

    let d3 = tempfile::tempdir().unwrap();
    assert_eq!(run_once(&s2, d3.path(), NODE).await, Outcome::Skipped(Skip::KeyMissing));

    let d4 = phone();
    std::fs::write(d4.path().join(MARKER), "1").unwrap();
    assert_eq!(run_once(&s2, d4.path(), NODE).await, Outcome::Skipped(Skip::AlreadyDone));
    assert_eq!(s2.rotate_calls.load(Ordering::SeqCst), 0);
}

#[test]
fn 電腦版沒有金鑰庫_也不會換() {
    // 正式版的依賴在非安卓：is_android 為 false
    assert!(!cfg!(target_os = "android"), "這組測試在電腦上跑");
    let src = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    // 啟動換鑰的那段只在安卓建置裡
    let at = src.find("node_rotate::run_live").expect("lib.rs 要接上換鑰");
    let before = &src[..at];
    let attr = before.rfind("#[cfg(").map(|i| &before[i..before.len().min(i + 40)]).unwrap_or("");
    assert!(attr.starts_with("#[cfg(target_os = \"android\")]"), "換鑰只在安卓：{attr}");
    assert!(src.contains("#[cfg(any(target_os = \"android\", test))]\n#[cfg_attr(not(target_os = \"android\"), allow(dead_code))]\nmod node_rotate;"));
}

#[tokio::test]
async fn 中斷點一_新金鑰檔寫了之前_重啟就是重來() {
    let d = phone();
    let s = Sim::new();
    // 什麼都還沒寫就被殺：重啟＝全新開始
    assert_eq!(run(&s, d.path(), NODE).await, Outcome::Done);
    assert!(cur_is(&s, &key_file(d.path())));
}

#[tokio::test]
async fn 中斷點二_新金鑰檔寫了_狀態檔還沒寫_重啟丟掉重來() {
    let d = phone();
    let s = Sim::new();
    let p = paths(d.path(), NODE);
    secret_file::write_sealed(&p.new_key, &node_key_aad(NODE), b"NEW-KEY-leftover_plaintext_value", &Fake).unwrap();
    assert_eq!(run(&s, d.path(), NODE).await, Outcome::Done);
    let k = key_file(d.path());
    assert!(!k.contains("leftover"), "沒有用到殘留的那把（後台沒被呼叫過）");
    assert!(cur_is(&s, &k));
    no_plaintext(d.path());
}

#[tokio::test]
async fn 中斷點三_兩個檔都寫了_後台還沒被呼叫_重啟就續跑() {
    let d = phone();
    let s = Sim::new();
    let p = paths(d.path(), NODE);
    let st = start_fresh(&s, &p, NODE, &Fake, s.now_ms()).unwrap();
    assert_eq!(run(&s, d.path(), NODE).await, Outcome::Done);
    assert_eq!(s.rid.lock().unwrap().as_deref(), Some(st.rotation_id.as_str()), "沿用同一個換鑰編號");
    assert!(cur_is(&s, &key_file(d.path())));
    assert_eq!(s.rotations.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn 中斷點四_後台成功但回應沒收到_舊金鑰還在寬限內_重送冪等() {
    let d = phone();
    let s = Sim::new();
    s.lose_response.store(true, Ordering::SeqCst);
    let out = run_once(&s, d.path(), NODE).await;
    assert!(matches!(out, Outcome::Retry(_)));
    assert_eq!(s.rotations.load(Ordering::SeqCst), 1, "後台其實換了");
    assert_eq!(key_file(d.path()), OLD, "本機還沒換");
    assert!(d.path().join(format!("{NODE}.key.new")).exists());
    // 重啟（回應恢復正常）：舊金鑰在寬限內，同一個編號重送回成功
    s.lose_response.store(false, Ordering::SeqCst);
    assert_eq!(run(&s, d.path(), NODE).await, Outcome::Done);
    assert_eq!(s.rotations.load(Ordering::SeqCst), 1, "沒有再換第二次");
    assert!(cur_is(&s, &key_file(d.path())));
}

#[tokio::test]
async fn 中斷點五_後台成功_寬限過了才重啟_舊金鑰被拒_改用新金鑰認證就收斂() {
    let d = phone();
    let s = Sim::new();
    s.lose_response.store(true, Ordering::SeqCst);
    let _ = run_once(&s, d.path(), NODE).await;
    s.lose_response.store(false, Ordering::SeqCst);
    s.expire_grace();
    assert_eq!(run(&s, d.path(), NODE).await, Outcome::Done);
    assert_eq!(s.probe_calls.load(Ordering::SeqCst), 1, "用新金鑰認證一次");
    let k = key_file(d.path());
    assert!(cur_is(&s, &k) && k.starts_with("NEW-KEY"));
    assert_eq!(s.adopted.lock().unwrap().len(), 1);
    assert_eq!(names(d.path()), sorted(vec![format!("{NODE}.key"), MARKER.to_string()]));
}

#[tokio::test]
async fn 中斷點六_換名做完_狀態檔還在_重啟補寫記號_不會再換一次() {
    let d = phone();
    let s = Sim::new();
    let p = paths(d.path(), NODE);
    let st = start_fresh(&s, &p, NODE, &Fake, s.now_ms()).unwrap();
    // 後台換好了，本機也換了名，之後被殺（記號沒寫、狀態檔還在）
    assert_eq!(s.call_rotate(OLD, &st.rotation_id, &st.new_hash).await, CallOutcome::Ok);
    std::fs::rename(&p.new_key, &p.key).unwrap();
    let k = key_file(d.path());
    assert_eq!(run_once(&s, d.path(), NODE).await, Outcome::Done);
    assert_eq!(names(d.path()), sorted(vec![format!("{NODE}.key"), MARKER.to_string()]));
    assert_eq!(key_file(d.path()), k, "金鑰檔沒動");
    assert_eq!(s.rotations.load(Ordering::SeqCst), 1);
    assert_eq!(run_once(&s, d.path(), NODE).await, Outcome::Skipped(Skip::AlreadyDone));
}

#[tokio::test]
async fn 中斷點七_記號寫了_狀態檔還沒刪_重啟什麼都不做() {
    let d = phone();
    let s = Sim::new();
    assert_eq!(run(&s, d.path(), NODE).await, Outcome::Done);
    std::fs::write(d.path().join(STATE_FILE), "{}").unwrap();   // 模擬還沒刪
    assert_eq!(run_once(&s, d.path(), NODE).await, Outcome::Skipped(Skip::AlreadyDone));
    assert_eq!(s.rotations.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn 兩把金鑰後台都不認_走重新登入_檔案原地不動() {
    let d = phone();
    let s = Sim::new();
    let p = paths(d.path(), NODE);
    let st = start_fresh(&s, &p, NODE, &Fake, s.now_ms()).unwrap();
    // 後台換成了第三把（例如重新配對過）
    *s.cur.lock().unwrap() = key_hash("SOMETHING-ELSE");
    assert_eq!(run_once(&s, d.path(), NODE).await, Outcome::NeedRelogin);
    assert!(p.new_key.exists() && p.state.exists() && !p.marker.exists());
    assert_eq!(key_file(d.path()), OLD);
    assert_eq!(st_file(d.path()).rotation_id, st.rotation_id);
}

#[tokio::test]
async fn 失敗排程_一分鐘_五分鐘_三十分鐘_然後次數用完就停() {
    let d = phone();
    let s = Sim::new();
    s.net_down.store(true, Ordering::SeqCst);
    let t0 = s.now_ms();
    let out = run(&s, d.path(), NODE).await;
    assert_eq!(out, Outcome::Paused);
    assert_eq!(s.sleeps.lock().unwrap().as_slice(), [60_000, 300_000], "第三次失敗後不再排");
    assert_eq!(s.rotate_calls.load(Ordering::SeqCst), 3);
    assert_eq!(key_file(d.path()), OLD, "一直用舊金鑰");
    assert_eq!(s.now_ms() - t0, 360_000);
    assert_eq!(delay_after(1), 60_000);
    assert_eq!(delay_after(2), 300_000);
    assert_eq!(delay_after(3), 1_800_000);
    assert_eq!(delay_after(4), 6 * 3_600_000);
    assert_eq!(delay_after(9), 6 * 3_600_000);
    // 同一個視窗內重啟：不再打換鑰（只用新金鑰看一眼）
    let rc = s.rotate_calls.load(Ordering::SeqCst);
    assert_eq!(run(&s, d.path(), NODE).await, Outcome::Paused);
    assert_eq!(s.rotate_calls.load(Ordering::SeqCst), rc);
    // 24 小時後重啟：重新計次、網路好了就換成功
    s.net_down.store(false, Ordering::SeqCst);
    s.advance(WINDOW_MS);
    assert_eq!(run(&s, d.path(), NODE).await, Outcome::Done);
    assert!(cur_is(&s, &key_file(d.path())));
}

#[tokio::test]
async fn 每次失敗先排好下次時間_第一次失敗等一分鐘() {
    let d = phone();
    let s = Sim::new();
    s.net_down.store(true, Ordering::SeqCst);
    let t0 = s.now_ms();
    assert_eq!(run_once(&s, d.path(), NODE).await, Outcome::Retry(t0 + 60_000));
    let st = st_file(d.path());
    assert_eq!((st.attempts, st.next_at), (1, t0 + 60_000));
    s.advance(60_000);
    assert_eq!(run_once(&s, d.path(), NODE).await, Outcome::Retry(t0 + 60_000 + 300_000));
}

#[tokio::test]
async fn 後台說太頻繁_停二十四小時_不再打() {
    let d = phone();
    let s = Sim::new();
    s.server_rate_limited.store(true, Ordering::SeqCst);
    assert_eq!(run(&s, d.path(), NODE).await, Outcome::Paused);
    assert_eq!(s.rotate_calls.load(Ordering::SeqCst), 1, "只打一次");
    let st = st_file(d.path());
    assert_eq!(st.attempts, MAX_ATTEMPTS);
    assert!(s.sleeps.lock().unwrap().is_empty(), "沒有排重試");
    // 重啟（還在視窗內）：不再換
    assert_eq!(run(&s, d.path(), NODE).await, Outcome::Paused);
    assert_eq!(s.rotate_calls.load(Ordering::SeqCst), 1);
    assert_eq!(key_file(d.path()), OLD);
}

#[tokio::test]
async fn 次數用完之後_後台其實已經換好_重啟用新金鑰看一眼就收斂() {
    let d = phone();
    let s = Sim::new();
    s.lose_response.store(true, Ordering::SeqCst);
    assert_eq!(run(&s, d.path(), NODE).await, Outcome::Paused);
    s.lose_response.store(false, Ordering::SeqCst);
    s.expire_grace();
    assert_eq!(run(&s, d.path(), NODE).await, Outcome::Done);
    assert!(cur_is(&s, &key_file(d.path())));
}

#[tokio::test]
async fn 金鑰與雜湊都不寫進檔案明文_也不出現在狀態檔() {
    let d = phone();
    let s = Sim::new();
    s.net_down.store(true, Ordering::SeqCst);
    let _ = run_once(&s, d.path(), NODE).await;
    no_plaintext(d.path());
    let raw = std::fs::read_to_string(d.path().join(STATE_FILE)).unwrap();
    let v: Value = serde_json::from_str(&raw).unwrap();
    let mut keys: Vec<&str> = v.as_object().unwrap().keys().map(|k| k.as_str()).collect();
    keys.sort();
    assert_eq!(keys, vec!["attempts", "new_hash", "next_at", "rotation_id", "window_start"]);
    let nk = secret_file::read_node_key(&d.path().join(format!("{NODE}.key.new")), NODE, Some(&Fake)).unwrap();
    assert!(!raw.contains(&nk), "狀態檔沒有金鑰");
    let b = std::fs::read(d.path().join(format!("{NODE}.key.new"))).unwrap();
    assert!(b.starts_with(PREFIX), "新金鑰檔是加密的");
}

#[test]
fn 原始碼的紀錄只有三句_不含金鑰與雜湊() {
    let src = include_str!("../node_rotate.rs").replace("\r\n", "\n");
    let body = &crate::settings::src_scan::prod_source(&src);
    let logs: Vec<&str> = body.lines().filter(|l| l.contains("elog!(")).collect();
    assert_eq!(logs.len(), 3, "{logs:?}");
    for l in &logs {
        assert!(l.contains("換節點金鑰："), "{l}");
        assert!(!l.contains('{') && !l.contains("key") && !l.contains("hash"), "{l}");
    }
    for bad in ["log::", "dbg", "trace!", "debug!", "info!", "warn!"] {
        assert!(!body.contains(bad), "{bad}");
    }
}

#[tokio::test]
async fn 後台呼叫用的金鑰_換鑰用舊的_備援驗證用新的() {
    let d = phone();
    let s = Sim::new();
    s.lose_response.store(true, Ordering::SeqCst);
    let _ = run_once(&s, d.path(), NODE).await;
    s.lose_response.store(false, Ordering::SeqCst);
    s.expire_grace();
    let _ = run_once(&s, d.path(), NODE).await;
    let seen = s.keys_seen_in_calls.lock().unwrap().clone();
    assert_eq!(seen[0], OLD);
    assert_eq!(seen[1], OLD);
    assert!(seen[2].starts_with("NEW-KEY"));
}

#[test]
fn 回應對照_幾種狀態碼() {
    assert_eq!(outcome_of(Ok((200, Value::Null))), CallOutcome::Ok);
    assert_eq!(outcome_of(Ok((401, Value::Null))), CallOutcome::Unauthorized);
    assert_eq!(outcome_of(Ok((401, json!({"error": "unauthorized", "reason": "unknown", "code": "tenant_inactive"})))), CallOutcome::Failed, "帳號停用不是金鑰壞掉，之後再試，不叫人重新登入");
    assert_eq!(outcome_of(Ok((429, Value::Null))), CallOutcome::RateLimited);
    assert_eq!(outcome_of(Ok((404, Value::Null))), CallOutcome::Failed);
    assert_eq!(outcome_of(Ok((500, Value::Null))), CallOutcome::Failed);
    assert_eq!(outcome_of(Err("連線失敗".into())), CallOutcome::Failed);
}
