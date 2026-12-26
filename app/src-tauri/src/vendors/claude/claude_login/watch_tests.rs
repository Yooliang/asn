use super::*;
use crate::acct_remote::{other_logins_in, report_loop_with};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const SETTLE: Duration = Duration::from_millis(80);
const REOPEN: Duration = Duration::from_millis(300);

type Emails = Vec<String>;

fn put(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn claude_file(email: &str) -> String {
    format!("{{\n  \"numStartups\": 3,\n  \"oauthAccount\": {{\n    \"accountUuid\": \"u-1\",\n    \"emailAddress\": \"{email}\"\n  }}\n}}\n")
}

fn codex_file(email: &str, token: &str) -> String {
    let id = format!("{}.{}.FAKE-SIGN", URL_SAFE_NO_PAD.encode(r#"{"alg":"none"}"#), URL_SAFE_NO_PAD.encode(format!(r#"{{"email":"{email}"}}"#)));
    format!(r#"{{"OPENAI_API_KEY":null,"tokens":{{"id_token":"{id}","access_token":"FAKE-{token}","refresh_token":"FAKE-REFRESH","account_id":"FAKE-ACC"}},"last_refresh":"2026-12-24T00:00:00Z"}}"#)
}

fn grok_file(email: &str, token: &str) -> String {
    format!(r#"{{"https://auth.x.ai::FAKE-CLIENT":{{"key":"FAKE-{token}","refresh_token":"FAKE-REFRESH","email":"{email}","create_time":"2026-12-24T00:00:00Z"}}}}"#)
}

struct Bench {
    home: tempfile::TempDir,
    sent: Arc<Mutex<Vec<Emails>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Bench {
    async fn start(home: tempfile::TempDir, target: fn(&Path) -> Target, read: fn(&Path) -> Emails) -> Bench {
        let sent: Arc<Mutex<Vec<Emails>>> = Default::default();
        let wake = Arc::new(tokio::sync::Notify::new());
        let (t, w) = (target(home.path()), wake.clone());
        std::thread::spawn(move || t.follow_forever(SETTLE, REOPEN, &|c| on_login_change(t.who, &c, &|| w.notify_one())));
        let (dir, out) = (home.path().to_path_buf(), sent.clone());
        let task = tokio::spawn(async move {
            report_loop_with(&wake, Duration::from_millis(1), Duration::from_secs(3600), move || {
                out.lock().unwrap().push(read(&dir));
                async { Ok::<(), String>(()) }
            })
            .await
        });
        let bench = Bench { home, sent, task };
        bench.quiet().await;
        bench
    }

    async fn quiet(&self) {
        tokio::time::sleep(SETTLE * 12).await;
    }

    async fn reports(&self, want: usize) -> Vec<Emails> {
        for _ in 0..100 {
            if self.sent.lock().unwrap().len() >= want {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        self.quiet().await;
        self.sent.lock().unwrap().clone()
    }
}

impl Drop for Bench {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn claude_of(home: &Path) -> Emails {
    let login = crate::headless_acct::read_in(home, None);
    crate::headless_acct::accounts_of(&login).into_iter().map(|a| a.email).collect()
}

fn codex_of(home: &Path) -> Emails {
    let got = other_logins_in(&home.join(".codex"), vec![], home, 0);
    reported(&got, "codex")
}

fn grok_of(home: &Path) -> Emails {
    let got = other_logins_in(&home.join(".codex"), crate::grok_accounts::list_with_login(home), home, 0);
    reported(&got, "grok")
}

fn reported(got: &crate::acct_remote::OtherLogins, vendor: &str) -> Emails {
    let body = crate::acct_remote::build_report_all(&[], got.codex.as_ref(), &Default::default(), &got.grok, &got.codex_windows, &[]);
    assert!(!body.to_string().contains("FAKE"), "回報不帶登入檔裡的其他東西");
    let rows = body["accounts"].as_array().unwrap().iter().filter(|r| r["vendor"] == vendor);
    rows.map(|r| r["email"].as_str().unwrap().to_string()).collect()
}

async fn out_and_back(file: &str, login: String, out: Option<&str>, target: fn(&Path) -> Target, read: fn(&Path) -> Emails) {
    let home = tempfile::tempdir().unwrap();
    put(&home.path().join(file), &login);
    let bench = Bench::start(home, target, read).await;
    let me: Emails = vec!["me@x.test".into()];
    assert_eq!(bench.reports(1).await, [me.clone()], "登入沒變：只有開機那一次");
    let path = bench.home.path().join(file);
    match out {
        Some(text) => put(&path, text),
        None => std::fs::remove_file(&path).unwrap(),
    }
    assert_eq!(bench.reports(2).await, [me.clone(), vec![]], "登出當下送一次，內容沒有這個帳號");
    put(&path, &login);
    assert_eq!(bench.reports(3).await, [me.clone(), vec![], me], "登入回來當下再送一次");
}

#[tokio::test]
async fn _6956_claude_登出再登入_各當下送出一次回報_不等定時() {
    out_and_back(".claude.json", claude_file("me@x.test"), Some("{\"numStartups\":3}"), |h| Target::claude(h.into(), None), claude_of).await;
}

#[tokio::test]
async fn _6956_codex_登出再登入_各當下送出一次回報_不等定時() {
    out_and_back(".codex/auth.json", codex_file("me@x.test", "A"), None, |h| Target::codex(h.join(".codex")), codex_of).await;
}

#[tokio::test]
async fn _6956_grok_登出再登入_各當下送出一次回報_不等定時() {
    out_and_back(".grok/auth.json", grok_file("me@x.test", "A"), Some("{}"), |h| Target::grok(h.into()), grok_of).await;
}

#[tokio::test]
async fn _6956_還沒有資料夾也不漏_第一次登入就送() {
    let bench = Bench::start(tempfile::tempdir().unwrap(), |h| Target::codex(h.join(".codex")), codex_of).await;
    assert_eq!(bench.reports(1).await, [Emails::new()], "沒裝也不會一直送");
    put(&bench.home.path().join(".codex/auth.json"), &codex_file("me@x.test", "A"));
    assert_eq!(bench.reports(2).await, [Emails::new(), vec!["me@x.test".to_string()]]);
}

#[tokio::test]
async fn _6956_整個資料夾刪掉再建回來_還盯得到() {
    let home = tempfile::tempdir().unwrap();
    put(&home.path().join(".grok/auth.json"), &grok_file("me@x.test", "A"));
    let bench = Bench::start(home, |h| Target::grok(h.into()), grok_of).await;
    std::fs::remove_dir_all(bench.home.path().join(".grok")).unwrap();
    assert_eq!(bench.reports(2).await.len(), 2, "刪掉就是登出");
    put(&bench.home.path().join(".grok/auth.json"), &grok_file("me@x.test", "B"));
    assert_eq!(bench.reports(3).await.last().unwrap(), &vec!["me@x.test".to_string()]);
}

#[tokio::test]
async fn _6956_只是換新憑證_帳號沒變就不多送() {
    let home = tempfile::tempdir().unwrap();
    put(&home.path().join(".codex/auth.json"), &codex_file("me@x.test", "A"));
    let bench = Bench::start(home, |h| Target::codex(h.join(".codex")), codex_of).await;
    put(&bench.home.path().join(".codex/auth.json"), &codex_file("me@x.test", "B"));
    bench.quiet().await;
    assert_eq!(bench.reports(1).await.len(), 1);
}

#[test]
fn _6956_登入檔壞掉是讀不到_不是沒登入_記錄不帶檔案內容() {
    let d = tempfile::tempdir().unwrap();
    let (codex, grok) = (d.path().join(".codex"), d.path().to_path_buf());
    assert_eq!((crate::codex_accounts::login_state(&codex), crate::grok_accounts::login_state(&grok)), (Login::NotLoggedIn, Login::NotLoggedIn));
    put(&codex.join("auth.json"), "{\"tokens\":\"FAKE-SECRET");
    put(&grok.join(".grok/auth.json"), "{\"k\":\"FAKE-SECRET");
    for (who, now) in [("Codex", crate::codex_accounts::login_state(&codex)), ("Grok", crate::grok_accounts::login_state(&grok))] {
        let Login::Unreadable(why) = now else { panic!("{who} 壞檔不能當成沒登入") };
        let line = change_line(who, &Change::Unreadable(why));
        assert!(line.contains("讀不到") && !line.contains("FAKE"), "{line}");
    }
    for who in ["Codex", "Grok"] {
        assert!(!change_line(who, &Change::Email("me@x.test".into())).contains("me@x.test"), "{who} 的帳號不寫進記錄");
    }
}

#[test]
fn _6956_剛登入還沒進帳號庫的_grok_也回報_進了庫不重複() {
    let d = tempfile::tempdir().unwrap();
    put(&d.path().join(".grok/auth.json"), &grok_file("me@x.test", "A"));
    let of = |home: &Path| crate::grok_accounts::list_with_login(home).into_iter().map(|a| (a.email, a.current)).collect::<Vec<_>>();
    assert_eq!(of(d.path()), [("me@x.test".to_string(), true)]);
    crate::grok_accounts::save_current(d.path()).unwrap();
    assert_eq!(of(d.path()), [("me@x.test".to_string(), true)]);
}

#[test]
fn _6956_自己讀登入檔不會又叫自己再讀一次() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let d = tempfile::tempdir().unwrap();
    let path = d.path().join(".claude.json");
    put(&path, &claude_file("me@x.test"));
    let reads = Arc::new(AtomicUsize::new(0));
    let (count, file) = (reads.clone(), path.clone());
    let read = move || {
        count.fetch_add(1, Ordering::SeqCst);
        read_login(&file)
    };
    let _h = start_target(Target { who: "Claude", file: ".claude.json", dirs: vec![d.path().into()], read: Box::new(read) }, SETTLE, |_| {}).unwrap();
    put(&path, &claude_file("you@x.test"));
    std::thread::sleep(SETTLE * 20);
    assert!((2..=3).contains(&reads.load(Ordering::SeqCst)), "開頭一次、改了一次，讀完就停");
}
