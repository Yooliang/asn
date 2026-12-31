use super::*;
use crate::timeutil::parse_ts_ms;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Shelf {
    login: Mutex<Option<StoredLogin>>,
    cleared: AtomicU32,
}

struct OnShelf(Arc<Shelf>);

impl TokenStore for OnShelf {
    fn load(&self) -> Result<Option<StoredLogin>, String> {
        Ok(self.0.login.lock().unwrap().clone())
    }
    fn save(&self, l: &StoredLogin) -> Result<(), String> {
        *self.0.login.lock().unwrap() = Some(l.clone());
        Ok(())
    }
    fn clear(&self) -> Result<(), String> {
        self.0.cleared.fetch_add(1, Ordering::SeqCst);
        *self.0.login.lock().unwrap() = None;
        Ok(())
    }
}

fn signed_in(email: &str) -> (Arc<Shelf>, AuthState) {
    let shelf = Arc::new(Shelf { login: Mutex::new(Some(StoredLogin { refresh_token: "RT".into(), email: Some(email.into()) })), ..Shelf::default() });
    (shelf.clone(), AuthState::new(Box::new(NeverSignsOut(Box::new(OnShelf(shelf))))))
}

fn ask(now: &str) -> Ask<'static> {
    Ask { now: parse_ts_ms(now).unwrap(), offset_min: 480, lang: "zh-Hant", max_rows: 4 }
}

fn sample() -> Value {
    let doc: Value = serde_json::from_str(include_str!("../../../../../shared/test-vectors/quota-widget-view.json")).unwrap();
    doc["cases"][0]["roster"].clone()
}

const NOW: &str = "2026-12-29T00:00:00Z";

#[tokio::test]
async fn 讀到就存起來_下次開手機不用連網也畫得出來() {
    let d = tempfile::tempdir().unwrap();
    let (_, auth) = signed_in("me@example.com");
    let ask = ask(NOW);
    assert_eq!(answer(d.path(), &auth, &ask)["note"], "正在讀額度");
    refresh(d.path(), &auth, false, ask.now, || async { Ok(sample()) }).await;
    let shown = answer(d.path(), &auth, &ask);
    assert_eq!(shown["note"], "");
    assert_eq!(shown["read_clock"], "07:59");
    assert_eq!(shown["view"]["rows"].as_array().unwrap().len(), 4);
    assert_eq!(shown["labels"]["title"], "剩餘額度");
    assert_eq!(shown["more_vendors"][0], "還有 1 家");
}

#[tokio::test]
async fn 十四分鐘內不重複問後台_手動按才問() {
    let d = tempfile::tempdir().unwrap();
    let (_, auth) = signed_in("me@example.com");
    let asked = AtomicU32::new(0);
    let fetch = || async {
        asked.fetch_add(1, Ordering::SeqCst);
        Ok(sample())
    };
    refresh(d.path(), &auth, false, 0, fetch).await;
    refresh(d.path(), &auth, false, 13 * 60_000, fetch).await;
    assert_eq!(asked.load(Ordering::SeqCst), 1);
    refresh(d.path(), &auth, true, 13 * 60_000, fetch).await;
    refresh(d.path(), &auth, false, 28 * 60_000, fetch).await;
    assert_eq!(asked.load(Ordering::SeqCst), 3);
    refresh(d.path(), &auth, false, 60_000, fetch).await;
    assert_eq!(asked.load(Ordering::SeqCst), 4, "手機時間往回調也照樣讀");
}

#[tokio::test]
async fn 讀失敗留著上一份並寫讀不到() {
    let d = tempfile::tempdir().unwrap();
    let (_, auth) = signed_in("me@example.com");
    let ask = ask(NOW);
    refresh(d.path(), &auth, false, 0, || async { Ok(sample()) }).await;
    refresh(d.path(), &auth, false, 20 * 60_000, || async { Err("連不上".to_string()) }).await;
    let shown = answer(d.path(), &auth, &ask);
    assert_eq!(shown["note"], "讀不到額度，稍後會再試");
    assert_eq!(shown["view"]["all"].as_array().unwrap().len(), 7);
}

#[tokio::test]
async fn 登出或換人就不留也不給看上一個人的額度() {
    let d = tempfile::tempdir().unwrap();
    let (shelf, auth) = signed_in("me@example.com");
    refresh(d.path(), &auth, false, 0, || async { Ok(sample()) }).await;
    let (_, other) = signed_in("other@example.com");
    assert_eq!(answer(d.path(), &other, &ask(NOW))["view"]["all"].as_array().unwrap().len(), 0);
    *shelf.login.lock().unwrap() = None;
    assert_eq!(answer(d.path(), &auth, &ask(NOW))["signed_in"], false);
    refresh(d.path(), &auth, false, 20 * 60_000, || async { panic!("沒登入不該問後台") }).await;
    assert!(!file_in(d.path()).exists());
}

#[test]
fn 手機上沒放小工具就不多存一份_放了才跟著帳號頁更新() {
    let d = tempfile::tempdir().unwrap();
    keep_if_used(d.path(), None, &sample(), 5);
    assert!(!file_in(d.path()).exists());
    keep(d.path(), None, &json!({}), 1);
    keep_if_used(d.path(), None, &sample(), 5);
    assert_eq!(Snapshot::read(d.path(), None).tried, Some(5));
}

#[test]
fn 背景換不到憑證時不會把人登出() {
    let (shelf, auth) = signed_in("me@example.com");
    auth.store.clear().unwrap();
    assert_eq!(shelf.cleared.load(Ordering::SeqCst), 0);
    assert!(auth.status().signed_in);
}

#[test]
fn 登入服務五秒才回_讀完就收工也存得到新憑證() {
    let (shelf, auth) = signed_in("me@example.com");
    let (port, server) = crate::auth::tests::fake_auth_server_after(5_000, "200 OK", crate::auth::tests::RENEWED);
    let short_lived = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let got = short_lived.block_on(credential(&auth, &reqwest::Client::new(), &format!("http://127.0.0.1:{port}"), "anon"));
    drop(short_lived);
    let _ = server.join();
    assert_eq!(got.as_deref(), Ok("AT2"));
    assert_eq!(shelf.login.lock().unwrap().as_ref().map(|l| l.refresh_token.clone()).as_deref(), Some("RT2"));
}

#[test]
fn 存檔壞了當作沒有_不會閃退() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(file_in(d.path()), b"{oops").unwrap();
    assert_eq!(Snapshot::read(d.path(), None), Snapshot::default());
}
