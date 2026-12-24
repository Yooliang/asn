use super::*;
use std::fs;

// 全是假資料；家目錄一律是暫存資料夾
pub(super) fn cred(tag: &str) -> String {
    format!(r#"{{"claudeAiOauth":{{"accessToken":"FAKE-ACCESS-{tag}","refreshToken":"FAKE-REFRESH-{tag}","expiresAt":1,"subscriptionType":"max"}}}}"#)
}
pub(super) fn cj(uuid: &str, email: &str) -> String {
    format!(
        "{{\n  \"numStartups\": 7,\n  \"theme\": \"dark\",\n  \"projects\": {{\"D:\\\\x\": {{\"a\": [1, 2,3]}}}},\n  \"oauthAccount\": {{\n    \"accountUuid\": \"{uuid}\",\n    \"emailAddress\": \"{email}\",\n    \"organizationName\": \"Org {uuid}\"\n  }},\n  \"tail\":   null\n}}\n"
    )
}
pub(super) fn login(home: &Path, uuid: &str, email: &str, tag: &str) {
    fs::create_dir_all(home.join(".claude")).unwrap();
    fs::write(cred_path(home), cred(tag)).unwrap();
    fs::write(cj_path(home), cj(uuid, email)).unwrap();
}
pub(super) fn setup() -> tempfile::TempDir {
    tempfile::tempdir().unwrap()
}
fn read(p: PathBuf) -> String {
    fs::read_to_string(p).unwrap()
}
pub(super) fn dir_of(h: &Path, email: &str) -> PathBuf {
    store_root(h).join(email_dir_name(email))
}
/// 假的帳號查詢：權杖 FAKE-ACCESS-A1 → u-a／a@x.test（照標籤第一個字母），不連外
pub(super) fn fake_who(c: &[u8]) -> Lookup {
    match access_token(c).and_then(|t| t.strip_prefix("FAKE-ACCESS-").and_then(|r| r.chars().next())) {
        Some(ch) => {
            let l = ch.to_ascii_lowercase();
            Lookup::Account { uuid: format!("u-{l}"), email: format!("{l}@x.test") }
        }
        None => Lookup::Failed,
    }
}
fn sw(h: &Path, email: &str) -> R<SwitchOutcome> {
    switch_impl(h, email, Fault::None, &fake_who)
}
pub(super) fn emails(h: &Path) -> Vec<String> {
    list_in(h, None).into_iter().map(|a| a.email).collect()
}

#[test]
fn 還原到切換前_權杖與帳號資訊都回到切換前_沒備份就不動() {
    let d = setup();
    let h = d.path();
    assert!(undo_last_switch(h).is_err(), "從沒切換過：沒有備份，不動任何東西");
    assert!(!cred_path(h).exists());
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A1");
    let (c0, j0) = (read(cred_path(h)), read(cj_path(h)));
    sw(h, "b@x.test").unwrap();
    assert_ne!(read(cred_path(h)), c0);
    undo_last_switch(h).unwrap();
    assert_eq!((read(cred_path(h)), read(cj_path(h))), (c0, j0), "回到切換前");
}

#[test]
fn 加入帳號_以_email_識別_庫裡有權杖與帳號資訊_清單沒有權杖() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "A@x.test", "A1");
    let info = save_current(h).unwrap();
    assert_eq!((info.email.as_str(), info.plan.as_str(), info.current, info.saved), ("a@x.test", "max", true, true));
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"));
    assert!(read(dir_of(h, "a@x.test").join(FRAG)).contains("A@x.test"));
    let shown = serde_json::to_string(&list_in(h, None)).unwrap();
    assert!(!shown.contains("FAKE-"), "清單不可含權杖");
    login(h, "u-a", "a@x.test", "A2");
    save_current(h).unwrap();
    assert_eq!(emails(h), vec!["a@x.test"]);
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A2"));
}

#[test]
fn 沒登入就不能加入() {
    let d = setup();
    assert_eq!(save_current(d.path()), Err(AccErr::NoLogin));
    login(d.path(), "u-a", "a@x.test", "A1");
    fs::remove_file(cred_path(d.path())).unwrap();
    assert_eq!(save_current(d.path()), Err(AccErr::NoLogin));
    // 帳號資訊裡沒有 email：不加入
    login(d.path(), "u-a", "", "A1");
    assert!(matches!(save_current(d.path()), Err(AccErr::Corrupt(_))));
}

#[test]
fn 切換來回_回存最新權杖_且_claude_json_其他欄位一個字不動() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    // 甲換新權杖（使用中自動更新）：切走前要回存
    login(h, "u-a", "a@x.test", "A2");
    let before = read(cj_path(h));
    let out = sw(h, "B@x.test").unwrap();
    assert_eq!(out.email, "b@x.test");
    assert!(out.notice.contains("不用重開"));
    assert_eq!(read(cred_path(h)), cred("B1"));
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A2"), "甲的最新權杖要回存");
    let after = read(cj_path(h));
    assert!(after.contains("b@x.test") && !after.contains("a@x.test"));
    // 替換範圍之外逐字相同
    let (s, e) = scan_top(&before).unwrap().val.unwrap();
    let (s2, e2) = scan_top(&after).unwrap().val.unwrap();
    assert_eq!(&before[..s], &after[..s2]);
    assert_eq!(&before[e..], &after[e2..]);
    assert!(after.contains("\"projects\": {\"D:\\\\x\": {\"a\": [1, 2,3]}}") && after.contains("\"tail\":   null"));
    // 換回來：甲拿到 A2，乙的權杖回存
    sw(h, "a@x.test").unwrap();
    assert_eq!(read(cred_path(h)), cred("A2"));
    assert_eq!(read(dir_of(h, "b@x.test").join(CRED)), cred("B1"));
    assert_eq!(read(cj_path(h)), before, "來回之後 .claude.json 與原本完全相同");
    let cur: Vec<_> = list_in(h, None).into_iter().filter(|a| a.current).map(|a| a.email).collect();
    assert_eq!(cur, vec!["a@x.test"]);
}

#[test]
fn 目前登入還沒加入帳號庫_不准切走() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-c", "c@x.test", "C1");
    let (c0, j0) = (read(cred_path(h)), read(cj_path(h)));
    assert_eq!(sw(h, "a@x.test"), Err(AccErr::CurrentUnsaved));
    assert_eq!((read(cred_path(h)), read(cj_path(h))), (c0, j0), "什麼都沒動");
    let cur = current_login_in(h, None).unwrap();
    assert_eq!((cur.email.as_str(), cur.saved), ("c@x.test", false));
}

