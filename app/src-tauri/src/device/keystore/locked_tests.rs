use super::*;
use crate::auth::tests::{fake_auth_server_after, leave_once_arrived, RENEWED};
use crate::auth::{AuthState, FileStore, Protector, StoredLogin, TokenStore};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Safe {
    item: Mutex<Option<Vec<u8>>>,
    fail: Mutex<Option<StoreErr>>,
}

impl SecretStore for &Safe {
    fn get(&self, _: &[(String, String)]) -> Result<Option<Zeroizing<Vec<u8>>>, StoreErr> {
        self.ready()?;
        Ok(self.item.lock().unwrap().clone().map(Zeroizing::new))
    }
    fn create(&self, _: &[(String, String)], secret: &[u8]) -> Result<(), StoreErr> {
        self.ready()?;
        *self.item.lock().unwrap() = Some(secret.to_vec());
        Ok(())
    }
    fn ready(&self) -> Result<(), StoreErr> {
        self.fail.lock().unwrap().clone().map_or(Ok(()), Err)
    }
    fn unlock(&self, _: &[(String, String)]) -> Result<(), StoreErr> {
        self.ready()
    }
}

fn wrap(s: &Safe) -> SecretWrap<&Safe> {
    SecretWrap { store: s, attrs: attrs(Path::new("/d")), purpose: Purpose::AuthToken, file: "login.bin".into() }
}

#[test]
fn 登入檔_鎖著或暫時沒回應回錯_金鑰不見當作沒登入() {
    let s = Safe::default();
    let d = tempfile::tempdir().unwrap();
    let open = || FileStore { path: d.path().join("login.bin"), prot: wrap(&s) };
    let set = |e: Option<StoreErr>| *s.fail.lock().unwrap() = e;
    open().save(&StoredLogin { refresh_token: "R".into(), email: None }).unwrap();
    set(Some(StoreErr::Locked));
    assert_eq!(open().load().err().as_deref(), Some(LOCKED));
    assert!(open().locked());
    set(Some(StoreErr::Other(STORE_TIMEOUT.into())));
    assert_eq!(open().load().err().as_deref(), Some(NOT_NOW));
    set(None);
    assert!(!open().locked());
    assert_eq!(open().load().unwrap().unwrap().refresh_token, "R");
    *s.item.lock().unwrap() = None;
    assert!(open().load().unwrap().is_none());
}

#[test]
fn 金鑰庫沒有回應_登入收在裡面才等它_沒有登入就讓人登入() {
    let s = Safe::default();
    let d = tempfile::tempdir().unwrap();
    let open = || FileStore { path: d.path().join("login.bin"), prot: wrap(&s) };
    let set = |e: Option<StoreErr>| *s.fail.lock().unwrap() = e;
    set(Some(StoreErr::Other(STORE_TIMEOUT.into())));
    assert!(!open().locked(), "沒有登入檔：不能卡在解鎖畫面");
    std::fs::write(d.path().join("login.bin"), br#"{"refresh_token":"R"}"#).unwrap();
    assert!(!open().locked(), "舊的明文檔照舊讀得到");
    set(Some(StoreErr::Locked));
    std::fs::remove_file(d.path().join("login.bin")).unwrap();
    assert!(open().locked(), "真的鎖著：先解鎖，登入才存得下來");
    set(None);
    open().save(&StoredLogin { refresh_token: "R".into(), email: None }).unwrap();
    set(Some(StoreErr::Other(STORE_TIMEOUT.into())));
    assert!(open().locked(), "登入收在金鑰庫裡：等它回來接著用");
}

#[test]
fn 解鎖視窗按取消不算錯_其他原因照報() {
    let s = Safe::default();
    *s.fail.lock().unwrap() = Some(StoreErr::Locked);
    assert_eq!(wrap(&s).unlock(), Ok(()));
    *s.fail.lock().unwrap() = Some(StoreErr::Other("x".into()));
    assert_eq!(wrap(&s).unlock(), Err(NOT_NOW.to_string()));
}

const NOWHERE: &str = "http://127.0.0.1:9";

struct Lockable(Arc<AtomicBool>);
impl Protector for Lockable {
    fn protect(&self, plain: &[u8]) -> Result<Vec<u8>, String> {
        self.unprotect(plain)
    }
    fn unprotect(&self, sealed: &[u8]) -> Result<Vec<u8>, String> {
        if self.locked(true) { Err(LOCKED.into()) } else { Ok(sealed.to_vec()) }
    }
    fn try_later(&self, err: &str) -> bool {
        err == LOCKED
    }
    fn locked(&self, _: bool) -> bool {
        self.0.load(Ordering::SeqCst)
    }
    fn unlock(&self) -> Result<(), String> {
        self.0.store(false, Ordering::SeqCst);
        Ok(())
    }
}

fn lockable_with(dir: &Path, rt: &str) -> (AuthState, Arc<AtomicBool>) {
    let locked = Arc::new(AtomicBool::new(false));
    let a = AuthState::new(Box::new(FileStore { path: dir.join("login.bin"), prot: Lockable(locked.clone()) }));
    a.store.save(&StoredLogin { refresh_token: rt.into(), email: Some("a@b.c".into()) }).unwrap();
    (a, locked)
}

#[tokio::test]
async fn 金鑰庫鎖著時讀登入回錯_解鎖後登入還在() {
    let d = tempfile::tempdir().unwrap();
    let (a, locked) = lockable_with(d.path(), "RT1");
    assert!(!a.store.locked());
    locked.store(true, Ordering::SeqCst);
    assert!(a.store.locked());
    assert_eq!(a.store.load().err().as_deref(), Some(LOCKED));
    let e = a.access_token(&reqwest::Client::new(), NOWHERE, "A").await.unwrap_err();
    assert_eq!(e, LOCKED);
    a.store.unlock().unwrap();
    assert!(a.status().signed_in);
    assert_eq!(a.store.load().unwrap().unwrap().refresh_token, "RT1");
}

#[tokio::test]
async fn 換憑證途中金鑰庫鎖上_新憑證留著_解鎖後補存() {
    let d = tempfile::tempdir().unwrap();
    let (a, locked) = lockable_with(d.path(), "RT1");
    let (p, h) = fake_auth_server_after(200, "200 OK", RENEWED);
    leave_once_arrived(&a, p).await;
    locked.store(true, Ordering::SeqCst);
    h.join().unwrap();
    let c = reqwest::Client::new();
    assert_eq!(a.access_token(&c, NOWHERE, "A").await.unwrap(), "AT2");
    assert!(a.status().login_not_saved);
    locked.store(false, Ordering::SeqCst);
    assert_eq!(a.access_token(&c, NOWHERE, "A").await.unwrap(), "AT2");
    assert_eq!(a.store.load().unwrap().unwrap().refresh_token, "RT2");
    assert!(!a.status().login_not_saved);
}

#[tokio::test]
async fn 換憑證途中鎖上又登出_不會復活() {
    let d = tempfile::tempdir().unwrap();
    let (a, locked) = lockable_with(d.path(), "RT1");
    let (p, h) = fake_auth_server_after(200, "200 OK", RENEWED);
    leave_once_arrived(&a, p).await;
    locked.store(true, Ordering::SeqCst);
    a.sign_out().unwrap();
    h.join().unwrap();
    assert!(a.access_token(&reqwest::Client::new(), NOWHERE, "A").await.is_err());
    assert!(!a.status().signed_in);
}
