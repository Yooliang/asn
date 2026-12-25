use super::*;

struct Kept(Mutex<Option<StoredLogin>>);

impl TokenStore for Kept {
    fn load(&self) -> Result<Option<StoredLogin>, String> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn save(&self, l: &StoredLogin) -> Result<(), String> {
        *self.0.lock().unwrap() = Some(l.clone());
        Ok(())
    }
    fn clear(&self) -> Result<(), String> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

const NOWHERE: &str = "http://127.0.0.1:9";

fn signed_in(hours: u64) -> AuthState {
    let a = AuthState::new(Box::new(Kept(Mutex::new(None))));
    a.set_session(Session { access_token: "AT".into(), refresh_token: "RT".into(), expires_at_ms: now_ms() + hours * 3_600_000, email: None, avatar_url: None }).unwrap();
    a
}

#[tokio::test]
async fn 憑證能用多久看經過的時間_電腦時間往回調也不會用到過期的() {
    let a = signed_in(9);
    let c = reqwest::Client::new();
    assert_eq!(a.access_token(&c, NOWHERE, "A").await.unwrap(), "AT");
    a.good_until_ms.store(mono_ms() + 30_000, Ordering::SeqCst);
    assert!(a.access_token(&c, NOWHERE, "A").await.is_err());
}

#[tokio::test]
async fn 登入服務連不上後的等待_不記電腦時間() {
    let mut a = signed_in(0);
    a.retry_wait_ms = 60_000;
    assert!(a.access_token(&reqwest::Client::new(), NOWHERE, "A").await.is_err());
    let left = a.retry_after_ms.load(Ordering::SeqCst) - mono_ms();
    assert!((1..=60_000).contains(&left), "{left}");
}
