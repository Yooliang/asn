use super::*;
use serde_json::json;
use std::fs;

fn refused(code: &str) -> Result<Value, CallErr> {
    Err(CallErr { code: code.into(), text: super::super::error_text(code) })
}
fn offline() -> Result<Value, CallErr> {
    Err(CallErr { code: String::new(), text: "連不上後台，請檢查網路".into() })
}

#[test]
fn 別人的帳號登入_擋住_重開還是擋住_換回本人才放行() {
    let d = tempfile::tempdir().unwrap();
    let d = d.path();
    assert_eq!(after_claim(d, "甲", Ok(json!({"ok": true}))).unwrap().state, "bound");
    assert!(!blocked(d));
    assert_eq!(after_claim(d, "乙", refused("already_claimed")).unwrap().state, "other_account");
    assert!(blocked(d), "關掉再開，記號還在");
    assert_eq!(after_claim(d, "乙", offline()).unwrap_err(), "連不上後台，請檢查網路", "擋住時斷線也不能進去");
    assert!(blocked(d));
    assert_eq!(after_claim(d, "甲", Ok(json!({"already": true}))).unwrap().state, "arrived", "畫面照這個清掉上一位留在瀏覽器裡的");
    assert_eq!(after_claim(d, "甲", Ok(json!({"already": true}))).unwrap().state, "bound");
    assert!(!blocked(d));
}

#[test]
fn 登入的不是上次那位_還沒對過就先留在登入畫面() {
    let d = tempfile::tempdir().unwrap();
    let d = d.path();
    assert!(!last_is_other(d, "乙"), "沒有紀錄的舊安裝照舊");
    after_claim(d, "甲", Ok(json!({}))).unwrap();
    assert!(!last_is_other(d, "甲"));
    assert!(last_is_other(d, "乙"));
    after_claim(d, "乙", Ok(json!({}))).unwrap();
    assert!(!last_is_other(d, "乙"));
}

fn signed_in(d: &Path, email: &str) -> AuthState {
    let auth = AuthState::new(crate::auth::default_store(d));
    auth.seed_shot_session(email);
    auth
}
fn body_of(cmd: &str) -> &'static str {
    let src = if cmd.starts_with("auth_projects_") { include_str!("projects.rs") } else { include_str!("../account.rs") };
    let body = &src[src.find(&format!("pub async fn {cmd}(")).unwrap()..];
    &body[..body.find("\n}").unwrap()]
}

#[test]
fn 登入的是別人_還沒認領成功_帳號設定不讀不寫_也要回登入畫面() {
    let d = tempfile::tempdir().unwrap();
    let d = d.path();
    let (a, b) = (signed_in(d, "a@example.com"), signed_in(d, "b@example.com"));
    let nobody = AuthState::new(crate::auth::default_store(d));
    let net = |auth: &AuthState| after_claim(d, &owner_of(auth), offline());
    assert!(!held(d, &b) && !back_to_login(d, &b, &net(&b)), "沒有紀錄的舊安裝照舊");
    after_claim(d, &owner_of(&a), Ok(json!({}))).unwrap();
    assert!(!held(d, &a) && !held(d, &nobody));
    assert!(own(d, &a).is_ok() && !back_to_login(d, &a, &net(&a)), "本人斷線照常用");
    assert!(held(d, &b));
    assert!(own(d, &b).is_err() && back_to_login(d, &b, &net(&b)));
    let other = after_claim(d, &owner_of(&b), refused("already_claimed"));
    assert!(back_to_login(d, &b, &other));
    assert!(held(d, &nobody) && own(d, &nobody).is_err());
}

