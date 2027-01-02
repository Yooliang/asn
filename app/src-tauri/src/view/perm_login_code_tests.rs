use super::login_code_req::{is_login_code, plan, Ended, Plan, Whose};
use crate::login_code_reply::code_ok;
use super::*;
use crate::secret_remote::crypto::{seal, RequestKey};
use serde_json::json;

const ID: &str = "11111111-2222-4333-8444-555555555555";
const HASH: &str = "ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12";
const CODE: &str = "FAKECODE#FAKESTATE";
const LAUNCH: &str = "aaaaaaaa-2222-4333-8444-555555555555";

fn pair() -> (RequestKey, String) {
    let key = RequestKey::generate().unwrap();
    let public = key.public_b64();
    (key, public)
}

fn row(cipher: Option<&str>) -> serde_json::Value {
    let mut r = json!({ "id": ID, "body_hash": HASH, "ask_kind": "login_code", "launch_id": LAUNCH });
    if let Some(c) = cipher {
        r["cipher"] = json!(c);
    }
    r
}

fn tracked() -> Option<(String, String)> {
    Some((window_key("小乙"), HASH.to_string()))
}

fn launch_ok(_: &str) -> Option<String> {
    Some(LAUNCH.to_string())
}

fn is_cancel(p: &Plan) -> bool {
    matches!(p, Plan::Cancel)
}

#[test]
fn _3867_密文對得上_解出授權碼才準備送() {
    let (key, public) = pair();
    let cipher = seal(ID, &public, CODE.as_bytes()).unwrap();
    match plan(ID, Some(key), tracked(), &row(Some(&cipher)), &launch_ok) {
        Plan::Send { whose, hash, code } => {
            assert_eq!((whose, hash.as_str()), (Whose::Window("小乙".into()), HASH));
            assert_eq!(&code[..], CODE.as_bytes());
        }
        other => panic!("該送卻是 {other:?}"),
    }
}

#[test]
fn _3867_login_code_沒拿到密文_一律當取消_不送任何字() {
    let (key, _) = pair();
    assert!(is_cancel(&plan(ID, Some(key), tracked(), &row(None), &launch_ok)));
    let (key, _) = pair();
    let mut empty = row(None);
    empty["cipher"] = json!(null);
    assert!(is_cancel(&plan(ID, Some(key), tracked(), &empty, &launch_ok)));
    let (key, _) = pair();
    let mut number = row(None);
    number["cipher"] = json!(7);
    assert!(is_cancel(&plan(ID, Some(key), tracked(), &number, &launch_ok)));
}

#[test]
fn _3867_login_code_解密失敗_一律當取消_不送任何字() {
    let (key, _) = pair();
    assert!(is_cancel(&plan(ID, Some(key), tracked(), &row(Some("not-a-cipher")), &launch_ok)));
    let (key, _) = pair();
    let (_, other_public) = pair();
    let wrong_key = seal(ID, &other_public, CODE.as_bytes()).unwrap();
    assert!(is_cancel(&plan(ID, Some(key), tracked(), &row(Some(&wrong_key)), &launch_ok)));
    let (key, public) = pair();
    let other_id = seal("99999999-2222-4333-8444-555555555555", &public, CODE.as_bytes()).unwrap();
    assert!(is_cancel(&plan(ID, Some(key), tracked(), &row(Some(&other_id)), &launch_ok)), "請求編號對不上的密文解不開");
}

#[test]
fn _3867_login_code_沒有私鑰或不認得這一筆_也是取消() {
    let (_, public) = pair();
    let cipher = seal(ID, &public, CODE.as_bytes()).unwrap();
    assert!(is_cancel(&plan(ID, None, tracked(), &row(Some(&cipher)), &launch_ok)), "程式重開過、私鑰不在了");
    let (key, public) = pair();
    let cipher = seal(ID, &public, CODE.as_bytes()).unwrap();
    assert!(is_cancel(&plan(ID, Some(key), None, &row(Some(&cipher)), &launch_ok)));
}

