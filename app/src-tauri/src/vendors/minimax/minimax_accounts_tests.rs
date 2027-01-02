use super::*;
use serde_json::json;

struct Pc {
    _d: tempfile::TempDir,
    at: Shelf,
}

fn pc() -> Pc {
    let d = tempfile::tempdir().unwrap();
    let at = Shelf { mcode: d.path().join(".minimax"), home: d.path().to_path_buf(), wait: Duration::from_millis(120) };
    Pc { _d: d, at }
}

fn pair(who: &str, turn: &str, generation: u64, region: &str) -> [(&'static str, String); 2] {
    let record = json!({"schemaVersion": 1, "accessToken": format!("FAKE-A-{who}-{turn}"), "refreshToken": format!("FAKE-R-{who}-{turn}"), "tokenType": "Bearer", "clientId": "mcode-public", "scopes": ["agent.default"], "audience": "agent-backend", "expiresAtMs": 1, "generation": generation, "loginEpoch": "e", "subject": format!("s-{who}"), "accountId": format!("a-{who}")});
    let auth = json!({"schemaVersion": 1, "records": {format!("com.minimax.mcode.oauth.prod.{region}\u{0}FAKE"): record}});
    let state = json!({"schemaVersion": 2, "status": "authenticated", "storeKind": "file", "buildEnv": "prod", "region": region, "generation": generation});
    [("auth.json", auth.to_string()), ("auth-state.json", state.to_string())]
}

impl Pc {
    fn folder(&self, region: &str) -> PathBuf {
        self.at.mcode.join("auth/prod").join(region).join("mcode-public")
    }
    fn write(&self, region: &str, file: &str, text: &str) {
        std::fs::create_dir_all(self.folder(region)).unwrap();
        std::fs::write(self.folder(region).join(file), text).unwrap();
    }
    fn sign_in(&self, who: &str, turn: &str, generation: u64) {
        self.sign_in_at("en", who, turn, generation);
    }
    fn sign_in_at(&self, region: &str, who: &str, turn: &str, generation: u64) {
        for (name, text) in pair(who, turn, generation, region) {
            self.write(region, name, &text);
        }
    }
    fn live(&self, region: &str) -> [String; 2] {
        ["auth.json", "auth-state.json"].map(|n| std::fs::read_to_string(self.folder(region).join(n)).unwrap())
    }
    fn go(&self, email: &str) -> Result<SwitchOutcome, String> {
        switch_to(&self.at, email)
    }
    fn two() -> Pc {
        let p = pc();
        p.sign_in("a", "1", 7);
        name_current(&p.at, "A@x.test").unwrap();
        p.sign_in("b", "1", 3);
        name_current(&p.at, "b@x.test").unwrap();
        p
    }
    fn choose(&self, region: &str) {
        let chosen = self.at.mcode.join("preferences/mcode-region.json");
        std::fs::create_dir_all(chosen.parent().unwrap()).unwrap();
        std::fs::write(chosen, json!({"version": 1, "regions": {"prod": region}, "updatedAtMs": 5}).to_string()).unwrap();
    }
    fn two_regions() -> Pc {
        let p = pc();
        p.choose("cn");
        p.sign_in_at("cn", "b", "1", 1);
        name_current(&p.at, "b@x.test").unwrap();
        p.choose("en");
        p.sign_in("a", "1", 1);
        name_current(&p.at, "a@x.test").unwrap();
        p
    }
}

pub(crate) struct Here(Pc);

impl Here {
    pub(crate) fn two() -> Here {
        let p = Pc::two();
        TEST_SHELF.set(Some(p.at.clone()));
        Here(p)
    }
    pub(crate) fn signed_in(&self) -> Option<String> {
        list(&self.0.at).saved.into_iter().find(|a| a.current).map(|a| a.email)
    }
}

impl Drop for Here {
    fn drop(&mut self) {
        TEST_SHELF.set(None);
    }
}

fn texts(who: &str, turn: &str, generation: u64, region: &str) -> [String; 2] {
    pair(who, turn, generation, region).map(|(_, text)| text)
}

#[test]
fn _9272_minimax_帳號_兩份檔一起換_切走前存的是最新的那一份() {
    let p = Pc::two();
    p.sign_in("b", "2", 4);
    assert_eq!(keep(&p.at), Ok(AutoOutcome::Updated("b@x.test".into())));
    p.sign_in("b", "3", 5);
    let out = p.go("a@x.test").unwrap();
    assert!(out.email == "a@x.test" && out.notice.contains("重開"), "{out:?}");
    assert_eq!(p.live("en"), texts("a", "1", 7, "en"));
    let seen: Vec<_> = list(&p.at).saved.into_iter().map(|a| (a.email, a.current)).collect();
    assert_eq!(seen, [("a@x.test".into(), true), ("b@x.test".into(), false)]);
    p.go("b@x.test").unwrap();
    assert_eq!(p.live("en"), texts("b", "3", 5, "en"));
    assert_eq!(p.go("b@x.test").unwrap().notice, fixed("zh-Hant", "codex_account.already").to_string());
    assert!(!p.folder("en").join("auth.lock.lock").exists(), "用完要放開它的鎖");
}

#[test]
fn _9272_minimax_帳號_登入檔沒有_email_要先填_沒填不給換走() {
    let p = pc();
    assert_eq!(list(&p.at), MiniMaxAccounts { on: true, needs_email: false, renewing: false, saved: vec![] });
    assert_eq!(name_current(&p.at, "a@x.test"), Err(fixed("zh-Hant", "minimax_account.not_signed_in").to_string()));
    p.sign_in("a", "1", 1);
    assert!(list(&p.at).needs_email);
    assert_eq!((keep(&p.at), name_current(&p.at, "不是信箱")), (Ok(AutoOutcome::Nothing), Err(fixed("zh-Hant", "codex_account.bad_email").to_string())));
    assert_eq!(name_current(&p.at, "a@x.test"), Ok("a@x.test".into()));
    assert!(!list(&p.at).needs_email);
    assert!(name_current(&p.at, "other@x.test").unwrap_err().contains("a@x.test"));
    p.sign_in("b", "1", 1);
    assert_eq!(name_current(&p.at, "a@x.test"), Err(fixed("zh-Hant", "minimax_account.taken").to_string()));
    assert_eq!(p.go("a@x.test"), Err(fixed("zh-Hant", "minimax_account.name_first").to_string()));
    assert_eq!(p.live("en"), texts("b", "1", 1, "en"));
}

#[test]
fn _9272_minimax_帳號_它正在更新登入_或鎖被占住_都不動() {
    let p = Pc::two();
    let before = p.live("en");
    let lock = p.folder("en").join("auth.lock.lock");
    std::fs::create_dir(&lock).unwrap();
    assert_eq!(p.go("a@x.test"), Err(fixed("zh-Hant", "minimax_account.busy").to_string()));
    assert!(lock.exists(), "別人的鎖不能拿掉");
    std::fs::remove_dir(&lock).unwrap();
    assert_eq!(p.live("en"), before);
    let [_, state] = &before;
    for status in ["refreshing", "authorizing"] {
        let mut s: serde_json::Value = serde_json::from_str(state).unwrap();
        s["status"] = json!(status);
        s["authorization"] = json!({"leaseExpiresAtMs": crate::heartbeat::now_ms() + 60_000});
        p.write("en", "auth-state.json", &s.to_string());
        assert_eq!(p.go("a@x.test"), Err(fixed("zh-Hant", "minimax_account.busy").to_string()), "{status}");
        assert_eq!(p.live("en")[1], s.to_string());
        let seen = list(&p.at);
        assert_eq!((seen.renewing, seen.needs_email, seen.saved.iter().any(|a| a.current)), (true, false, false), "{status}");
    }
    p.write("en", "auth-state.json", state);
    assert!(!list(&p.at).renewing);
}

fn backups(p: &Pc) -> Vec<String> {
    let dir = p.at.backup("");
    let mut all: Vec<String> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|f| std::fs::read_to_string(f.path()).unwrap()).collect();
    all.sort();
    all
}