#[test]
fn 認領出錯_不是本人就先回登入畫面_錯誤照樣回報() {
    let d = tempfile::tempdir().unwrap();
    let d = d.path();
    let (a, b) = (signed_in(d, "a@example.com"), signed_in(d, "b@example.com"));
    after_claim(d, &owner_of(&a), Ok(json!({}))).unwrap();
    let run = |auth: &AuthState, bound: Result<BindOutcome, String>, reopen| {
        let went = std::cell::Cell::new(false);
        let out = crate::rt::block_on_oneshot(settle(d, auth, bound, reopen, || async { went.set(true) })).unwrap();
        (went.get(), out.map(|o| o.state))
    };
    fn err<T>() -> Result<T, String> {
        Err("連不上".into())
    }
    assert_eq!(run(&b, err(), Some(true)), (true, err()));
    assert_eq!(run(&a, err(), Some(true)), (false, err()), "本人斷線：只報錯，不回登入畫面");
    assert_eq!(run(&b, err(), None), (false, err()));
    let claimed = |state| Ok(BindOutcome { state, note: String::new(), restart_failed: None });
    assert_eq!(run(&a, claimed("other_account"), Some(true)), (true, Ok("other_account")));
    assert_eq!(run(&a, claimed("claimed"), Some(true)), (false, Ok("claimed")));
}

#[test]
fn 認領的結果都先對過上次是誰_六個帳號設定指令先看是不是本人() {
    let bind = body_of("bind_this");
    assert!(bind.contains("switch::note_node(auth, &identity::relay_home(), &id);"), "新建的也要記是誰的");
    assert!(bind.contains("switch::claimed(") && !bind.contains("claim_outcome("));
    let entry = body_of("auth_bind");
    assert!(entry.contains("let bound = bind_this(&app, &auth).await;"), "認領的錯誤要交給 settle，不能先回報");
    assert!(entry.contains("let bound = if reopen == Some(true) { bound } else { switch::into_own(&app, &auth, bound).await };"), "在設定頁登入先回登入畫面，換節點只在登入畫面做");
    assert!(entry.contains("switch::settle(&app.data_dir, &auth, bound, reopen, || switch::reopen_at_login(&app, &handle))"));
    for cmd in ["auth_device_prefs_get", "auth_device_prefs_set", "auth_chat_pins_get", "auth_chat_pins_set", "auth_projects_get", "auth_projects_set"] {
        assert_eq!(body_of(cmd).lines().nth(1).unwrap().trim(), "switch::own(&app.data_dir, &auth)?;", "{cmd}");
    }
}

#[test]
fn 登入畫面的接線_安卓重開不了就重新載入() {
    let reopen = include_str!("account_switch.rs");
    let reopen = &reopen[reopen.find("pub async fn reopen_at_login(").unwrap()..];
    assert!(reopen.contains("filter(|_| failed || cfg!(target_os = \"android\"))"));
}

#[test]
fn 登出不忘記上次是誰() {
    let body = body_of("auth_logout");
    assert!(!body.contains("switch::"), "登出後別的帳號登入時，連不上後台也要認得出不是同一位");
}

#[test]
fn 連不上後台_本人照常進去_不是上次那位就不放行() {
    let d = tempfile::tempdir().unwrap();
    let d = d.path();
    assert_eq!(after_claim(d, "甲", offline()).unwrap().state, "pending", "沒有紀錄的舊安裝照舊");
    after_claim(d, "甲", Ok(json!({}))).unwrap();
    assert_eq!(after_claim(d, "甲", offline()).unwrap().state, "pending");
    assert!(after_claim(d, "乙", offline()).is_err());
    assert_eq!(after_claim(d, "甲", refused("tenant_not_yours")).unwrap().state, "pending");
}

struct Pc {
    d: tempfile::TempDir,
    backend: std::cell::RefCell<Vec<(String, String, String)>>,
    made: std::cell::Cell<usize>,
    cut: std::cell::Cell<&'static str>,
}