#[test]
fn _3867_解得開但內容或視窗對不上_回失敗不送() {
    let send = |tweak: &dyn Fn(&mut serde_json::Value), code: &[u8], launch: &dyn Fn(&str) -> Option<String>| {
        let (key, public) = pair();
        let mut r = row(Some(&seal(ID, &public, code).unwrap()));
        tweak(&mut r);
        plan(ID, Some(key), tracked(), &r, launch)
    };
    assert!(matches!(send(&|r| r["body_hash"] = json!("0".repeat(64)), CODE.as_bytes(), &launch_ok), Plan::Fail { .. }), "雜湊對不上");
    assert!(matches!(send(&|_| {}, CODE.as_bytes(), &|_| Some("bbbbbbbb-2222-4333-8444-555555555555".into())), Plan::Fail { .. }), "已經不是當初開的那扇");
    assert!(matches!(send(&|_| {}, CODE.as_bytes(), &|_| None), Plan::Fail { .. }));
    for bad in ["abc\rdef", "abc\ndef", "abc\u{1b}[Adef", "abc def", "", "中文碼", &"a".repeat(513)] {
        if bad.is_empty() {
            continue;
        }
        assert!(matches!(send(&|_| {}, bad.as_bytes(), &launch_ok), Plan::Fail { why, .. } if why == super::login_code_req::FORMAT_TEXT), "{bad:?} 不能送進終端");
    }
}

#[test]
fn _3867_規劃結果印出來看不到授權碼() {
    let (key, public) = pair();
    let cipher = seal(ID, &public, CODE.as_bytes()).unwrap();
    let shown = format!("{:?}", plan(ID, Some(key), tracked(), &row(Some(&cipher)), &launch_ok));
    assert!(!shown.contains("FAKE") && shown.contains("Send"), "{shown}");
}

#[test]
fn _3867_授權碼可以出現的字() {
    assert!(code_ok(CODE.as_bytes()) && code_ok(b"abc-DEF_123#xyz.~+/=") && code_ok(&[b'a'; 512]));
    assert!(!code_ok(b"") && !code_ok(&[b'a'; 513]) && !code_ok(b"a b") && !code_ok(b"a\tb") && !code_ok(b"a\x7fb") && !code_ok("é".as_bytes()));
}

#[test]
fn _3867_只有請求種類是_login_code_的列才走這條() {
    assert!(is_login_code(&row(None)));
    for other in [json!({ "ask_kind": "window" }), json!({ "ask_kind": "login" }), json!({}), json!({ "ask_kind": null })] {
        assert!(!is_login_code(&other), "{other}");
    }
}

fn login_offer() -> crate::launch::term::PhoneOffer {
    crate::launch::term::PhoneOffer { name: "小乙".into(), text: crate::launch::claude_screen::LOGIN_CODE_PHONE_TEXT.into(), complete: true, options: Vec::new(), options_full: Vec::new(), options_typed: Vec::new(), tells_after: Vec::new(), risk: Default::default(), full_len: 6, hash: HASH.into() }
}

#[test]
fn _3867_建請求的內容_種類是_login_code_網址與公鑰另外由讀畫面那步補() {
    let notice = crate::launch::term::PartnerNotice { name: "小乙".into(), code: "login_code", partner_id: None };
    let e = Entry { origin: Origin::Window { notice, launch_id: LAUNCH.into() }, offer: login_offer() };
    let body = e.body();
    assert_eq!(body["ask_kind"], "login_code");
    assert_eq!(body["launch_id"], LAUNCH);
    assert!(body.get("login_url").is_none() && body.get("req_pub").is_none());
    assert!(body["options"].as_array().unwrap().is_empty() && body.get("options_full").is_none());
    assert_eq!(body["prompt_text"], "等你貼授權碼");
    assert!(!body.to_string().contains("http"));
}

fn track_with_key(t: &mut Tracker, id: &str, now: u64) {
    t.plan(&[("win:小乙".to_string(), HASH.to_string())], now);
    t.created("win:小乙", id, now);
    t.login_keys.insert(id, RequestKey::generate().unwrap());
}

