use super::tests::NOW;
use super::*;

struct Fake(Mutex<Vec<Result<&'static str, Failure>>>);

impl QuotaSource for Fake {
    fn vendor(&self) -> &'static str {
        "fake-9536"
    }

    fn label(&self) -> &'static str {
        "假廠牌"
    }

    fn keeps(&self, _s: &Settings, _email: &str) -> bool {
        true
    }

    fn logins(&self, _at: &Place, _s: &Settings) -> Vec<Login> {
        vec![Login { id: "fake-9536".into(), account: String::new(), mark: Some(1) }]
    }

    fn reads_again_when_login_changes(&self) -> bool {
        false
    }

    fn read<'a>(&'a self, _at: &'a Place<'a>, _login: &'a Login, now_ms: i64) -> Reads<'a> {
        let next = self.0.lock().unwrap().remove(0);
        Box::pin(async move { next.map(|email| Reading { email: email.into(), windows: window("weekly", 40.0, None, now_ms).into_iter().collect(), odd: Some("有點怪".into()) }) })
    }

    fn sign_in_again(&self, _login: &Login) -> String {
        "請重新登入假廠牌".into()
    }

    fn switch(&self, _source: &str, _on: bool) -> Option<Change> {
        None
    }

    fn show(&self, _s: &Settings, _failures: &HashMap<String, String>, _page: &mut Value) {}

    fn rows(&self, _read: &HashMap<String, Vec<Value>>) -> Vec<Value> {
        vec![]
    }
}

#[tokio::test]
async fn 加一家只要寫自己那一份_讀取_退避_失敗說明和存數字都由共用的做() {
    let fake = Fake(Mutex::new(vec![Err(Failure::Other("HTTP 503".into())), Ok("f@x.test"), Err(Failure::Auth)]));
    let home = tempfile::tempdir().unwrap();
    let at = Place { user_home: home.path() };
    let (s, mut seats, lines) = (Settings::default(), HashMap::new(), Mutex::new(vec![]));
    let log = |l: String| lines.lock().unwrap().push(l);
    let why = || FAILURES.lock().unwrap().get("fake-9536").cloned();
    let left = || fake.0.lock().unwrap().len();

    read_sources(&[&fake], &at, &s, &mut seats, NOW, &log).await;
    assert_eq!(why().as_deref(), Some("暫時讀不到額度，稍後會自動重試"));
    read_sources(&[&fake], &at, &s, &mut seats, NOW + READ_EVERY_MS - 1, &log).await;
    assert_eq!(left(), 2, "還在退避就不讀");

    let second = NOW + READ_EVERY_MS;
    read_sources(&[&fake], &at, &s, &mut seats, second, &log).await;
    assert_eq!((left(), why()), (1, None));
    assert_eq!(store(|st| st.windows("fake-9536", second))["f@x.test"][0]["left_pct"], 40);

    read_sources(&[&fake], &at, &s, &mut seats, second + READ_EVERY_MS, &log).await;
    assert_eq!(why().as_deref(), Some("請重新登入假廠牌"));
    read_sources(&[&fake], &at, &s, &mut seats, second + 365 * BACKOFF_MAX_MS, &log).await;
    assert_eq!(left(), 0, "登入沒換過就不再讀");
    assert_eq!(*lines.lock().unwrap(), ["額度讀取 假廠牌：HTTP 503", "額度讀取 假廠牌：有點怪", "額度讀取 假廠牌：登入失效，要重新登入"]);
}

#[test]
fn _1918_只要某一家的帳號列_別家的不混進來() {
    let put = |email: &str, windows: Option<Value>| {
        store(|st| match windows {
            Some(w) => drop(st.read.entry("minimax").or_default().insert(email.into(), (vec![w], NOW))),
            None => drop(st.read.entry("minimax").or_default().remove(email)),
        })
    };
    put("rows-of@x.test", Some(json!({ "kind": "5h", "left_pct": 40 })));
    let (own, other) = (rows_of("minimax", NOW), rows_of("grok", NOW));
    put("rows-of@x.test", None);
    assert!(own.iter().any(|r| r["email"] == "rows-of@x.test" && r["windows"][0]["left_pct"] == 40), "{own:?}");
    assert!(other.is_empty(), "{other:?}");
}

#[test]
fn 改過設定就叫背景讀取從頭來_不用等退避() {
    let home = tempfile::tempdir().unwrap();
    let before = CHANGES.load(std::sync::atomic::Ordering::SeqCst);
    change_settings(home.path(), |s| s.agy_usage = false).unwrap();
    assert!(CHANGES.load(std::sync::atomic::Ordering::SeqCst) > before);
    assert!(!load_settings(home.path()).agy_usage);
}

#[test]
fn 每個登入的代號都不一樣_失敗說明和退避才不會寫到別家() {
    let home = tempfile::tempdir().unwrap();
    let at = Place { user_home: home.path() };
    let s = Settings { minimax: vec!["a@x.test".into(), "b@x.test".into()], ..Default::default() };
    let mut ids: Vec<String> = SOURCES.iter().flat_map(|source| source.logins(&at, &s)).map(|login| login.id).collect();
    let all = ids.len();
    ids.sort();
    ids.dedup();
    assert_eq!((ids.len(), ids.iter().any(|id| id.starts_with("a@"))), (all, false));
}