impl Pc {
    fn new() -> Pc {
        let pc = Pc { d: tempfile::tempdir().unwrap(), backend: Default::default(), made: Default::default(), cut: std::cell::Cell::new("") };
        fs::create_dir_all(pc.at()).unwrap();
        pc
    }
    fn at(&self) -> std::path::PathBuf {
        self.d.path().join("tw.yooliang.asn")
    }
    fn home(&self) -> std::path::PathBuf {
        self.d.path().join(".asn")
    }
    fn node(&self) -> String {
        fs::read_to_string(self.home().join("node")).unwrap_or_default()
    }
    fn open(&self) -> std::path::PathBuf {
        let node = self.node();
        let work = if node.is_empty() { Default::default() } else { identity::work_dir(&self.home(), &node) };
        own_data::at_startup(&self.at(), &work, &node).0
    }
    fn claim(&self, email: &str, key: String) -> Result<Value, CallErr> {
        if self.cut.get() == "claim" {
            return offline();
        }
        match self.backend.borrow().iter().find(|(_, _, k)| *k == key) {
            Some((_, owner, _)) if owner == email => Ok(json!({"already": true})),
            Some(_) => refused("already_claimed"),
            None => refused("invalid_key"),
        }
    }
    fn create(&self, email: &str) -> Result<(String, String), String> {
        if self.cut.get() == "create" {
            return Err("連不上".into());
        }
        self.made.set(self.made.get() + 1);
        let key = format!("key-{}", self.made.get());
        let mut nodes = self.backend.borrow_mut();
        let id = nodes.iter().find(|(_, owner, _)| owner == email).map_or_else(|| format!("node{}", self.made.get()), |(id, _, _)| id.clone());
        nodes.retain(|(old, _, _)| *old != id);
        nodes.push((id.clone(), email.into(), key.clone()));
        Ok((id, key))
    }
    fn login(&self, dir: &Path, email: &str) -> Result<&'static str, String> {
        let auth = signed_in(dir, email);
        if self.node().is_empty() {
            let (id, key) = self.create(email)?;
            note_node(&auth, &self.home(), &id);
            write_node_files(&self.home(), &id, &key, |_| true)?;
            return Ok("created");
        }
        let now = self.node();
        let bound = claimed(dir, &self.home(), &auth, &now, self.claim(email, identity::read_key(&self.home(), &now, None)?))?;
        if bound.state != "other_account" {
            return Ok(bound.state);
        }
        crate::rt::block_on_oneshot(switch_to(dir, &self.home(), &now, &auth, |key| async move { self.claim(email, key) }, || async { self.create(email) })).unwrap()?;
        Ok("moved")
    }
    fn sit(&self, email: &str) -> std::path::PathBuf {
        for _ in 0..3 {
            let dir = self.open();
            if ["bound", "arrived"].contains(&self.login(&dir, email).unwrap()) {
                return dir;
            }
        }
        panic!("{email} 換不進來");
    }
}

#[test]
fn _9046_來回換三次_兩個人的對話和金鑰都在_後台各自只有一個節點() {
    let pc = Pc::new();
    fs::write(pc.at().join("對話.txt"), "甲本來的對話").unwrap();
    let jia = pc.sit("jia@example.com");
    assert_eq!(fs::read_to_string(jia.join("對話.txt")).unwrap(), "甲本來的對話");
    let yi = pc.sit("yi@example.com");
    assert!(jia != yi && fs::read_dir(&yi).unwrap().next().is_none(), "乙是全新的開始");
    fs::write(yi.join("對話.txt"), "乙的對話").unwrap();
    let keys = || pc.backend.borrow().clone();
    let first = keys();
    for n in 0..3 {
        fs::write(jia.join("對話.txt"), format!("甲第 {n} 次")).unwrap();
        assert_eq!(pc.sit("jia@example.com"), jia);
        assert_eq!(fs::read_to_string(jia.join("對話.txt")).unwrap(), format!("甲第 {n} 次"));
        assert_eq!(pc.sit("yi@example.com"), yi);
        assert_eq!(fs::read_to_string(yi.join("對話.txt")).unwrap(), "乙的對話");
    }
    assert_eq!((keys().len(), pc.made.get(), keys()), (2, 2, first), "用留著的金鑰換回來，不重建也不換金鑰");
    assert_eq!(fs::read_to_string(pc.at().join("對話.txt")).unwrap(), "甲本來的對話", "原位那份也不刪");
}