#[test]
fn 寫到一半失敗會還原_兩個檔案都回到原樣() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A2");
    let (c0, j0) = (read(cred_path(h)), read(cj_path(h)));
    let r = switch_impl(h, "b@x.test", Fault::AfterCredentials, &fake_who);
    assert!(matches!(r, Err(AccErr::Io(_))), "{r:?}");
    assert_eq!(read(cred_path(h)), c0);
    assert_eq!(read(cj_path(h)), j0);
    // 磁碟備份也在
    assert_eq!(read(backup_dir(h).join("credentials.json")), c0);
    assert!(fs::read_dir(h.join(".claude")).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().ends_with(".tmp")), "不留暫存檔");
}

#[test]
fn claude_json_壞掉_動手前就停() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    fs::write(cj_path(h), "{壞掉").unwrap();
    let (c0, j0) = (read(cred_path(h)), read(cj_path(h)));
    assert!(sw(h, "a@x.test").is_err());
    assert_eq!((read(cred_path(h)), read(cj_path(h))), (c0, j0));
}

// ---------- 存的登入不完整（沒有 refreshToken）：切換前就拒絕（10-30 工作機事故） ----------
/// 家目錄底下所有檔案（相對路徑 → 內容），用來證明「什麼都沒動」
fn snapshot(h: &Path) -> std::collections::BTreeMap<String, Vec<u8>> {
    fn walk(root: &Path, d: &Path, out: &mut std::collections::BTreeMap<String, Vec<u8>>) {
        for e in fs::read_dir(d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                walk(root, &p, out);
            } else {
                out.insert(p.strip_prefix(root).unwrap().to_string_lossy().to_string(), fs::read(&p).unwrap());
            }
        }
    }
    let mut out = std::collections::BTreeMap::new();
    walk(h, h, &mut out);
    out
}
/// 庫裡有 a（目前登入、權杖已換新過）與 b；b 存的權杖換成 `b_cred`
fn two_accounts_b_cred(h: &Path, b_cred: &str) {
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    fs::write(cred_path(h), cred("A2")).unwrap(); // 目前的權杖換新過：正常切換會先回存，這裡不該回存
    fs::write(dir_of(h, "b@x.test").join(CRED), b_cred).unwrap();
}

