use super::*;
use crate::secret_remote::crypto::RequestKey;

const ID: &str = "11111111-2222-4333-8444-555555555555";
const HASH: &str = "ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12ab12";
const CODE: &str = "FAKECODE#FAKESTATE";

fn code(s: &str) -> Zeroizing<String> {
    Zeroizing::new(s.to_string())
}

fn listing(public: &str, kind: &str) -> Value {
    json!({ "requests": [
        { "id": "99999999-2222-4333-8444-555555555555", "ask_kind": "login_code", "body_hash": HASH, "req_pub": public },
        { "id": ID, "ask_kind": kind, "body_hash": HASH, "req_pub": public, "login_url": "https://claude.ai/oauth/authorize?x=1" },
    ], "recent": [] })
}

#[test]
fn _3867_回覆內容只有密文_請求公鑰解得回原授權碼() {
    let key = RequestKey::generate().unwrap();
    let body = reply_body(ID, &listing(&key.public_b64(), LOGIN_CODE_KIND), &code(CODE)).unwrap();
    assert_eq!(body["id"], ID);
    assert_eq!(body["hash"], HASH);
    assert!(!body.to_string().contains(CODE), "回覆裡不能有授權碼明文");
    assert_eq!(&key.open(ID, body["cipher"].as_str().unwrap()).unwrap()[..], CODE.as_bytes());
}

#[test]
fn _3867_編號大小寫不拘_但只認登入碼那一種請求() {
    let key = RequestKey::generate().unwrap();
    assert!(reply_body(&ID.to_ascii_uppercase(), &listing(&key.public_b64(), LOGIN_CODE_KIND), &code(CODE)).is_ok());
    assert_eq!(reply_body(ID, &listing(&key.public_b64(), "trust"), &code(CODE)), Err(ENDED_TEXT));
    assert_eq!(reply_body("00000000-2222-4333-8444-555555555555", &listing(&key.public_b64(), LOGIN_CODE_KIND), &code(CODE)), Err(ENDED_TEXT));
    assert_eq!(reply_body(ID, &json!({ "requests": [] }), &code(CODE)), Err(ENDED_TEXT));
    assert_eq!(reply_body(ID, &json!({}), &code(CODE)), Err(ENDED_TEXT));
}

#[test]
fn _3867_清單裡缺公鑰或雜湊_不送() {
    let mut l = listing("", LOGIN_CODE_KIND);
    l["requests"][1].as_object_mut().unwrap().remove("req_pub");
    assert_eq!(reply_body(ID, &l, &code(CODE)), Err(ENDED_TEXT));
    let mut l = listing("", LOGIN_CODE_KIND);
    l["requests"][1].as_object_mut().unwrap().remove("body_hash");
    assert_eq!(reply_body(ID, &l, &code(CODE)), Err(ENDED_TEXT));
    assert_eq!(reply_body(ID, &listing("不是金鑰", LOGIN_CODE_KIND), &code(CODE)), Err(SEAL_TEXT));
}

#[test]
fn _3867_授權碼格式不對_不加密_錯誤字不帶內容() {
    let key = RequestKey::generate().unwrap();
    let l = listing(&key.public_b64(), LOGIN_CODE_KIND);
    for bad in ["", "a b", "含中文", "a\nb", &"a".repeat(513)] {
        let r = reply_body(ID, &l, &code(bad));
        assert_eq!(r, Err(FORMAT_TEXT), "{bad:?}");
    }
}

#[test]
fn _3867_同一個碼每次加密結果不同() {
    let key = RequestKey::generate().unwrap();
    let l = listing(&key.public_b64(), LOGIN_CODE_KIND);
    let a = reply_body(ID, &l, &code(CODE)).unwrap();
    let b = reply_body(ID, &l, &code(CODE)).unwrap();
    assert_ne!(a["cipher"], b["cipher"]);
}