#[test]
fn _9046_換到一半斷網_留在原本的節點_兩個人的資料都沒動_連上了再進去() {
    let pc = Pc::new();
    fs::write(pc.at().join("對話.txt"), "甲的對話").unwrap();
    let jia = pc.sit("jia@example.com");
    let before = pc.node();
    pc.cut.set("create");
    assert!(pc.login(&jia, "yi@example.com").is_err());
    let yi_auth = signed_in(&jia, "yi@example.com");
    assert!(held(&jia, &yi_auth) && pc.node() == before, "留在登入畫面，節點沒換");
    assert_eq!(pc.open(), jia, "重開也還是原本的");
    pc.cut.set("");
    let yi = pc.sit("yi@example.com");
    assert!(!held(&yi, &yi_auth));
    let back = pc.node();
    pc.cut.set("claim");
    assert!(pc.login(&yi, "jia@example.com").is_err(), "連不上，不能當成金鑰壞了去重建");
    assert_eq!((pc.node(), pc.made.get()), (back, 2));
    pc.cut.set("");
    assert_eq!(pc.sit("jia@example.com"), jia);
    assert_eq!(fs::read_to_string(jia.join("對話.txt")).unwrap(), "甲的對話");
}

#[test]
fn _9046_留著的金鑰不能用了_請後台重發_拿到新編號也接回原本的對話() {
    let pc = Pc::new();
    fs::write(pc.at().join("對話.txt"), "甲的對話").unwrap();
    let jia = pc.sit("jia@example.com");
    fs::write(jia.join("對話.txt"), "甲後來的對話").unwrap();
    pc.sit("yi@example.com");
    pc.backend.borrow_mut().iter_mut().filter(|(_, owner, _)| owner == "jia@example.com").for_each(|(_, _, key)| *key = "換過了".into());
    assert_eq!(pc.sit("jia@example.com"), jia, "同一個編號、新金鑰");
    pc.sit("yi@example.com");
    pc.backend.borrow_mut().retain(|(_, owner, _)| owner != "jia@example.com");
    let again = pc.sit("jia@example.com");
    assert_ne!(again, jia);
    assert_eq!(fs::read_to_string(again.join("對話.txt")).unwrap(), "甲後來的對話");
    assert_eq!(fs::read_to_string(jia.join("對話.txt")).unwrap(), "甲後來的對話", "舊的那份留著");
}

#[test]
fn _9046_後台暫時有問題就停下來_不重建_金鑰不認得才往下找() {
    let ask = |code: &'static str| {
        let keys = |n: &str| (n != "沒金鑰").then(|| n.to_string());
        let nodes = ["沒金鑰".to_string(), "第一個".into(), "第二個".into()];
        crate::rt::block_on_oneshot(kept_node(&nodes, keys, |key| async move { if key == "第二個" { Ok(json!({})) } else { refused(code) } })).unwrap()
    };
    for code in ["", "internal", "rate_limited", "unauthorized", "tenant_inactive"] {
        assert!(ask(code).is_err(), "{code}");
    }
    for code in ["invalid_key", "already_claimed", "tenant_not_yours", "not_found"] {
        assert_eq!(ask(code).unwrap().as_deref(), Some("第二個"), "{code}");
    }
}

#[test]
fn _9046_上次是誰記得住_記不下來就不往下換() {
    let pc = Pc::new();
    let (at, home) = (pc.at(), pc.home());
    fs::create_dir_all(&home).unwrap();
    after_claim(&at, "甲", Ok(json!({}))).unwrap();
    fs::create_dir_all(home.join("people.json")).unwrap();
    let auth = signed_in(&at, "yi@example.com");
    assert!(claimed(&at, &home, &auth, "node1", refused("already_claimed")).is_err());
    assert!(last_is_other(&at, "乙"), "上次是誰還在，下次再試");
    fs::remove_dir(home.join("people.json")).unwrap();
    assert_eq!(claimed(&at, &home, &auth, "node1", refused("already_claimed")).unwrap().state, "other_account");
    assert_eq!(people::nodes_of(&home, Some("甲")), ["node1"]);
    claimed(&at, &home, &auth, "node2", Ok(json!({}))).unwrap();
    assert_eq!(people::nodes_of(&home, who(&auth).as_deref()), ["node2"], "後台說是他的就記下來");
}