#[test]
fn _3867_請求一結束私鑰就清掉_領走_逾時_撤回_換框_後台說過期() {
    let offers = vec![("win:小乙".to_string(), HASH.to_string())];
    let mut t = Tracker::default();
    track_with_key(&mut t, ID, NOW_MS);
    t.drop_stale_keys();
    assert_eq!(t.login_keys.len(), 1, "請求還在，私鑰要留著等答覆");

    t.take(ID);
    t.drop_stale_keys();
    assert_eq!(t.login_keys.len(), 0, "領走之後");

    let mut t = Tracker::default();
    track_with_key(&mut t, ID, NOW_MS);
    t.plan(&offers, NOW_MS + 600_001);
    t.drop_stale_keys();
    assert_eq!(t.login_keys.len(), 0, "逾時沒人答");

    let mut t = Tracker::default();
    track_with_key(&mut t, ID, NOW_MS);
    for i in 1..=3 {
        t.plan(&[], NOW_MS + i);
    }
    t.drop_stale_keys();
    assert_eq!(t.login_keys.len(), 0, "畫面上的框不見了（撤回）");

    let mut t = Tracker::default();
    track_with_key(&mut t, ID, NOW_MS);
    t.closed(ID);
    t.drop_stale_keys();
    assert_eq!(t.login_keys.len(), 0, "後台說過期");

    let mut t = Tracker::default();
    track_with_key(&mut t, ID, NOW_MS);
    let other = vec![("win:小乙".to_string(), "cd".repeat(32))];
    t.plan(&other, NOW_MS + 1);
    t.plan(&other, NOW_MS + 2);
    t.drop_stale_keys();
    assert_eq!(t.login_keys.len(), 0, "換成另一個框");
}

const NOW_MS: u64 = 1_000_000;

#[test]
fn _3867_守門_領到的列先看種類_login_code_不走數字鍵那條() {
    let src = crate::settings::src_scan::prod_source(include_str!("perm_remote.rs")).replace("\r\n", "\n");
    let body = src.split("async fn execute_taken(").nth(1).unwrap();
    let body = &body[..body.find("\n    }\n").unwrap()];
    let at = |s: &str| body.find(s).unwrap_or_else(|| panic!("execute_taken 要有 {s}"));
    assert!(at("tracker.login_keys.remove(id)") < at("tracker.take(id)") + 1);
    assert!(at("login_code_req::finish(") < at("plan_taken("), "login_code 要先分流，不進 plan_taken");
    assert!(at("login_code_req::is_login_code(row)") < at("plan_taken("));
    assert!(src.matches("tracker.drop_stale_keys();").count() == 2, "領取與每輪掃描結束都要清");
}

#[test]
fn _3867_守門_這支檔不寫_log_不格式化_只有一處送授權碼() {
    let src = crate::settings::src_scan::prod_source(include_str!("perm_login_code.rs")).replace("\r\n", "\n");
    for banned in ["elog!", "println!", "eprintln!", "log_event", "ui_log", "format!(", "dbg!", "panic!", "{:?}", "json!(", "std::fs", "write("] {
        assert!(!src.contains(banned), "不能出現 {banned}");
    }
    assert_eq!((src.matches("window_login_code_send(").count(), src.matches("partner_login_code_send(").count()), (1, 1), "視窗和夥伴各一處");
    assert!(src.find("Plan::Send {").unwrap() < src.find("window_login_code_send(").unwrap(), "只有在準備送的那一支才送");
    assert_eq!(src.matches("RequestKey::generate()").count(), 1);
    assert_eq!(src.matches(".open(").count(), 1, "解密只用 crypto.rs 的 open");
    assert!(!src.contains("agreement::") && !src.contains("aead::") && !src.contains("ring::"), "不另寫加解密");
}

#[test]
fn _3867_守門_建請求時網址與公鑰來自重讀畫面那一步_失敗只記固定代號() {
    let src = crate::settings::src_scan::prod_source(include_str!("perm_remote.rs")).replace("\r\n", "\n");
    let tick = src.split("pub async fn tick(").nth(1).unwrap();
    let create = &tick[tick.find("login_code_req::attach(").unwrap()..];
    assert!(create.find("Err(code)").unwrap() < create.find("send_create(").unwrap(), "讀不到網址就不建請求");
    assert!(create.contains("log_event(data_dir, \"perm_create_failed\", \"-\", &hash, 0, code)"));
    assert!(create.contains("tracker.login_keys.insert(&id, key)"));
}

