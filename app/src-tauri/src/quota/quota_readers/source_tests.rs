use super::tests::NOW;
use super::*;
use std::sync::atomic::Ordering::SeqCst;

struct Fake {
    id: &'static str,
    replies: Mutex<Vec<Result<&'static str, Failure>>>,
    ready: std::sync::atomic::AtomicBool,
    used_again: std::sync::atomic::AtomicBool,
}

fn fake(id: &'static str, replies: Vec<Result<&'static str, Failure>>) -> Fake {
    Fake { id, replies: Mutex::new(replies), ready: true.into(), used_again: false.into() }
}

impl QuotaSource for Fake {
    fn vendor(&self) -> &'static str {
        self.id
    }

    fn label(&self, _login: &Login) -> String {
        "假廠牌".into()
    }

    fn keeps(&self, _s: &Settings, _email: &str) -> bool {
        true
    }

    fn logins(&self, _at: &Place, _s: &Settings) -> Vec<Login> {
        vec![Login { id: self.id.into(), account: String::new(), mark: Some(1), ready: self.ready.load(SeqCst) }]
    }

    fn reads_again_when_login_changes(&self) -> bool {
        false
    }

    fn read<'a>(&'a self, at: &'a Place<'a>, _login: &'a Login) -> Reads<'a> {
        let next = self.replies.lock().unwrap().remove(0);
        Box::pin(async move { next.map(|email| (!email.is_empty()).then(|| Reading { email: email.into(), windows: window("weekly", 40.0, None, at.now_ms).into_iter().collect(), odd: Some("有點怪".into()) })) })
    }

    fn in_use_since(&self, _at: &Place, _since_ms: i64) -> bool {
        self.used_again.load(SeqCst)
    }

    fn left_behind(&self, _at: &Place) -> Option<String> {
        self.used_again.load(SeqCst).then(|| "有東西沒收乾淨".into())
    }

    fn sign_in_again(&self, _login: &Login) -> String {
        "請重新登入假廠牌".into()
    }

    fn switch(&self, _home: &Path, _source: &str, _on: bool) -> Option<Result<Change, String>> {
        None
    }

    fn show(&self, _home: &Path, _s: &Settings, _failures: &HashMap<String, String>, _page: &mut Value) {}
}

#[tokio::test]
async fn 加一家只要寫自己那一份_讀取_退避_失敗說明和存數字都由共用的做() {
    let fake = fake("fake-9536", vec![Err(Failure::Other("HTTP 503".into())), Ok("f@x.test"), Err(Failure::Auth)]);
    let home = tempfile::tempdir().unwrap();
    let at = |now_ms| Place { home: home.path(), user_home: home.path(), now_ms, free_bytes: None };
    let (s, mut seats, lines) = (Settings::default(), HashMap::new(), Mutex::new(vec![]));
    let log = |l: String| lines.lock().unwrap().push(l);
    let why = || FAILURES.lock().unwrap().get("fake-9536").cloned();
    let left = || fake.replies.lock().unwrap().len();

    read_sources(&[&fake], &at(NOW), &s, &mut seats, &log).await;
    assert_eq!(why().as_deref(), Some("暫時讀不到額度，稍後會自動重試"));
    read_sources(&[&fake], &at(NOW + READ_EVERY_MS - 1), &s, &mut seats, &log).await;
    assert_eq!(left(), 2, "還在退避就不讀");

    let second = NOW + READ_EVERY_MS;
    read_sources(&[&fake], &at(second), &s, &mut seats, &log).await;
    assert_eq!((left(), why()), (1, None));
    assert_eq!(store(|st| st.windows("fake-9536", second))["f@x.test"][0]["left_pct"], 40);

    read_sources(&[&fake], &at(second + READ_EVERY_MS), &s, &mut seats, &log).await;
    assert_eq!(why().as_deref(), Some("請重新登入假廠牌"));
    read_sources(&[&fake], &at(second + 365 * BACKOFF_MAX_MS), &s, &mut seats, &log).await;
    assert_eq!(left(), 0, "登入沒換過就不再讀");
    assert_eq!(*lines.lock().unwrap(), ["額度讀取 假廠牌：HTTP 503", "額度讀取 假廠牌：有點怪", "額度讀取 假廠牌：登入失效，要重新登入"]);
}

#[tokio::test]
async fn _9536_自己記數字的那一家_讀完不在共用那邊多存一筆() {
    let own = fake("fake-9536-own", vec![Ok("")]);
    let home = tempfile::tempdir().unwrap();
    let at = Place { user_home: home.path(), home: home.path(), now_ms: NOW, free_bytes: None };
    read_sources(&[&own], &at, &Settings::default(), &mut HashMap::new(), &|_| ()).await;
    assert!(own.replies.lock().unwrap().is_empty());
    assert!(store(|st| !st.read.contains_key("fake-9536-own")));
}