#[test]
fn _9272_minimax_帳號_對不上的登入_換掉前整份留底_庫裡壞掉的不列() {
    let p = Pc::two();
    p.write("en", "auth.json", &texts("b", "新的", 9, "en")[0]);
    assert_eq!(list(&p.at).saved.iter().filter(|a| a.current).count(), 0);
    assert_eq!(p.go("a@x.test").unwrap().email, "a@x.test");
    let kept = backups(&p);
    assert!(kept.len() == 1 && kept[0].contains("FAKE-R-b-新的"), "{}", kept.len());
    let (_, other) = read(&p.at.file_of("b@x.test")).unwrap();
    write(&p.at.file_of("c@x.test"), &Kept { email: "b@x.test".into(), login: other }).unwrap();
    std::fs::write(p.at.file_of("b@x.test"), "{壞").unwrap();
    assert_eq!(list(&p.at).saved.len(), 1);
    for email in ["b@x.test", "c@x.test", "nobody@x.test"] {
        assert_eq!(p.go(email), Err(fixed("zh-Hant", "minimax_account.not_saved").to_string()), "{email}");
    }
}

#[test]
fn _9272_minimax_帳號_從沒用帳號登入過就不切_登出過的可以切() {
    let p = Pc::two();
    std::fs::remove_dir_all(p.folder("en")).unwrap();
    assert_eq!(p.go("a@x.test"), Err(fixed("zh-Hant", "minimax_account.not_signed_in").to_string()));
    assert!(!p.folder("en").join("auth.json").exists());
    p.write("en", "auth-state.json", r#"{"schemaVersion":2,"status":"anonymous","buildEnv":"prod","region":"en","generation":4}"#);
    p.go("a@x.test").unwrap();
    assert_eq!(p.live("en"), texts("a", "1", 7, "en"));
    assert_eq!(backups(&p).len(), 0);
}

#[test]
fn _9272_minimax_帳號_別區的_缺權杖的_分不出哪一筆的_都不算登入() {
    let p = pc();
    let [en, state] = texts("a", "1", 1, "en");
    let change = |work: &dyn Fn(&mut serde_json::Map<String, serde_json::Value>)| {
        let mut page: serde_json::Value = serde_json::from_str(&en).unwrap();
        work(page["records"].as_object_mut().unwrap());
        page.to_string()
    };
    let set = |key: &'static str, to: serde_json::Value| change(&move |r| r.values_mut().for_each(|v| v[key] = to.clone()));
    let twice = change(&|r| {
        let again = r.values().next().unwrap().clone();
        r.insert("com.minimax.mcode.oauth.prod.en\u{0}OTHER".into(), again);
    });
    p.write("en", "auth.json", &en);
    p.write("en", "auth-state.json", &texts("a", "1", 1, "cn")[1]);
    assert!(name_current(&p.at, "a@x.test").is_err(), "狀態檔寫的是別區");
    for auth in [texts("a", "1", 1, "cn")[0].clone(), set("accessToken", json!("")), set("refreshToken", json!(null)), set("clientId", json!("other")), twice] {
        p.write("en", "auth.json", &auth);
        p.write("en", "auth-state.json", &state);
        assert_eq!(name_current(&p.at, "a@x.test"), Err(fixed("zh-Hant", "minimax_account.not_signed_in").to_string()), "{auth}");
    }
    let beside = change(&|r| {
        let again = r.values().next().unwrap().clone();
        r.insert("com.minimax.mcode.oauth.prod.cn\u{0}FAKE".into(), again);
    });
    p.write("en", "auth.json", &beside);
    assert!(name_current(&p.at, "a@x.test").is_ok());
}

#[test]
fn _9272_minimax_帳號_換去另一區_離開的那一區被占住_或哪一區正在更新_兩區都不動() {
    let p = Pc::two_regions();
    let before = [p.live("en"), p.live("cn")];
    let busy = Err(fixed("zh-Hant", "minimax_account.busy").to_string());
    let lock = p.folder("en").join("auth.lock.lock");
    std::fs::create_dir(&lock).unwrap();
    assert_eq!(p.go("b@x.test"), busy);
    std::fs::remove_dir(&lock).unwrap();
    assert_eq!([p.live("en"), p.live("cn")], before);
    for (at, region) in ["en", "cn"].into_iter().enumerate() {
        let mut state: serde_json::Value = serde_json::from_str(&before[at][1]).unwrap();
        state["status"] = json!("refreshing");
        p.write(region, "auth-state.json", &state.to_string());
        assert_eq!(p.go("b@x.test"), busy, "{region}");
        let mut want = before.clone();
        want[at][1] = state.to_string();
        assert_eq!([p.live("en"), p.live("cn")], want);
        p.write(region, "auth-state.json", &before[at][1]);
    }
}

#[test]
fn _9272_minimax_帳號_目標區的登入檔壞掉_原文留底_寫不進去就放回原樣() {
    let p = Pc::two_regions();
    p.write("cn", "auth.json", "{壞掉的原文");
    p.go("b@x.test").unwrap();
    assert!(backups(&p).iter().any(|b| b.contains("{壞掉的原文")));
    p.go("a@x.test").unwrap();
    p.write("cn", "auth.json", "{第二次壞掉");
    let state = p.folder("cn").join("auth-state.json");
    std::fs::remove_file(&state).unwrap();
    std::fs::create_dir(&state).unwrap();
    let here = p.live("en");
    assert!(p.go("b@x.test").is_err());
    assert_eq!(std::fs::read_to_string(p.folder("cn").join("auth.json")).unwrap(), "{第二次壞掉");
    assert_eq!((p.live("en"), login::region_of(&p.at.mcode)), (here, Some("en".into())));
}

#[test]
fn _9272_minimax_帳號_存著的兩份檔對不上_不列也不能切() {
    let p = Pc::two();
    let file = p.at.file_of("a@x.test");
    let mut kept: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    kept["login"]["state"] = json!(texts("a", "1", 8, "en")[1]);
    std::fs::write(&file, kept.to_string()).unwrap();
    assert_eq!(list(&p.at).saved.iter().map(|a| a.email.as_str()).collect::<Vec<_>>(), ["b@x.test"]);
    assert_eq!(p.go("a@x.test"), Err(fixed("zh-Hant", "minimax_account.not_saved").to_string()));
}

#[test]
fn _9272_minimax_帳號_同一個人在兩區各算一個_目標區沒填過的登入不蓋掉() {
    let p = pc();
    p.sign_in("a", "國際", 1);
    name_current(&p.at, "a@x.test").unwrap();
    let chosen = p.at.mcode.join("preferences/mcode-region.json");
    std::fs::create_dir_all(chosen.parent().unwrap()).unwrap();
    std::fs::write(&chosen, r#"{"version":1,"regions":{"prod":"cn"},"updatedAtMs":5}"#).unwrap();
    p.sign_in_at("cn", "a", "中國", 1);
    assert_eq!((keep(&p.at), list(&p.at).needs_email), (Ok(AutoOutcome::Nothing), true));
    name_current(&p.at, "a.cn@x.test").unwrap();
    assert_eq!(list(&p.at).saved.iter().map(|a| a.current).collect::<Vec<_>>(), [true, false]);
    p.sign_in("a", "國際新", 2);
    p.go("a@x.test").unwrap();
    assert_eq!(p.live("en"), texts("a", "國際新", 2, "en"), "目標區那份比庫裡新，用新的");
    p.sign_in_at("cn", "z", "1", 1);
    assert_eq!(p.go("a.cn@x.test"), Err(fixed("zh-Hant", "minimax_account.other_region").to_string()));
    assert_eq!(p.live("cn"), texts("z", "1", 1, "cn"));
}

#[test]
fn _9272_minimax_帳號_沒有帳號編號的登入_重新登入後同一個_email_可以再填() {
    let p = pc();
    let sign_in_at = |region: &str, epoch: &str| {
        let [auth, state] = texts("a", epoch, 1, region).map(|t| serde_json::from_str::<serde_json::Value>(&t).unwrap());
        let mut auth = auth;
        for r in auth["records"].as_object_mut().unwrap().values_mut() {
            r.as_object_mut().unwrap().retain(|k, _| k != "accountId" && k != "subject");
            r["loginEpoch"] = json!(epoch);
        }
        p.write(region, "auth.json", &auth.to_string());
        p.write(region, "auth-state.json", &state.to_string());
    };
    let sign_in = |epoch: &str| sign_in_at("en", epoch);
    sign_in("1");
    name_current(&p.at, "a@x.test").unwrap();
    sign_in("2");
    assert!(list(&p.at).needs_email);
    assert_eq!(name_current(&p.at, "a@x.test"), Ok("a@x.test".into()));
    assert_eq!(list(&p.at).saved.len(), 1);
    sign_in_at("cn", "3");
    std::fs::create_dir_all(p.at.mcode.join("preferences")).unwrap();
    std::fs::write(p.at.mcode.join("preferences/mcode-region.json"), r#"{"version":1,"regions":{"prod":"cn"},"updatedAtMs":5}"#).unwrap();
    assert_eq!(name_current(&p.at, "a@x.test"), Err(fixed("zh-Hant", "minimax_account.taken").to_string()));
}

#[test]
fn _9272_minimax_帳號_另一區的_連記著哪一區的小檔一起換_其他內容留著() {
    let p = pc();
    p.sign_in("a", "1", 1);
    name_current(&p.at, "a@x.test").unwrap();
    let chosen = p.at.mcode.join("preferences/mcode-region.json");
    std::fs::create_dir_all(chosen.parent().unwrap()).unwrap();
    std::fs::write(&chosen, r#"{"version":1,"regions":{"test":"en","prod":"cn"},"updatedAtMs":5}"#).unwrap();
    p.sign_in_at("cn", "b", "1", 1);
    name_current(&p.at, "b@x.test").unwrap();
    let region = || serde_json::from_slice::<serde_json::Value>(&std::fs::read(&chosen).unwrap()).unwrap()["regions"].clone();
    p.go("a@x.test").unwrap();
    assert_eq!(region(), json!({"test": "en", "prod": "en"}));
    assert_eq!(list(&p.at).saved.iter().map(|a| a.current).collect::<Vec<_>>(), [true, false]);
    p.go("b@x.test").unwrap();
    assert_eq!(region()["prod"], "cn");
}

#[test]
fn _9272_minimax_帳號_資料夾照官方的設定找() {
    let home = Path::new("/h");
    let at = |set: &[(&str, &str)]| {
        let set: Vec<(String, String)> = set.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        login::mcode_dir(home, move |key| set.iter().find(|(k, _)| k == key).map(|(_, v)| v.into()))
    };
    assert_eq!(at(&[]), home.join(".minimax"));
    assert_eq!(at(&[("MINIMAX_PROFILE", "default")]), home.join(".minimax"));
    assert_eq!(at(&[("MINIMAX_PROFILE", "work")]), home.join(".minimax-work"));
    assert_eq!(at(&[("MINIMAX_DATA_DIR", "/d"), ("MINIMAX_PROFILE", "work")]), Path::new("/d"));
}

#[cfg(unix)]
#[test]
fn _9272_minimax_帳號_寫出來的檔只有本人能讀_畫面和訊息沒有權杖() {
    use std::os::unix::fs::PermissionsExt;
    let p = Pc::two();
    let shown = format!("{:?}{:?}{:?}", list(&p.at), p.go("a@x.test"), p.go("nobody@x.test"));
    assert!(!shown.contains("FAKE"), "{shown}");
    for f in [p.at.file_of("a@x.test"), p.at.backup(KEPT), p.folder("en").join("auth.json"), p.folder("en").join("auth-state.json")] {
        assert_eq!(std::fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600, "{}", f.display());
    }
}

#[test]
fn _9272_minimax_帳號_開關沒開_什麼都不做() {
    assert_eq!(minimax_accounts_list(), MiniMaxAccounts::default());
    let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
    assert_eq!(rt.block_on(minimax_account_switch("a@x.test".into())), Err(fixed("zh-Hant", "minimax_account.off").to_string()));
}