#[test]
fn _3867_沒送成的登入碼請求_同一頁還在就再發一筆_重開前只發一次() {
    let mut t = Tracker::default();
    let o = [("甲".to_string(), "h1".to_string())];
    t.plan(&o, 1_000);
    t.created("甲", "r1", 1_000);
    assert_eq!(t.take("r1"), Some(("甲".to_string(), "h1".to_string())));
    assert!(t.plan(&o, 4_000).is_empty(), "拿過之後同一頁不再發");
    t.reopen("甲");
    assert_eq!(t.plan(&o, 7_000), vec![Action::Create { name: "甲".into(), hash: "h1".into(), quiet: false }]);
    t.created("甲", "r2", 7_000);
    assert!(t.plan(&o, 10_000).is_empty(), "發出去之後又只發一次");
}

#[test]
fn _3867_重開只動有登記的那扇視窗() {
    let mut t = Tracker::default();
    t.reopen("沒有這扇");
    assert!(t.plan(&[], 1_000).is_empty());
}

#[test]
fn _3867_領取後的處理_登入碼走完後按結果重開() {
    let src = include_str!("perm_remote.rs");
    let at = src.find("let window = taken.as_ref()").expect("找不到登入碼的處理");
    let block = &src[at..at + 400];
    assert!(block.contains("login_code_req::finish(") && block.contains(".reopen()") && block.contains("tracker.reopen(&name)"), "{block}");
}

#[test]
fn _3867_領取後的處理_取消_被擋_送字失敗才重開_送成功與視窗不見不重開() {
    assert!(Ended::Cancelled.reopen());
    assert!(Ended::Refused.reopen());
    assert!(Ended::SendFailed.reopen());
    assert!(!Ended::Sent.reopen());
    assert!(!Ended::Gone.reopen());
}

const PARTNER: &str = "p_54e3bf19f2b249b481a8";

#[test]
fn _7526_名單上的夥伴_解開後照代號送_不看開窗編號() {
    let planned = |who: &str| {
        let (key, public) = pair();
        let r = row(Some(&seal(ID, &public, CODE.as_bytes()).unwrap()));
        plan(ID, Some(key), Some((who.to_string(), HASH.to_string())), &r, &|_| panic!("夥伴不查開窗編號"))
    };
    match planned(PARTNER) {
        Plan::Send { whose, hash, code } => {
            assert_eq!((whose, hash.as_str()), (Whose::Partner(PARTNER.parse().unwrap()), HASH));
            assert_eq!(&code[..], CODE.as_bytes());
        }
        other => panic!("該送卻是 {other:?}"),
    }
    assert!(is_cancel(&planned("小乙")), "認不出是誰就取消，不拿名字找");
}

#[test]
fn _7526_名單上的夥伴建請求_種類是貼授權碼_不帶開窗編號() {
    let body = Entry { origin: Origin::Partner(PARTNER.parse().unwrap()), offer: login_offer() }.body();
    assert_eq!((body["ask_kind"].as_str(), body["prompt_text"].as_str()), (Some("login_code"), Some("等你貼授權碼")));
    assert!(body.get("launch_id").is_none() && body.get("login_url").is_none() && !body.to_string().contains("http"));
}

#[test]
fn _7526_守門_這台自己的對話不出貼授權碼的框_瀏覽器已經開在這台() {
    let local = crate::settings::src_scan::prod_source(include_str!("ask_local.rs"));
    assert!(local.contains(".filter(|o| !o.is_login_code())"));
}

#[cfg(term_host)]
#[test]
fn _7526_送碼前重查_已經不在等的夥伴或視窗_不送() {
    use super::login_code_req::still_there;
    assert!(still_there(&Whose::Partner("p_00000000000000007526".parse().unwrap())).is_none());
    assert!(still_there(&Whose::Window("7526 沒有這扇".into())).is_none());
    let src = include_str!("perm_login_code.rs");
    let finish = src.split("async fn finish(").nth(1).unwrap();
    let gone = finish.find("let Some(origin) = still_there(&whose) else").expect("送之前要重查");
    assert!(finish[gone..].find("return Ended::Gone").unwrap() < finish[gone..].find("_login_code_send(").unwrap());
    assert!(!finish[..gone].contains("_login_code_send("));
}
