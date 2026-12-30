use super::*;
use crate::cli::testsupport::{Fake, Req, Resp};
use crate::ledger_accounts::{Accounts, Desk};
use crate::ledger_cloud::ledger_sync;
use crate::ledger_desk::ledger_list;
use crate::ledger_files::Ledger;
use crate::ledger_kit_tests::{book, members, ok, A, T0};
use crate::ledger_upkeep::forget_on_login_change;
use serde_json::json;

#[derive(Default)]
struct Held(Mutex<Option<StoredLogin>>);

impl TokenStore for Held {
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

fn person(refresh: &str) -> Session {
    Session { access_token: "AT".into(), refresh_token: refresh.into(), expires_at_ms: now_ms() + 3_600_000, email: None, avatar_url: None }
}

struct Seat {
    home: tempfile::TempDir,
    auth: AuthState,
    desk: Desk,
}

fn seat() -> Seat {
    let home = tempfile::tempdir().unwrap();
    let store = Held::default();
    store.save(&StoredLogin { refresh_token: "RT".into(), email: None }).unwrap();
    let mut auth = AuthState::new(Box::new(store));
    auth.on_login_change = Some(forget_on_login_change(home.path().to_path_buf()));
    Seat { home, auth, desk: Desk::default() }
}

impl Seat {
    fn read_roster(&self) {
        self.desk.remember(Box::new(self.auth.login_watch()), &json!({"now": "r1", "accounts": []}), 5);
    }
    fn save(&self) -> serde_json::Value {
        self.desk.save(&Accounts::at(self.home.path()), &json!("r1"), &json!({}), &json!({}), 5)
    }
    fn kept(&self) -> bool {
        Accounts::at(self.home.path()).read()["ok"] == true
    }
    async fn renew(&self, status: u16, body: serde_json::Value) {
        let server = Fake::start(move |_: &Req, _| Resp::json(status, body.clone()));
        let base = server.url().trim_end_matches("/relay").to_string();
        assert!(self.auth.access_token(&reqwest::Client::new(), &base, "A").await.is_err());
    }
}

#[tokio::test]
async fn 登出_換人登入_被後台拒絕_三條路都清掉額度帳本_之前讀到的也存不回來() {
    for way in ["登出", "換人登入", "被後台拒絕"] {
        let s = seat();
        s.read_roster();
        assert_eq!(s.save()["ok"], true);
        assert!(s.kept(), "{way}");
        match way {
            "登出" => s.auth.sign_out().unwrap(),
            "換人登入" => s.auth.set_session(person("OTHER")).unwrap(),
            _ => s.renew(400, json!({"error_code": "refresh_token_not_found"})).await,
        }
        assert!(!s.kept(), "{way}：檔要清掉");
        assert_eq!(s.save(), json!({"error": "signed_out"}), "{way}：畫面還拿著上一個人的列表也存不回來");
        assert!(!s.kept(), "{way}");
        s.read_roster();
        assert_eq!(s.save()["ok"], true, "{way}：之後重新讀到的照常存");
    }
}

#[tokio::test]
async fn 登入換人_本人在每個對話的書籤一起刪_夥伴的照舊() {
    let s = seat();
    let ledger = Ledger::at(s.home.path());
    ok(ledger_sync(&ledger.writer().unwrap(), &book(), &members(&[(A, 0), ("u:me", 0)]), T0));
    let seated = |who: &str| ok(ledger_list(&ledger, who))["rooms"].as_array().unwrap().len();
    assert_eq!((seated(A), seated("u:me")), (1, 1));
    s.auth.sign_out().unwrap();
    assert_eq!((seated(A), seated("u:me")), (1, 0));
}

#[tokio::test]
async fn 登入服務暫時連不上_額度帳本留著() {
    let s = seat();
    s.read_roster();
    s.save();
    s.renew(503, json!({})).await;
    assert!(s.kept() && s.auth.status().signed_in);
    assert_eq!(s.save()["ok"], true);
}

#[tokio::test]
async fn 登出_換人登入_被後台拒絕_手機驗過的紀錄都收回_原本要清的照樣清() {
    for way in ["登出", "換人登入", "被後台拒絕"] {
        let mut s = seat();
        let phone = s.home.path().join(crate::consent::MARKER_DIR);
        std::fs::create_dir_all(&phone).unwrap();
        s.auth.on_login_change = crate::auth_notice::drop_grant_too(s.auth.on_login_change.take(), s.home.path().to_path_buf());
        s.read_roster();
        s.save();
        std::fs::write(phone.join(crate::consent::GRANT_FILE), "{}").unwrap();
        match way {
            "登出" => s.auth.sign_out().unwrap(),
            "換人登入" => s.auth.set_session(person("OTHER")).unwrap(),
            _ => s.renew(400, json!({"error_code": "refresh_token_not_found"})).await,
        }
        assert!(!phone.join(crate::consent::GRANT_FILE).exists(), "{way}");
        assert!(!s.kept(), "{way}");
    }
}

#[test]
fn 手機版的登入改變有接上收回驗過的紀錄() {
    let src = include_str!("../../lib.rs").replace("\r\n", "\n");
    assert!(src.contains("#[cfg(target_os = \"android\")]\n        {\n            auth_state.on_login_change = auth_notice::drop_grant_too(auth_state.on_login_change.take(), data_dir.clone());"));
}
