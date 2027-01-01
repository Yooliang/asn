use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};

struct Pc {
    _d: tempfile::TempDir,
    at: Shelf,
}

fn pc() -> Pc {
    let d = tempfile::tempdir().unwrap();
    let at = Shelf { codex: d.path().join(".codex"), home: d.path().to_path_buf() };
    std::fs::create_dir_all(&at.codex).unwrap();
    Pc { _d: d, at }
}

fn login(email: &str, turn: &str) -> String {
    let id = URL_SAFE_NO_PAD.encode(format!(r#"{{"email":"{email}","https://api.openai.com/auth":{{"chatgpt_plan_type":"plus"}}}}"#));
    format!(r#"{{"auth_mode":"chatgpt","OPENAI_API_KEY":null,"tokens":{{"id_token":"e30.{id}.FAKE","access_token":"FAKE-A-{turn}","refresh_token":"FAKE-R-{turn}","account_id":"FAKE-{email}"}},"last_refresh":"2026-12-27T00:00:00Z"}}"#)
}

impl Pc {
    fn sign_in(&self, email: &str, turn: &str) {
        std::fs::write(self.at.auth(), login(email, turn)).unwrap();
    }
    fn live(&self) -> String {
        std::fs::read_to_string(self.at.auth()).unwrap()
    }
    fn saved(&self, email: &str) -> String {
        std::fs::read_to_string(auth_file(&self.at.dir_of(email))).unwrap()
    }
    fn go(&self, email: &str) -> Result<SwitchOutcome, String> {
        switch_to(&self.at, email, Duration::ZERO)
    }
}

pub(crate) struct Here(Pc);

impl Here {
    pub(crate) fn with(saved: &[&str]) -> Here {
        let p = pc();
        for email in saved {
            p.sign_in(email, "1");
            keep(&p.at).unwrap();
        }
        TEST_SHELF.set(Some(p.at.clone()));
        crate::launch::codex_open::desk::TEST_MANAGE.set(Some(true));
        Here(p)
    }
    pub(crate) fn signed_in(&self) -> String {
        self.0.at.who().unwrap().unwrap().email
    }
}

impl Drop for Here {
    fn drop(&mut self) {
        TEST_SHELF.set(None);
        crate::launch::codex_open::desk::TEST_MANAGE.set(None);
    }
}

#[test]
fn _1917_codex_帳號_登入過的都記住_切過去再切回來都是最新的登入() {
    let p = pc();
    assert_eq!(keep(&p.at), Ok(AutoOutcome::Nothing));
    p.sign_in("a@x.test", "1");
    assert_eq!(keep(&p.at), Ok(AutoOutcome::Added("a@x.test".into())));
    p.sign_in("b@x.test", "1");
    keep(&p.at).unwrap();
    p.sign_in("b@x.test", "2");
    let out = p.go("A@x.test").unwrap();
    assert!(out.email == "a@x.test" && out.notice.contains("重開"), "{out:?}");
    assert_eq!(p.live(), login("a@x.test", "1"));
    assert_eq!(p.saved("b@x.test"), login("b@x.test", "2"), "切走前存的是剛換新的那一份");
    let seen: Vec<(String, bool)> = list(&p.at).into_iter().map(|a| (a.email, a.current)).collect();
    assert_eq!(seen, [("a@x.test".into(), true), ("b@x.test".into(), false)]);
    p.go("b@x.test").unwrap();
    assert_eq!(p.live(), login("b@x.test", "2"));
    assert_eq!(p.go("b@x.test").unwrap().notice, "目前就是這個帳號");
}

#[test]
fn _1917_codex_帳號_切不得的都講原因_而且不動現在的登入() {
    let p = pc();
    p.sign_in("a@x.test", "1");
    keep(&p.at).unwrap();
    p.sign_in("b@x.test", "1");
    keep(&p.at).unwrap();
    let still = |why: Result<SwitchOutcome, String>, want: &str| {
        assert_eq!(why, Err(want.to_string()));
        assert_eq!(p.live(), login("b@x.test", "1"));
    };
    still(p.go("nobody@x.test"), not_saved_text());
    std::fs::write(p.at.codex.join("config.toml"), "cli_auth_credentials_store = \"keyring\"\n").unwrap();
    still(p.go("a@x.test"), keyring_text());
    std::fs::write(p.at.codex.join("config.toml"), "cli_auth_credentials_store = \"auto\"\n").unwrap();
    put(&auth_file(&p.at.dir_of("c@x.test")), login("z@x.test", "1").as_bytes()).unwrap();
    still(p.go("c@x.test"), mixed_text());
    assert_eq!(list(&p.at).len(), 2, "對不上的不列");
    let key = r#"{"auth_mode":"apikey","OPENAI_API_KEY":"FAKE-KEY"}"#;
    std::fs::write(p.at.auth(), key).unwrap();
    assert_eq!(p.go("a@x.test"), Err(api_key_text().into()));
    assert_eq!(p.live(), key);
}

#[test]
fn _1917_codex_帳號_切完被開著的視窗寫回去_不報成功() {
    let p = pc();
    p.sign_in("a@x.test", "1");
    keep(&p.at).unwrap();
    p.sign_in("b@x.test", "1");
    let (auth, back) = (p.at.auth(), login("b@x.test", "3"));
    let other = std::thread::spawn(move || {
        while !std::fs::read_to_string(&auth).is_ok_and(|t| t.contains("a@x.test") || t.contains("FAKE-a@")) {
            std::thread::sleep(Duration::from_millis(2));
        }
        std::fs::write(&auth, back).unwrap();
    });
    assert_eq!(switch_to(&p.at, "a@x.test", Duration::from_millis(400)), Err(taken_back_text().into()));
    other.join().unwrap();
}

#[cfg(unix)]
#[test]
fn _1917_codex_帳號_存的檔只有本人讀得到_說明和清單不帶登入內容() {
    use std::os::unix::fs::PermissionsExt;
    let p = pc();
    p.sign_in("a@x.test", "1");
    keep(&p.at).unwrap();
    p.sign_in("b@x.test", "1");
    let out = p.go("a@x.test").unwrap();
    let mode = |f: &Path| std::fs::metadata(f).unwrap().permissions().mode() & 0o777;
    for f in [p.at.auth(), p.at.backup(), auth_file(&p.at.dir_of("a@x.test")), auth_file(&p.at.dir_of("b@x.test"))] {
        assert_eq!(mode(&f), 0o600, "{}", f.display());
    }
    assert_eq!(mode(&p.at.dir_of("b@x.test")), 0o700);
    assert!(!format!("{out:?}{:?}", list(&p.at)).contains("FAKE"));
}

#[test]
fn _1917_codex_帳號_入口沒開就不列也不切() {
    crate::launch::codex_open::desk::TEST_MANAGE.set(Some(false));
    assert!(saved_here().is_empty());
    assert_eq!(local_switch("a@x.test"), Err(not_on_text().into()));
    crate::launch::codex_open::desk::TEST_MANAGE.set(None);
}