fn with_read<R>(vendor: &'static str, email: &str, left_pct: i64, look: impl FnOnce() -> R) -> R {
    store(|st| st.read.entry(vendor).or_default().insert(email.into(), (vec![json!({ "kind": "5h", "left_pct": left_pct })], NOW)));
    let seen = look();
    store(|st| st.read.entry(vendor).or_default().remove(email));
    seen
}

#[test]
fn _1918_只要某一家的帳號列_別家的不混進來() {
    let read: ReadWindows = HashMap::from([
        ("minimax", HashMap::from([("rows-of@x.test".into(), vec![json!({ "kind": "5h", "left_pct": 40 })])])),
        ("claude", HashMap::from([("rows-of@c.test".into(), vec![json!({ "kind": "5h", "left_pct": 70 })])])),
    ]);
    let (minimax, claude) = (super::store::rows_of_read(&read, "minimax"), super::store::rows_of_read(&read, "claude"));
    let has = |rows: &[Value], email: &str, left_pct: i64| rows.iter().any(|r| r["email"] == email && r["windows"][0]["left_pct"] == left_pct);
    assert!(has(&minimax, "rows-of@x.test", 40) && minimax.iter().all(|r| r["vendor"] == "minimax"), "{minimax:?}");
    assert!(has(&claude, "rows-of@c.test", 70) && claude.iter().all(|r| r["vendor"] == "claude"), "{claude:?}");
}

#[test]
fn _9536_claude_額外帳號讀到的數字_接得到帳號回報() {
    let read = with_read(crate::claude_extra::ClaudeExtraQuota.vendor(), "extra-9536@x.test", 40, || read_windows(NOW));
    assert_eq!(read["claude"].get("extra-9536@x.test"), Some(&vec![json!({ "kind": "5h", "left_pct": 40 })]));
}

#[test]
fn 改過設定就叫背景讀取從頭來_不用等退避() {
    let home = tempfile::tempdir().unwrap();
    let before = CHANGES.load(SeqCst);
    change_settings(home.path(), |s| s.agy_usage = false).unwrap();
    assert!(CHANGES.load(SeqCst) > before);
    assert!(!load_settings(home.path()).agy_usage);
}

#[test]
fn 每個登入的代號都不一樣_失敗說明和退避才不會寫到別家() {
    let home = tempfile::tempdir().unwrap();
    let at = Place { home: home.path(), user_home: home.path(), now_ms: NOW, free_bytes: None };
    let s = Settings { minimax: vec!["a@x.test".into(), "b@x.test".into()], ..Default::default() };
    let mut ids: Vec<String> = SOURCES.iter().flat_map(|source| source.logins(&at, &s)).map(|login| login.id).collect();
    let all = ids.len();
    ids.sort();
    ids.dedup();
    assert_eq!((ids.len(), ids.iter().any(|id| id.starts_with("a@"))), (all, false));
}

#[tokio::test]
async fn 沒登入後又看到它在用_馬上清掉失敗說明_能讀了才讀_沒收乾淨會寫紀錄() {
    let fake = fake("fake-9536-back", vec![Err(Failure::Auth), Ok("f@x.test")]);
    let home = tempfile::tempdir().unwrap();
    let at = |now_ms| Place { home: home.path(), user_home: home.path(), now_ms, free_bytes: None };
    let (s, mut seats, lines) = (Settings::default(), HashMap::new(), Mutex::new(vec![]));
    let log = |l: String| lines.lock().unwrap().push(l);
    let why = || FAILURES.lock().unwrap().get(fake.id).cloned();

    read_sources(&[&fake], &at(NOW), &s, &mut seats, &log).await;
    assert_eq!(why().as_deref(), Some("請重新登入假廠牌"));
    fake.used_again.store(true, SeqCst);
    fake.ready.store(false, SeqCst);
    read_sources(&[&fake], &at(NOW + 1), &s, &mut seats, &log).await;
    assert_eq!((why(), fake.replies.lock().unwrap().len()), (None, 1), "還不能讀，但不再說沒登入");
    fake.ready.store(true, SeqCst);
    read_sources(&[&fake], &at(NOW + 2), &s, &mut seats, &log).await;
    assert!(fake.replies.lock().unwrap().is_empty());
    assert_eq!(lines.lock().unwrap().last().map(String::as_str), Some("額度讀取 假廠牌：有東西沒收乾淨"));
}