#[test]
fn _9046_什麼時候才換節點_其他情況各自停在哪裡() {
    let bound = |state| Ok(BindOutcome { state, note: "原因".into(), restart_failed: None });
    let now = || Now { left: false, shot: false, held: true, from_env: false, apart: true };
    let said = |now: Now, bound| stop(&now, bound).map(|r| r.map(|o| o.state));
    assert_eq!(said(now(), bound("other_account")), None, "這時才往下換");
    assert_eq!(said(Now { from_env: true, ..now() }, bound("other_account")), Some(Err(ENV_ID_TEXT.into())));
    assert!(said(Now { apart: false, ..now() }, bound("other_account")).unwrap().unwrap_err().contains("別的帳號"), "資料夾沒分開就不換");
    assert_eq!(said(Now { shot: true, ..now() }, bound("other_account")), Some(Ok("other_account")));
    assert_eq!(said(now(), bound("arrived")), Some(Ok("arrived")));
    assert_eq!(said(now(), bound("pending")), Some(Err("原因".into())), "進名單又會被趕回來，留在這裡講原因");
    assert_eq!(said(Now { held: false, ..now() }, bound("pending")), Some(Ok("pending")));
    assert_eq!(said(now(), Err("連不上".into())), Some(Err("連不上".into())));
    for b in [bound("bound"), bound("other_account"), Err("連不上".into())] {
        assert_eq!(said(Now { left: true, ..now() }, b), Some(Ok("created")), "換好還沒重開：只等重開，不進名單");
    }
    let src = crate::settings::src_scan::prod_source(include_str!("account_switch.rs"));
    let body = |f: &str| src[src.find(f).unwrap()..].split("\n}\n").next().unwrap().to_string();
    assert!(body("pub fn held(").contains("LEFT.load(Ordering::SeqCst) ||"));
    let own = body("pub async fn into_own(");
    assert!(own.contains("apart: own_data::active()") && own.find("switch_to(").unwrap() < own.find("LEFT.store(true").unwrap());
}

#[test]
fn _9046_更新的時候已經停在別人登入_不知道前一位是誰_他回來還是接得上() {
    let pc = Pc::new();
    let jia = pc.sit("jia@example.com");
    fs::write(jia.join("對話.txt"), "甲的對話").unwrap();
    save(&pc.at().join(OWNER_FILE), &Owner::Other).unwrap();
    fs::remove_file(pc.home().join("people.json")).unwrap();
    pc.sit("yi@example.com");
    assert_eq!((pc.sit("jia@example.com"), pc.made.get()), (jia, 2), "用原位記的那個節點接回來，沒有多建");
}

#[test]
fn _9046_沒有電子郵件的登入不算同一個人() {
    let pc = Pc::new();
    let auth = signed_in(&pc.at(), "yi@example.com");
    after_claim(&pc.at(), &crate::attach_cache::owner_key(None), Ok(json!({}))).unwrap();
    claimed(&pc.at(), &pc.home(), &auth, "node1", refused("already_claimed")).unwrap();
    assert!(!pc.home().join("people.json").exists());
}

#[test]
fn _9046_前一個人的節點已經被移除_乙還是換得進去_甲自己的照舊() {
    let pc = Pc::new();
    let jia = pc.sit("jia@example.com");
    pc.backend.borrow_mut().clear();
    assert_eq!(pc.login(&jia, "jia@example.com").unwrap(), "pending", "本人照舊，不換節點");
    let yi = pc.sit("yi@example.com");
    assert_ne!(yi, jia);
    pc.sit("jia@example.com");
}