#[test]
fn 判斷有沒有_refresh_token_只看非空字串() {
    assert!(has_refresh_token(cred("X").as_bytes()));
    assert!(!has_refresh_token(br#"{"claudeAiOauth":{"accessToken":"FAKE-ACCESS","expiresAt":1}}"#));
    assert!(!has_refresh_token(br#"{"claudeAiOauth":{"accessToken":"FAKE-ACCESS","refreshToken":""}}"#));
    assert!(!has_refresh_token(br#"{"claudeAiOauth":{"accessToken":"FAKE-ACCESS","refreshToken":"   "}}"#));
    assert!(!has_refresh_token(br#"{"claudeAiOauth":{"refreshToken":null}}"#));
    assert!(!has_refresh_token(br#"{"claudeAiOauth":{"refreshToken":123}}"#));
    assert!(!has_refresh_token(br#"{"refreshToken":"FAKE-REFRESH"}"#), "要在 claudeAiOauth 底下");
    assert!(!has_refresh_token(b"not json"));
}

#[test]
fn 切到沒有_refresh_token_的帳號_動手前拒絕_所有檔案都沒動() {
    let d = setup();
    let h = d.path();
    two_accounts_b_cred(h, r#"{"claudeAiOauth":{"accessToken":"FAKE-ACCESS-B","expiresAt":1,"subscriptionType":"max"}}"#);
    let before = snapshot(h);
    let r = sw(h, "b@x.test");
    assert_eq!(r, Err(AccErr::IncompleteLogin));
    assert_eq!(r.unwrap_err().to_string(), "這個帳號存的登入不完整，請重新登入一次再加入");
    assert_eq!(snapshot(h), before, "目前登入、帳號庫、備份一個位元組都沒動");
    assert!(!backup_dir(h).exists(), "連備份都還沒做");
    assert_eq!(current_email(h).as_deref(), Some("a@x.test"));
}

#[test]
fn 切到_refresh_token_是空字串的帳號_動手前拒絕_所有檔案都沒動() {
    let d = setup();
    let h = d.path();
    two_accounts_b_cred(h, r#"{"claudeAiOauth":{"accessToken":"FAKE-ACCESS-B","refreshToken":"","expiresAt":1}}"#);
    let before = snapshot(h);
    // 寫入失敗注入點也走不到：在任何寫檔之前就停
    assert_eq!(switch_impl(h, "b@x.test", Fault::AfterCredentials, &fake_who), Err(AccErr::IncompleteLogin));
    assert_eq!(snapshot(h), before);
}

#[test]
fn 切到登入完整的帳號照常切換() {
    let d = setup();
    let h = d.path();
    two_accounts_b_cred(h, &cred("B9"));
    let out = sw(h, "b@x.test").unwrap();
    assert_eq!(out.email, "b@x.test");
    assert_eq!(read(cred_path(h)), cred("B9"));
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A2"), "切走前回存目前的權杖");
}

#[test]
fn 清單標出登入不完整_只是布林_不含權杖() {
    let d = setup();
    let h = d.path();
    two_accounts_b_cred(h, r#"{"claudeAiOauth":{"accessToken":"FAKE-ACCESS-B","refreshToken":""}}"#);
    let l = list_in(h, None);
    let flags: Vec<(&str, bool)> = l.iter().map(|a| (a.email.as_str(), a.login_incomplete)).collect();
    assert_eq!(flags, vec![("a@x.test", false), ("b@x.test", true)]);
    let shown = serde_json::to_string(&l).unwrap();
    assert!(!shown.contains("FAKE-"), "清單不可含權杖：{shown}");
    assert!(shown.contains("\"login_incomplete\":true"));
    assert!(!current_login_in(h, None).unwrap().login_incomplete);
}

#[test]
fn 找不到帳號() {
    let d = setup();
    login(d.path(), "u-a", "a@x.test", "A1");
    assert_eq!(sw(d.path(), "no@x.test"), Err(AccErr::NotFound));
    assert_eq!(delete(d.path(), "no@x.test"), Err(AccErr::NotFound));
}

#[test]
fn email_不合法_路徑穿越一律擋() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    for bad in ["", "..", "../x", "..\\x@y", "a/b@x", "a@b@c", "@x.test", "a@", "C:\\x@y", "x y@z", "a\nb@c", "a*@b", &format!("{}@x.test", "長".repeat(120))] {
        assert_eq!(sw(h, bad), Err(AccErr::BadEmail), "{bad:?}");
        assert_eq!(delete(h, bad), Err(AccErr::BadEmail), "{bad:?}");
    }
    assert!(!store_root(h).exists(), "擋下來的 email 不可建出任何資料夾");
    assert_eq!(normalize_email("  Foo.Bar+x@Example.COM "), Some("foo.bar+x@example.com".into()));
}

#[test]
fn 資料夾名_不同_email_一定不同_且不含路徑字元() {
    let samples = ["a@x.test", "a_b@x.test", "a_5fb@x.test", ".a@x.test", "a@x.", "中文@例.tw", "a+b@x.test"];
    let names: Vec<String> = samples.iter().map(|e| email_dir_name(&normalize_email(e).unwrap())).collect();
    let uniq: std::collections::HashSet<_> = names.iter().collect();
    assert_eq!(uniq.len(), names.len(), "{names:?}");
    for n in &names {
        assert!(!n.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|']) && !n.starts_with('.') && !n.ends_with('.'), "{n}");
    }
    assert_eq!(email_dir_name("a@x.test"), "a@x.test");
    assert_eq!(email_dir_name("a_b@x.test"), "a_5fb@x.test");
    assert_ne!(email_dir_name("a_b@x.test"), email_dir_name("a_5fb@x.test"));
}

#[test]
fn 刪除只刪那個帳號() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    delete(h, "A@x.test").unwrap();
    assert_eq!(emails(h), vec!["b@x.test"]);
    assert_eq!(read(cred_path(h)), cred("B1"), "不碰目前登入");
}

#[test]
fn 舊版以名字存的帳號_讀到就自動遷移成_email_資料夾() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    // 舊格式：資料夾名是「工作」「個人」
    for (name, uuid, email, tag) in [("工作", "u-a", "a@x.test", "A1"), ("個人", "u-b", "b@x.test", "B1")] {
        let dir = store_root(h).join(name);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(CRED), cred(tag)).unwrap();
        fs::write(dir.join(FRAG), extract_fragment(&cj(uuid, email)).unwrap().unwrap()).unwrap();
    }
    assert_eq!(emails(h), vec!["a@x.test", "b@x.test"]);
    assert!(!store_root(h).join("工作").exists() && !store_root(h).join("個人").exists(), "舊資料夾已改名");
    assert_eq!(read(dir_of(h, "b@x.test").join(CRED)), cred("B1"));
    assert_eq!(list_in(h, None).into_iter().filter(|a| a.current).map(|a| a.email).collect::<Vec<_>>(), vec!["a@x.test"]);
    sw(h, "b@x.test").unwrap();
    assert_eq!(read(cred_path(h)), cred("B1"));
    let dup = store_root(h).join("甲的複本");
    fs::create_dir_all(&dup).unwrap();
    fs::write(dup.join(CRED), cred("OLD")).unwrap();
    fs::write(dup.join(FRAG), extract_fragment(&cj("u-a", "a@x.test")).unwrap().unwrap()).unwrap();
    assert_eq!(emails(h), vec!["a@x.test", "b@x.test"]);
    assert_ne!(read(dir_of(h, "a@x.test").join(CRED)), cred("OLD"));
}

#[test]
fn 缺欄位的_claude_json_補上帳號欄位_且其他不動() {
    let src = "{\n  \"a\": 1,\n  \"b\": [1,2]\n}\n";
    let out = replace_fragment(src, r#"{"accountUuid":"u"}"#).unwrap();
    assert_eq!(out, "{\n  \"a\": 1,\n  \"b\": [1,2],\n  \"oauthAccount\": {\"accountUuid\":\"u\"}\n}\n");
    assert_eq!(replace_fragment("{}", r#"{"accountUuid":"u"}"#).unwrap(), "{\n  \"oauthAccount\": {\"accountUuid\":\"u\"}}");
    let mini = replace_fragment(r#"{"a":1}"#, r#"{"x":2}"#).unwrap();
    assert_eq!(mini, r#"{"a":1,"oauthAccount":{"x":2}}"#);
    assert!(replace_fragment("[1]", "{}").is_err());
}

#[test]
fn 字串裡的括號與逸出不會誤判() {
    let src = "{\"x\": \"} { \\\" oauthAccount\", \"oauthAccount\": {\"k\": \"}\"}, \"z\": 1}";
    let f = extract_fragment(src).unwrap().unwrap();
    assert_eq!(f, "{\"k\": \"}\"}");
    let out = replace_fragment(src, r#"{"k":"new"}"#).unwrap();
    assert_eq!(out, "{\"x\": \"} { \\\" oauthAccount\", \"oauthAccount\": {\"k\":\"new\"}, \"z\": 1}");
}

#[test]
fn 自動加入_目前登入不在庫就加入_清單馬上有() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "A@x.test", "A1");
    assert_eq!(auto_sync(h), Ok(AutoOutcome::Added("a@x.test".into())));
    assert_eq!(emails(h), vec!["a@x.test"]);
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"));
    // 再跑一次：已經一樣，什麼都不做
    assert_eq!(auto_sync(h), Ok(AutoOutcome::Nothing));
}

#[test]
fn 不再每分鐘回存_權杖換新也不動庫裡那份() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A2");
    assert_eq!(auto_sync(h), Ok(AutoOutcome::Nothing));
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"), "背景不回存，只在切走時核對過才存");
    // 10-31 事故的樣子：權杖換成乙的、.claude.json 還寫甲。背景也不能把乙的權杖存到甲名下
    fs::write(cred_path(h), cred("B1")).unwrap();
    assert_eq!(auto_sync(h), Ok(AutoOutcome::Nothing));
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"));
}

/// 庫裡有甲（A1）乙（B1），目前登入是甲、權杖已換新成 A2；用 `l` 當查詢結果切到乙，回傳甲在庫裡那份
fn switch_with_lookup(l: Lookup) -> String {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A2");
    let out = switch_impl(h, "b@x.test", Fault::None, &|_| l.clone()).expect("查詢結果不影響切換");
    assert_eq!(out.email, "b@x.test");
    assert_eq!(read(cred_path(h)), cred("B1"), "切換照常完成");
    assert!(read(cj_path(h)).contains("b@x.test"));
    read(dir_of(h, "a@x.test").join(CRED))
}

/// 切走前核對完，被切走的那個帳號的「上次確認可用」小檔內容（沒有就 None）
fn usable_after(l: Lookup) -> (Option<String>, Option<i64>) {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A2");
    switch_impl(h, "b@x.test", Fault::None, &|_| l.clone()).expect("切換照常完成");
    let raw = std::fs::read_to_string(dir_of(h, "a@x.test").join(USABLE_AT)).ok();
    let listed = list_in(h, None).into_iter().find(|a| a.email == "a@x.test").unwrap().usable_at_ms;
    (raw, listed)
}

#[test]
fn 上次確認可用_只在切走前核對相符時記下_只有時間() {
    let before = crate::auth::now_ms() as i64;
    let (raw, listed) = usable_after(Lookup::Account { uuid: "u-a".into(), email: "a@x.test".into() });
    let raw = raw.expect("相符：記下時間");
    assert!(raw.bytes().all(|b| b.is_ascii_digit()), "小檔只有數字（毫秒）：{raw}");
    let t: i64 = raw.parse().unwrap();
    assert!(t >= before && t <= crate::auth::now_ms() as i64);
    assert_eq!(listed, Some(t), "帳號清單帶出這個時間");
    for l in [Lookup::Account { uuid: "u-b".into(), email: "b@x.test".into() }, Lookup::Unauthorized, Lookup::Timeout, Lookup::Failed] {
        let (raw, listed) = usable_after(l.clone());
        assert_eq!((raw, listed), (None, None), "{l:?}：沒核對成功就不記");
    }
}

#[test]
fn 上次確認可用_寫不進去也照樣切換() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A2");
    // 小檔的位置被一個資料夾占住：寫不進去
    std::fs::create_dir_all(dir_of(h, "a@x.test").join(USABLE_AT).join("x")).unwrap();
    let ok = Lookup::Account { uuid: "u-a".into(), email: "a@x.test".into() };
    let out = switch_impl(h, "b@x.test", Fault::None, &|_| ok.clone()).expect("寫不進去不影響切換");
    assert_eq!(out.email, "b@x.test");
    assert_eq!(read(cred_path(h)), cred("B1"));
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A2"), "回存照常");
    assert_eq!(list_in(h, None).into_iter().find(|a| a.email == "a@x.test").unwrap().usable_at_ms, None);
}

#[test]
fn 上次確認可用_小檔內容不對就當沒有() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path();
    for (body, want) in [("1763000000000", Some(1763000000000)), (" 1763000000000\n", Some(1763000000000)), ("", None), ("0", None), ("-5", None), ("12345678901234", None), ("abc", None), ("{\"token\":\"x\"}", None)] {
        std::fs::write(p.join(USABLE_AT), body).unwrap();
        assert_eq!(read_usable_at(p), want, "{body:?}");
    }
    std::fs::remove_file(p.join(USABLE_AT)).unwrap();
    assert_eq!(read_usable_at(p), None, "沒有小檔");
}

#[test]
fn 切走前核對_相符才回存() {
    assert_eq!(switch_with_lookup(Lookup::Account { uuid: "u-a".into(), email: "a@x.test".into() }), cred("A2"));
    assert_eq!(switch_with_lookup(Lookup::Account { uuid: "".into(), email: "a@x.test".into() }), cred("A2"), "沒有 uuid 時看 email");
}

#[test]
fn 切走前核對_不符就不存() {
    assert_eq!(switch_with_lookup(Lookup::Account { uuid: "u-b".into(), email: "b@x.test".into() }), cred("A1"));
}

#[test]
fn 切走前核對_401_就不存() {
    assert_eq!(switch_with_lookup(Lookup::Unauthorized), cred("A1"));
}

#[test]
fn 切走前核對_逾時或失敗就不存() {
    assert_eq!(switch_with_lookup(Lookup::Timeout), cred("A1"));
    assert_eq!(switch_with_lookup(Lookup::Failed), cred("A1"));
}

#[test]
fn 切走前只查一次_而且只查目前的權杖_背景同步不查() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A2");
    let seen = std::cell::RefCell::new(vec![]);
    sw_seen(h, &seen);
    assert_eq!(*seen.borrow(), vec![cred("A2").into_bytes()]);
    let src = crate::settings::src_scan::module_source("vendors/claude/claude_accounts.rs").replace("\r\n", "\n");
    let body = &src[src.find("pub fn auto_sync(").unwrap()..src.find("// ---------- 登入檔被別的程式改寫").unwrap()];
    assert!(!body.contains("lookup") && !body.contains("who("), "背景同步不可連外查詢");
}
fn sw_seen(h: &Path, seen: &std::cell::RefCell<Vec<Vec<u8>>>) {
    switch_impl(h, "b@x.test", Fault::None, &|c| {
        seen.borrow_mut().push(c.to_vec());
        Lookup::Failed
    })
    .unwrap();
}

/// 本機假伺服器：回一次 `reply`（None＝不回，讓它逾時），把收到的請求送回來
fn fake_server(reply: Option<String>) -> (String, std::sync::mpsc::Receiver<String>) {
    use std::io::{Read, Write};
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/api/oauth/profile", l.local_addr().unwrap());
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let (mut s, _) = l.accept().unwrap();
        let mut buf = [0u8; 4096];
        let n = s.read(&mut buf).unwrap_or(0);
        let _ = tx.send(String::from_utf8_lossy(&buf[..n]).to_string());
        match reply {
            Some(r) => {
                let _ = s.write_all(r.as_bytes());
            }
            None => std::thread::sleep(std::time::Duration::from_secs(3)),
        }
    });
    (url, rx)
}
fn http(status: &str, body: &str) -> Option<String> {
    Some(format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()))
}
const T: std::time::Duration = std::time::Duration::from_millis(800);

#[test]
fn 查帳號_200_拿到_email_與_uuid_權杖只在標頭() {
    let (url, rx) = fake_server(http("200 OK", r#"{"account":{"uuid":"u-a","email":"A@x.test"},"organization":{"uuid":"o"}}"#));
    assert_eq!(fetch_profile(&url, cred("A1").as_bytes(), T), Lookup::Account { uuid: "u-a".into(), email: "a@x.test".into() });
    let req = rx.recv().unwrap().to_lowercase();
    assert!(req.contains("authorization: bearer fake-access-a1"), "{req}");
    assert!(!req.contains("fake-refresh"), "refresh token 不送出去");
}

#[test]
fn 查帳號_401() {
    let (url, _rx) = fake_server(http("401 Unauthorized", ""));
    assert_eq!(fetch_profile(&url, cred("A1").as_bytes(), T), Lookup::Unauthorized);
}

#[test]
fn 查帳號_逾時() {
    let (url, _rx) = fake_server(None);
    let t0 = std::time::Instant::now();
    assert_eq!(fetch_profile(&url, cred("A1").as_bytes(), T), Lookup::Timeout);
    assert!(t0.elapsed() < std::time::Duration::from_secs(3), "逾時就放手");
}

#[test]
fn 查帳號_其他狀況都算失敗() {
    let (url, _rx) = fake_server(http("500 Oops", ""));
    assert_eq!(fetch_profile(&url, cred("A1").as_bytes(), T), Lookup::Failed);
    let (url, _rx) = fake_server(Some("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:9/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into()));
    assert_eq!(fetch_profile(&url, cred("A1").as_bytes(), T), Lookup::Failed, "不跟隨轉址");
    let (url, _rx) = fake_server(http("200 OK", "{}"));
    assert_eq!(fetch_profile(&url, cred("A1").as_bytes(), T), Lookup::Failed, "沒有 email");
    assert_eq!(fetch_profile("http://127.0.0.1:9/", br#"{"claudeAiOauth":{}}"#, T), Lookup::Failed, "沒有權杖就不送");
}

#[test]
fn 查詢網址寫死_只走_https_的_anthropic_網域_逾時五秒() {
    assert!(PROFILE_URL.starts_with("https://api.anthropic.com/"));
    assert_eq!(PROFILE_TIMEOUT, std::time::Duration::from_secs(5));
    let src = crate::settings::src_scan::module_source("vendors/claude/claude_accounts.rs").replace("\r\n", "\n");
    let prod = &crate::settings::src_scan::prod_source(src);
    assert_eq!(prod.matches("fetch_profile(").count(), 2, "只有定義與 profile_lookup 這一個呼叫");
    assert!(prod.contains("fetch_profile(PROFILE_URL, cred, PROFILE_TIMEOUT)"));
    // 原本是「const PROFILE_URL 到 pub fn switch_to」夾出來的那一段；切檔後那一段就是 profile.rs 整個檔
    let def = &crate::settings::src_scan::prod_source(include_str!("profile.rs").replace("\r\n", "\n"));
    assert!(!def.contains("envc::") && !def.contains("env::var"), "不能從環境變數改");
}

#[test]
fn 外部程式改寫登入檔_回報實際帳號_自己換新權杖或_ASN_切換不報() {
    let d = setup();
    let h = d.path();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    let mut w = Watch::default();
    assert_eq!(w.check(h), None, "第一次只記下來");
    assert_eq!(w.check(h), None, "沒變");
    fs::write(cred_path(h), cred("A2")).unwrap();
    assert_eq!(w.check(h), None, "Claude 自己換新權杖：帳號沒變");
    // 只換了權杖（換成乙存的那份），.claude.json 還寫甲：權杖其實是乙
    fs::write(cred_path(h), cred("B1")).unwrap();
    let x = w.check(h).unwrap();
    assert_eq!(x, ExternalChange { actual: Some("b@x.test".into()), claimed: Some("a@x.test".into()) });
    assert_eq!(x.outcome(), AutoOutcome::External("b@x.test".into()));
    assert!(x.line().contains("權杖其實是 b@x.test") && x.line().contains("a@x.test"), "{}", x.line());
    // 兩個檔都換成乙
    fs::write(cj_path(h), cj("u-b", "b@x.test")).unwrap();
    let x = w.check(h).unwrap();
    assert_eq!(x.line(), "登入檔被其他程式換過：現在是 b@x.test");
    // 換成庫裡沒有的權杖、帳號也變了：認不出權杖，報 .claude.json 寫的
    login(h, "u-c", "c@x.test", "C1");
    let x = w.check(h).unwrap();
    assert_eq!((x.actual.clone(), x.outcome()), (None, AutoOutcome::External("c@x.test".into())));
    assert!(!x.line().contains("FAKE-"));
    // ASN 自己切換：不報
    login(h, "u-a", "a@x.test", "A1");
    w.check(h);
    sw(h, "b@x.test").unwrap();
    assert_eq!(w.check(h), None, "ASN 自己切的");
}

// ---------- #591 隔離檔：切走時查不到 → 先隔離；切回時再查一次 ----------
fn tag_of(c: &[u8]) -> String {
    access_token(c).and_then(|t| t.strip_prefix("FAKE-ACCESS-").map(String::from)).unwrap_or_default()
}
/// 甲（A1）乙（B1）在庫，目前是甲、權杖已換新成 A2；切走時查 A2 一律得到 `away`，切到乙
fn away_with(h: &Path, away: Lookup) {
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A2");
    switch_impl(h, "b@x.test", Fault::None, &|c| if tag_of(c) == "A2" { away.clone() } else { fake_who(c) }).unwrap();
    assert_eq!(read(cred_path(h)), cred("B1"), "隔離檔不會被拿去切換");
}
/// 切回甲，查隔離檔（A2）得到 `back`
fn back_with(h: &Path, back: Lookup) -> R<SwitchOutcome> {
    switch_impl(h, "a@x.test", Fault::None, &|c| if tag_of(c) == "A2" { back.clone() } else { fake_who(c) })
}
fn quar(h: &Path) -> PathBuf {
    dir_of(h, "a@x.test").join(QUAR)
}
fn acct_a() -> Lookup {
    Lookup::Account { uuid: "u-a".into(), email: "a@x.test".into() }
}

#[test]
fn 隔離檔_切走查詢逾時或失敗_存成隔離檔_正式那份不動() {
    for l in [Lookup::Timeout, Lookup::Failed] {
        let d = setup();
        let h = d.path();
        away_with(h, l);
        assert_eq!(read(quar(h)), cred("A2"), "跟正式那份同一個資料夾");
        assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"));
        assert_eq!(emails(h), vec!["a@x.test", "b@x.test"], "清單不受影響");
        assert!(!serde_json::to_string(&list_in(h, None)).unwrap().contains("FAKE-"));
    }
}

#[test]
fn 隔離檔_切走時不符_不存隔離檔() {
    let d = setup();
    let h = d.path();
    away_with(h, Lookup::Account { uuid: "u-b".into(), email: "b@x.test".into() });
    assert!(!quar(h).exists());
}

#[test]
fn 隔離檔_切回時相符_改用隔離檔並轉正() {
    let d = setup();
    let h = d.path();
    away_with(h, Lookup::Timeout);
    back_with(h, acct_a()).unwrap();
    assert_eq!(read(cred_path(h)), cred("A2"), "切回用的是隔離檔那份新權杖");
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A2"), "轉正");
    assert!(!quar(h).exists());
}

#[test]
fn 隔離檔_切回時不符_刪掉_用正式那份() {
    let d = setup();
    let h = d.path();
    away_with(h, Lookup::Timeout);
    back_with(h, Lookup::Account { uuid: "u-b".into(), email: "b@x.test".into() }).unwrap();
    assert_eq!(read(cred_path(h)), cred("A1"));
    assert!(!quar(h).exists(), "查到不符就刪掉");
}

#[test]
fn 隔離檔_切回時又查不到_留著下次再查() {
    let d = setup();
    let h = d.path();
    away_with(h, Lookup::Timeout);
    back_with(h, Lookup::Timeout).unwrap();
    assert_eq!(read(cred_path(h)), cred("A1"));
    assert_eq!(read(quar(h)), cred("A2"));
}

#[test]
fn 隔離檔_切換失敗不轉正_之後切走核對相符就清掉() {
    let d = setup();
    let h = d.path();
    away_with(h, Lookup::Timeout);
    let r = switch_impl(h, "a@x.test", Fault::AfterCredentials, &|c| if tag_of(c) == "A2" { acct_a() } else { fake_who(c) });
    assert!(r.is_err());
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"), "切換沒成功，不轉正");
    assert_eq!(read(quar(h)), cred("A2"));
    // 切回甲但隔離檔查不到（用正式那份 A1），使用中換新成 A3，切走時核對相符：A3 回存，舊隔離檔清掉
    back_with(h, Lookup::Timeout).unwrap();
    fs::write(cred_path(h), cred("A3")).unwrap();
    sw(h, "b@x.test").unwrap();
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A3"));
    assert!(!quar(h).exists());
}

fn cred_until(tag: &str, at: i64) -> String {
    cred(tag).replace("\"expiresAt\":1", &format!("\"expiresAt\":{at}"))
}
fn later() -> i64 {
    crate::auth::now_ms() as i64 + 3_600_000
}
fn two_saved(h: &Path) {
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
}
fn live(h: &Path, uuid: &str, email: &str, cred: &str) {
    login(h, uuid, email, "x");
    fs::write(cred_path(h), cred).unwrap();
}
fn only_401(c: &[u8]) -> Lookup {
    let _ = c;
    Lookup::Unauthorized
}

#[test]
fn _7644_放到過期才切走_新的登入留得住_切回來用它() {
    let d = setup();
    let h = d.path();
    two_saved(h);
    live(h, "u-a", "a@x.test", &cred_until("A2", 5));
    switch_impl(h, "b@x.test", Fault::None, &only_401).unwrap();
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"), "查不出來就不動存的那份");
    assert_eq!(read(quar(h)), cred_until("A2", 5), "過期的 401 不是失效，先留著");
    switch_impl(h, "a@x.test", Fault::None, &only_401).unwrap();
    assert_eq!(read(cred_path(h)), cred_until("A2", 5), "切回來用比較新的那份，A1 已經換掉了");
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"), "還沒核對過，不轉正");
    let renewed = cred_until("A3", later());
    fs::write(cred_path(h), &renewed).unwrap();
    sw(h, "b@x.test").unwrap();
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), renewed, "Claude 換新後核對相符才轉正");
    assert!(!quar(h).exists());
}

#[test]
fn _7644_還沒過期就_401_照舊當失效_不留() {
    let d = setup();
    let h = d.path();
    two_saved(h);
    live(h, "u-a", "a@x.test", &cred_until("A2", later()));
    switch_impl(h, "b@x.test", Fault::None, &only_401).unwrap();
    assert!(!quar(h).exists());
    fs::write(quar(h), cred_until("A2", later())).unwrap();
    switch_impl(h, "a@x.test", Fault::None, &only_401).unwrap();
    assert_eq!(read(cred_path(h)), cred("A1"));
    assert!(!quar(h).exists());
}

#[test]
fn _7644_先用了沒核對過的_結果是別人的_存的那份還在_不再用它() {
    let d = setup();
    let h = d.path();
    two_saved(h);
    live(h, "u-a", "a@x.test", &cred_until("B2", 5));
    switch_impl(h, "b@x.test", Fault::None, &only_401).unwrap();
    switch_impl(h, "a@x.test", Fault::None, &only_401).unwrap();
    fs::write(cred_path(h), cred_until("B3", later())).unwrap();
    sw(h, "b@x.test").unwrap();
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"));
    assert!(!quar(h).exists(), "核對出來不是他的，不能再拿來用");
    assert!(read(cred_path(h)).contains("ACCESS-B3"), "存回乙，切過去用的也是新的");
}

#[test]
fn _7644_開著的視窗把甲的登入寫回來_切走時存回甲_不丟掉() {
    let d = setup();
    let h = d.path();
    two_saved(h);
    fs::write(quar(h), cred("A0")).unwrap();
    live(h, "u-b", "b@x.test", &cred_until("A2", 9));
    sw(h, "a@x.test").unwrap();
    assert_eq!(read(cred_path(h)), cred_until("A2", 9), "切過去用的是剛存回的那份，不是切之前讀的舊副本");
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred_until("A2", 9));
    assert_eq!(read(dir_of(h, "b@x.test").join(CRED)), cred("B1"));
    assert!(!quar(h).exists() && read_usable_at(&dir_of(h, "a@x.test")).is_some());
}

#[test]
fn _7644_查出來是別的帳號_比存的舊_不在庫裡_沒有_refresh_token_都不存() {
    for live_cred in [cred("A0"), cred_until("C1", 9), cred_until("A2", 9).replace("FAKE-REFRESH-A2", "")] {
        let d = setup();
        let h = d.path();
        two_saved(h);
        live(h, "u-b", "b@x.test", &live_cred);
        sw(h, "a@x.test").unwrap();
        assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"), "{live_cred}");
        assert_eq!(read(cred_path(h)), cred("A1"));
        assert_eq!(emails(h), vec!["a@x.test", "b@x.test"]);
    }
}

#[test]
fn _7644_查不到但跟存的一樣_不多留一份_重新登入後舊的隔離檔清掉() {
    let d = setup();
    let h = d.path();
    two_saved(h);
    live(h, "u-a", "a@x.test", &cred("A1"));
    switch_impl(h, "b@x.test", Fault::None, &only_401).unwrap();
    assert!(!quar(h).exists());
    fs::write(quar(h), cred_until("A2", 9)).unwrap();
    live(h, "u-a", "a@x.test", &cred_until("A9", 99));
    save_current(h).unwrap();
    assert!(!quar(h).exists(), "剛登入的才算數");
}

#[test]
fn 背景檢查還沒記下第一次狀態前_ASN_切換的紀錄會清掉_之後不少報() {
    let d = setup();
    let h = d.path();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    sw(h, "b@x.test").unwrap(); // 剛開機就切換：背景檢查還沒看過
    let mut w = Watch::default();
    assert_eq!(w.check(h), None, "第一次只記下來");
    login(h, "u-a", "a@x.test", "A1"); // 別的程式換成甲
    w.check(h).expect("要報");
    login(h, "u-b", "b@x.test", "B1"); // 別的程式又換回乙：乙是 ASN 先前寫過的帳號，但那筆紀錄早該清掉
    assert!(w.check(h).is_some(), "不能被開機前留下的紀錄抵銷");
}

#[test]
fn ASN_切換後_claude_json_又被改寫_不誤報_但之後別的程式換帳號照報() {
    let d = setup();
    let h = d.path();
    login(h, "u-b", "b@x.test", "B1");
    save_current(h).unwrap();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    let mut w = Watch::default();
    w.check(h);
    sw(h, "b@x.test").unwrap();
    // 下一次背景檢查前，開著的 Claude 改寫了 .claude.json 其他欄位、也換新了權杖
    let cj_now = read(cj_path(h)).replace("\"numStartups\": 7", "\"numStartups\": 8");
    fs::write(cj_path(h), cj_now).unwrap();
    fs::write(cred_path(h), cred("B2")).unwrap();
    assert_eq!(w.check(h), None, "帳號是 ASN 寫的那個、權杖沒對到別人：不是別的程式換的");
    // 抵銷只用一次：之後別的程式把它換回甲，照報
    login(h, "u-a", "a@x.test", "A1");
    assert_eq!(w.check(h).map(|x| x.actual), Some(Some("a@x.test".into())));
    // ASN 切到乙，但緊接著權杖被換成甲存的那份（帳號資訊和權杖對不上）：照報
    login(h, "u-a", "a@x.test", "A1");
    w.check(h);
    sw(h, "b@x.test").unwrap();
    fs::write(cred_path(h), read(dir_of(h, "a@x.test").join(CRED))).unwrap();
    let x = w.check(h).unwrap();
    assert_eq!((x.actual.as_deref(), x.claimed.as_deref()), (Some("a@x.test"), Some("b@x.test")));
}

#[test]
fn 自動同步_內容相同不寫檔() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    let f = dir_of(h, "a@x.test").join(CRED);
    let g = dir_of(h, "a@x.test").join(FRAG);
    let set_ro = |ro: bool| {
        for p in [&f, &g] {
            let mut perm = fs::metadata(p).unwrap().permissions();
            perm.set_readonly(ro);
            fs::set_permissions(p, perm).unwrap();
        }
    };
    // 庫裡兩個檔設成唯讀：若真的去寫（rename 蓋過唯讀檔在 Windows 會失敗）就會變 Err；另外比修改時間
    let (m1, m2) = (fs::metadata(&f).unwrap().modified().unwrap(), fs::metadata(&g).unwrap().modified().unwrap());
    set_ro(true);
    let r = auto_sync(h);
    set_ro(false);
    assert_eq!(r, Ok(AutoOutcome::Nothing));
    assert_eq!((fs::metadata(&f).unwrap().modified().unwrap(), fs::metadata(&g).unwrap().modified().unwrap()), (m1, m2));
}

#[test]
fn 自動同步_沒登入什麼都不動() {
    let d = setup();
    let h = d.path();
    assert_eq!(auto_sync(h), Ok(AutoOutcome::Nothing));
    assert!(!store_root(h).exists(), "沒登入不可建帳號庫");
    // 只有帳號資訊、沒有權杖檔
    login(h, "u-a", "a@x.test", "A1");
    fs::remove_file(cred_path(h)).unwrap();
    assert_eq!(auto_sync(h), Ok(AutoOutcome::Nothing));
    assert!(!store_root(h).exists());
    // 有權杖檔、沒有帳號資訊
    login(h, "u-a", "a@x.test", "A1");
    fs::write(cj_path(h), "{\"numStartups\": 1}").unwrap();
    assert_eq!(auto_sync(h), Ok(AutoOutcome::Nothing));
    assert!(!store_root(h).exists());
    // 權杖檔寫到一半（不是合法 JSON）：不動帳號庫
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    fs::write(cred_path(h), "{半截").unwrap();
    assert!(auto_sync(h).is_err());
    assert_eq!(read(dir_of(h, "a@x.test").join(CRED)), cred("A1"));
}

#[test]
fn 自動同步_與切換互斥_拿著鎖時等切換做完() {
    use std::sync::{mpsc, Arc, Mutex};
    let d = setup();
    let h = d.path().to_path_buf();
    login(&h, "u-a", "a@x.test", "A1");
    save_current(&h).unwrap();
    login(&h, "u-b", "b@x.test", "B1");
    save_current(&h).unwrap();
    login(&h, "u-a", "a@x.test", "A2");
    let lock = Arc::new(Mutex::new(()));
    let guard = lock.lock().unwrap(); // 模擬切換進行中（切換指令拿的是同一把鎖）
    let (tx, rx) = mpsc::channel();
    let (l2, h2) = (lock.clone(), h.clone());
    let t = std::thread::spawn(move || tx.send(auto_tick(&l2, &h2)).unwrap());
    assert!(rx.recv_timeout(std::time::Duration::from_millis(300)).is_err(), "切換還沒做完，自動同步不可動手");
    assert_eq!(read(dir_of(&h, "a@x.test").join(CRED)), cred("A1"), "鎖著的時候庫裡沒被改");
    sw(&h, "b@x.test").unwrap(); // 切換做完（先回存甲的 A2）
    drop(guard);
    let out = rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
    t.join().unwrap();
    // 切換後目前登入是乙、和庫裡一致 → 沒有多餘動作
    assert_eq!(out, Ok(AutoOutcome::Nothing));
    assert_eq!(read(dir_of(&h, "a@x.test").join(CRED)), cred("A2"));
    assert_eq!(read(cred_path(&h)), cred("B1"));
}

#[test]
fn 背景工作與_Tauri_指令用同一把鎖() {
    let src = crate::settings::src_scan::module_source("vendors/claude/claude_accounts.rs").replace("\r\n", "\n");
    assert!(src.contains("auto_tick(&LOCK, &home)"), "背景工作要用和切換同一把 LOCK");
    let body = src.split("pub fn local_switch(email: &str)").nth(1).unwrap().split("pub fn local_list()").next().unwrap();
    assert_eq!(body.matches("lock_as(").count(), 2, "切換與重讀兩段各拿一次 LOCK（經 lock_as 記下是誰）");
    assert!(body.contains("recheck_switched("), "等待之後走不還原的重讀");
    assert!(body.find("sleep").unwrap() > body.find("};").unwrap(), "睡之前第一把鎖已放掉");
}

#[test]
fn 登入到一半不動作_連續兩次相同才算穩定() {
    let d = setup();
    let h = d.path();
    let mut st = Steady::default();
    login(h, "u-a", "a@x.test", "A1");
    assert!(!st.settled(h), "第一次看到：先不動");
    assert!(st.settled(h));
    login(h, "u-a", "a@x.test", "A2");
    assert!(!st.settled(h), "內容變了：再等一輪");
    assert!(st.settled(h));
}

#[cfg(windows)]
#[test]
fn windows_帳號庫資料夾不給其他人() {
    let d = setup();
    let h = d.path();
    login(h, "u-a", "a@x.test", "A1");
    save_current(h).unwrap();
    // icacls 的輸出是系統字碼頁（繁中是 CP950），中文使用者名稱當 UTF-8 解會壞掉（#762）；改請 PowerShell 用 UTF-8 列出 ACL
    let script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-Acl -LiteralPath $env:ASN_TEST_ACL_PATH).Access | ForEach-Object { $_.IdentityReference.Value }";
    let o = std::process::Command::new("powershell").no_window().args(["-NoProfile", "-NonInteractive", "-Command", script]).env("ASN_TEST_ACL_PATH", store_root(h)).output().unwrap();
    assert!(o.status.success(), "{o:?}");
    let t = String::from_utf8(o.stdout).unwrap().to_lowercase();
    assert!(!t.contains("everyone") && !t.contains("\\users") && !t.contains("authenticated users"), "{t}");
    assert!(t.contains(&std::env::var("USERNAME").unwrap().to_lowercase()), "{t}");
}

// ---------- 方案來源與變動記錄 ----------
fn plan_of(frag: &str, cred: Option<&str>) -> (String, &'static str) {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(".credentials.json");
    if let Some(c) = cred {
        fs::write(&f, c).unwrap();
    }
    let i = info_of(frag, "a@x.test", &f, true);
    (i.plan, i.plan_from)
}

#[test]
fn 方案來源_依序標出取到值的欄位() {
    let c = cred("p"); // 權杖檔 subscriptionType=max
    assert_eq!(plan_of(r#"{"subscriptionType":"pro","organizationType":"o","billingType":"b"}"#, Some(&c)), ("pro".into(), "subscriptionType"));
    assert_eq!(plan_of(r#"{"subscriptionType":"","organizationType":"claude_team","billingType":"b"}"#, Some(&c)), ("claude_team".into(), "organizationType"));
    assert_eq!(plan_of(r#"{"billingType":"stripe"}"#, Some(&c)), ("stripe".into(), "billingType"));
    assert_eq!(plan_of(r#"{"emailAddress":"a@x.test"}"#, Some(&c)), ("max".into(), "credentials"));
    assert_eq!(plan_of(r#"{"emailAddress":"a@x.test"}"#, None), (String::new(), PLAN_FROM_NONE));
    assert_eq!(plan_of(r#"{}"#, Some(r#"{"claudeAiOauth":{"subscriptionType":""}}"#)), (String::new(), PLAN_FROM_NONE));
}

#[test]
fn 訂閱狀態判斷表() {
    use Sub::*;
    let t = |a: Option<&str>, b: Option<&str>| subscription_state(a, b);
    assert_eq!(t(Some("claude_free"), None), Lapsed);
    assert_eq!(t(Some("free"), Some("active")), Lapsed);
    assert_eq!(t(Some("claude_max"), Some("canceled")), Lapsed, "canceled 配任何類型都失效");
    assert_eq!(t(None, Some("canceled")), Lapsed);
    for ty in ["claude_max", "claude_pro", "claude_team"] {
        assert_eq!(t(Some(ty), Some("active")), Active);
        assert_eq!(t(Some(ty), None), Active);
    }
    assert_eq!(t(None, None), Unknown);
    assert_eq!(t(Some(""), Some("  ")), Unknown, "空字串算沒拿到");
    assert_eq!(t(Some(" Claude_Free "), None), Lapsed, "不分大小寫、去空白");
    assert_eq!(t(Some("CLAUDE_MAX"), Some("CANCELED")), Lapsed);
    assert_eq!(t(Some("Claude_Max"), Some("Active")), Active);
    assert_eq!(t(Some("claude_foo"), None), Active, "看不懂的類型且沒有 canceled：不誤報失效");
    assert_eq!(t(None, Some("active")), Active);
}

#[test]
fn 訂閱欄位只取兩個字串欄位_型別不對或空的都是沒有() {
    let g = |v: serde_json::Value| org_of_profile(&v);
    assert_eq!(g(serde_json::json!({"organization":{"organization_type":"claude_max","subscription_status":"active"}})), OrgInfo { organization_type: Some("claude_max".into()), subscription_status: Some("active".into()) });
    assert_eq!(g(serde_json::json!({"organization":{"organization_type":5,"subscription_status":""}})), OrgInfo::default());
    assert_eq!(g(serde_json::json!({"account":{}})), OrgInfo::default());
    assert_eq!(g(serde_json::json!([1])), OrgInfo::default());
}

#[test]
fn 訂閱記錄_只在狀態改變時記_恢復也記_不含帳號() {
    let o = |t: Option<&str>, s: Option<&str>| OrgInfo { organization_type: t.map(String::from), subscription_status: s.map(String::from) };
    let mut l = SubLog::default();
    assert!(l.observe(&o(Some("claude_max"), Some("active"))).is_none(), "第一次就正常：不記");
    assert!(l.observe(&o(Some("claude_pro"), None)).is_none(), "還是正常（只是值變了）：不記");
    assert_eq!(l.observe(&o(Some("claude_free"), Some("canceled"))).unwrap(), "使用中的 Claude 帳號訂閱失效（方案類型 claude_free、訂閱狀態 canceled）");
    assert!(l.observe(&o(Some("free"), None)).is_none(), "還是失效：不重複記");
    assert_eq!(l.observe(&o(None, None)).unwrap(), "帳號訂閱狀態不明（查不到方案欄位）");
    assert!(l.observe(&o(None, None)).is_none());
    assert_eq!(l.observe(&o(Some("claude_max"), Some("active"))).unwrap(), "使用中的 Claude 帳號訂閱恢復正常（方案類型 claude_max、訂閱狀態 active）");
    let mut l2 = SubLog::default();
    assert!(l2.observe(&OrgInfo::default()).is_none(), "第一次就不明：起點本來就是不明，不記");
    assert!(l2.observe(&OrgInfo::default()).is_none());
    let mut l3 = SubLog::default();
    assert!(l3.observe(&o(Some("claude_free"), None)).unwrap().starts_with("使用中的 Claude 帳號訂閱失效"), "第一次就失效：記");
}

#[test]
fn 方案記錄_值不變不記_變了記一行_不含帳號與權杖() {
    let mut p = PlanLog::default();
    assert_eq!(p.observe("max", "subscriptionType").unwrap(), "Claude 使用中帳號的方案初始：max（取自 subscriptionType）");
    assert!(p.observe("max", "credentials").is_none(), "值沒變（只有來源變）不記");
    assert_eq!(p.observe("pro", "organizationType").unwrap(), "Claude 使用中帳號的方案：max → pro（取自 organizationType）");
    assert_eq!(p.observe("", PLAN_FROM_NONE).unwrap(), "Claude 使用中帳號的方案：pro → （空）（取自 無）");
    assert!(p.observe("", PLAN_FROM_NONE).is_none());
    assert_eq!(p.observe("max", "credentials").unwrap(), "Claude 使用中帳號的方案：（空） → max（取自 credentials）");
    // 走真正的 info_of：記錄行不含 email、權杖
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(".credentials.json");
    fs::write(&f, cred("Z")).unwrap();
    let i = info_of(&cj("u1", "secret@x.test"), "secret@x.test", &f, true);
    let line = PlanLog::default().observe(&i.plan, i.plan_from).unwrap();
    assert!(!line.contains("secret@x.test") && !line.contains("FAKE-") && !line.contains("Org "), "{line}");
    // 不進上報與介面的序列化
    assert!(!serde_json::to_string(&i).unwrap().contains("plan_from"));
}
