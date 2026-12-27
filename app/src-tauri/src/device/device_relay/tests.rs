use super::*;
use crate::device_id::{load_or_create, KnownPeers};

const NOW: i64 = 1_800_000_000;
const URL: &str = "https://auth.openai.com/codex/device";
const CODE: &str = "ABCD-EFGH1";

fn key() -> (tempfile::TempDir, DeviceKey) {
    let d = tempfile::tempdir().unwrap();
    let k = load_or_create(d.path(), &crate::auth::PlainFile).unwrap();
    (d, k)
}

/// 手機 P、電腦 T，T 認得 P
struct World {
    _d: Vec<tempfile::TempDir>,
    p: DeviceKey,
    t: DeviceKey,
    t_known: KnownPeers,
}

fn world() -> World {
    let (d1, p) = key();
    let (d2, t) = key();
    let mut t_known = KnownPeers::default();
    t_known.remember("PH", "手機", &p.public_b64(), 1).unwrap();
    t_known.set_login_ok("PH", true, Some(&p.public_b64()));
    World { _d: vec![d1, d2], p, t, t_known }
}

fn verify(w: &World, payload: &str, sig: &str) -> Result<Request, Refuse> {
    verify_request(payload, sig, "codex", "PC", "PH", Some(&w.p.public_b64()), &w.t_known, NOW)
}

#[test]
fn 正規化_鍵排序_沒有空白_字串照規則跳脫() {
    assert_eq!(canon(&[("b", json!(1)), ("a", json!("x\"y")), ("c", json!("中"))]), r#"{"a":"x\"y","b":1,"c":"中"}"#);
}

#[test]
fn 來回_手機發起_電腦驗過加密_手機驗章後解開() {
    let w = world();
    let (pending, payload, sig) = new_request(&w.p, "PC", "PH", "codex", NOW).unwrap();
    assert_eq!(pending.req.exp, NOW + MAX_LIFETIME_SECS);
    let req = verify(&w, &payload, &sig).unwrap();
    assert_eq!(req, pending.req);
    let s = seal(&req, URL, CODE, NOW + 600, &w.t).unwrap();
    assert_eq!(B64.decode(&s.cipher).unwrap().len(), CIPHER_BYTES, "密文固定長度");
    assert!(s.cipher.len() <= 4096 && s.t_eph_pub.len() == 43 && s.t_sig.len() == 86, "合後台的格式");
    let c = pending.open(&w.t.public_b64(), &s.t_eph_pub, &s.cipher, &s.t_sig, NOW + 1).unwrap();
    assert_eq!((c.url.as_str(), c.code.as_str(), c.code_exp), (URL, CODE, NOW + 600));
}

#[test]
fn 電腦_任何一條不過就拒絕() {
    let w = world();
    let (_, payload, sig) = new_request(&w.p, "PC", "PH", "codex", NOW).unwrap();
    // 不認得的手機：一律拒絕（第一次見到也不接受）
    assert_eq!(verify_request(&payload, &sig, "codex", "PC", "PH", None, &KnownPeers::default(), NOW), Err(Refuse::UnknownPhone));
    // 後台給的公鑰和本機記住的不同
    let (_d, other) = key();
    assert_eq!(verify_request(&payload, &sig, "codex", "PC", "PH", Some(&other.public_b64()), &w.t_known, NOW), Err(Refuse::KeyChanged));
    // 別把金鑰簽的
    assert_eq!(verify(&w, &payload, &other.sign_b64(payload.as_bytes())), Err(Refuse::BadSignature));
    // 改過一個字
    assert_eq!(verify(&w, &payload.replace("\"PC\"", "\"PX\""), &sig), Err(Refuse::BadSignature));
    // 種類、對象不對
    assert!(matches!(verify_request(&payload, &sig, "grok", "PC", "PH", None, &w.t_known, NOW), Err(Refuse::Bad(_))));
    assert!(matches!(verify_request(&payload, &sig, "codex", "PC2", "PH", None, &w.t_known, NOW), Err(Refuse::Bad(_))));
    assert!(matches!(verify_request(&payload, &sig, "agy", "PC", "PH", None, &w.t_known, NOW), Err(Refuse::Bad(_))));
    // 過期、到期太遠
    assert_eq!(verify_request(&payload, &sig, "codex", "PC", "PH", None, &w.t_known, NOW + MAX_LIFETIME_SECS), Err(Refuse::Expired));
    assert_eq!(verify_request(&payload, &sig, "codex", "PC", "PH", None, &w.t_known, NOW - 2 * CLOCK_SKEW_SECS), Err(Refuse::Expired));
    // 全部對了才過（rid 有沒有處理過由呼叫端用存檔的紀錄查）
    assert!(verify(&w, &payload, &sig).is_ok());
}

#[test]
fn _4072_手機要求登入_帶本人證明而且內容全對才記公鑰() {
    let w = world();
    let (pending, payload, sig) = new_request(&w.p, "PC", "PH", "codex", NOW).unwrap();
    let pk = w.p.public_b64();
    let ask = |p_signed: bool, rid: &str, sig: &str| crate::relay::DeviceAsk { rid: rid.into(), payload: payload.clone(), sig: sig.into(), p_node: "PH".into(), p_sign_pub: Some(pk.clone()), p_signed };
    let rid = pending.req.rid.as_str();
    assert_eq!(signed_key_to_record(&ask(true, rid, &sig), "codex", "PC", NOW), Some(pk.as_str()));
    let (_d, other) = key();
    for (bad, kind, me, now) in [
        (ask(false, rid, &sig), "codex", "PC", NOW),
        (ask(true, "another-rid", &sig), "codex", "PC", NOW),
        (ask(true, rid, &other.sign_b64(payload.as_bytes())), "codex", "PC", NOW),
        (ask(true, rid, &sig), "codex", "PC2", NOW),
        (ask(true, rid, &sig), "grok", "PC", NOW),
        (ask(true, rid, &sig), "codex", "PC", NOW + MAX_LIFETIME_SECS),
        (crate::relay::DeviceAsk { p_node: "PH2".into(), ..ask(true, rid, &sig) }, "codex", "PC", NOW),
    ] {
        assert_eq!(signed_key_to_record(&bad, kind, me, now), None, "{kind} {me} {now} {} {}", bad.p_node, bad.p_signed);
    }
}

#[test]
fn _4072_手機要求登入_記公鑰只走查過本人證明的那一個出口() {
    let live = crate::settings::src_scan::prod_source(include_str!("../../lib/remote_setup.rs"));
    assert!(live.contains("if let Some(pk) = device_relay::signed_key_to_record(d, &ask.kind, &relay.node, now)"), "記公鑰前要先查本人證明");
    assert_eq!(live.matches("trust_signed_request(").count(), 1, "只有一個地方記");
}

#[test]
fn _4072_手機要求登入_種類長度節點代號不合的_簽得再對也不記() {
    let w = world();
    let (pending, _, _) = new_request(&w.p, "PC", "PH", "codex", NOW).unwrap();
    let pk = w.p.public_b64();
    let record = |kind: &str, me: &str, p_node: &str| {
        let req = Request { rid: pending.req.rid.clone(), t_node: me.into(), p_node: p_node.into(), vendor: kind.into(), p_eph_pub: pending.req.p_eph_pub.clone(), exp: pending.req.exp };
        let payload = req.payload();
        let sig = w.p.sign_b64(payload.as_bytes());
        let ask = crate::relay::DeviceAsk { rid: req.rid.clone(), payload, sig, p_node: p_node.into(), p_sign_pub: Some(pk.clone()), p_signed: true };
        signed_key_to_record(&ask, kind, me, NOW).is_some()
    };
    assert!(record("codex", "PC", "PH"), "對照組要記得下來");
    assert!(!record("zzz", "PC", "PH"), "不支援的登入種類");
    assert!(!record("codex", "PC", "P H"), "節點代號格式不對");
    assert!(!record("codex", &"P".repeat(1100), "PH"), "本文超過上限");
}

#[test]
fn 電腦_只認正規化的本文_多欄位或換寫法就算簽了也不收() {
    let w = world();
    let (pending, _, _) = new_request(&w.p, "PC", "PH", "codex", NOW).unwrap();
    let r = &pending.req;
    let spaced = r.payload().replace(",", ", ");
    let extra = r.payload().replacen('{', "{\"x\":1,", 1);
    let bad_rid = Request { rid: "short".into(), ..r.clone() }.payload();
    let zero_pub = Request { p_eph_pub: B64.encode([0u8; 32]), ..r.clone() }.payload();
    for p in [spaced, extra, bad_rid, zero_pub] {
        let sig = w.p.sign_b64(p.as_bytes());
        assert!(matches!(verify(&w, &p, &sig), Err(Refuse::Bad(_))), "{p}");
    }
}

#[test]
fn 電腦_認得這支手機但本人沒允許替這台登入_就拒絕() {
    let w = world();
    let (_, payload, sig) = new_request(&w.p, "PC", "PH", "codex", NOW).unwrap();
    let mut k = w.t_known.clone();
    k.set_login_ok("PH", false, None);
    assert_eq!(verify_request(&payload, &sig, "codex", "PC", "PH", None, &k, NOW), Err(Refuse::NotAllowed));
    // 只看過畫面（第一次記住）也一樣不允許
    let mut fresh = KnownPeers::default();
    fresh.remember("PH", "手機", &w.p.public_b64(), 1).unwrap();
    assert_eq!(verify_request(&payload, &sig, "codex", "PC", "PH", None, &fresh, NOW), Err(Refuse::NotAllowed));
}

#[test]
fn 不認得與沒允許_回給手機的句子一樣_後台分辨不出這台認不認得那支手機() {
    assert_eq!(Refuse::UnknownPhone.text(), Refuse::NotAllowed.text());
    assert_eq!(Refuse::KeyChanged.text(), Refuse::NotAllowed.text(), "金鑰變了也同一句");
    assert_eq!(Refuse::NotAllowed.text(), NOT_ALLOWED_TEXT);
}

#[test]
fn 兩台時間差太多_7415_被說過期時要提到時間() {
    let t = Refuse::Expired.text();
    assert!(t.starts_with("要求已經過期") && t.contains("時間不準") && t.contains("自動設定時間"), "{t}");
}

#[test]
fn 代碼只收英數與連字號_兩端都擋() {
    let w = world();
    let (_, payload, sig) = new_request(&w.p, "PC", "PH", "codex", NOW).unwrap();
    let req = verify(&w, &payload, &sig).unwrap();
    for bad in ["ABCD EFGH", "ABCD<x>", "代碼", "", &"A".repeat(65)] {
        assert!(seal(&req, URL, bad, NOW + 600, &w.t).is_err(), "{bad}");
    }
}

#[test]
fn 手機_別人用自己的金鑰加密一組代碼塞進來_驗章不過就丟棄() {
    let w = world();
    let (pending, payload, sig) = new_request(&w.p, "PC", "PH", "codex", NOW).unwrap();
    let req = verify(&w, &payload, &sig).unwrap();
    // 知道請求內容（後台看得到）的人，用自己的設備金鑰加密自己的網址＋代碼
    let (_d, evil) = key();
    let s = seal(&req, URL, "EVIL-CODE1", NOW + 600, &evil).unwrap();
    assert_eq!(pending.open(&w.t.public_b64(), &s.t_eph_pub, &s.cipher, &s.t_sig, NOW + 1).unwrap_err(), "收到的內容驗不過");
}

#[test]
fn 手機_密文或簽章任何一處被改就丟棄() {
    let w = world();
    let mk = || {
        let (pending, payload, sig) = new_request(&w.p, "PC", "PH", "codex", NOW).unwrap();
        let req = verify(&w, &payload, &sig).unwrap();
        let s = seal(&req, URL, CODE, NOW + 600, &w.t).unwrap();
        (pending, s)
    };
    // 改密文中間一個位元組
    let (p, s) = mk();
    let mut raw = B64.decode(&s.cipher).unwrap();
    raw[100] ^= 1;
    assert!(p.open(&w.t.public_b64(), &s.t_eph_pub, &B64.encode(&raw), &s.t_sig, NOW + 1).is_err());
    // 改密文開頭的代碼到期時間（想延長）
    let (p, s) = mk();
    let mut raw = B64.decode(&s.cipher).unwrap();
    raw[8] ^= 1;
    assert!(p.open(&w.t.public_b64(), &s.t_eph_pub, &B64.encode(&raw), &s.t_sig, NOW + 1).is_err());
    // 換掉 T 的一次性公鑰
    let (p, s) = mk();
    let (p2, _, _) = new_request(&w.p, "PC", "PH", "codex", NOW).unwrap();
    assert!(p.open(&w.t.public_b64(), &p2.req.p_eph_pub, &s.cipher, &s.t_sig, NOW + 1).is_err());
    // 拿別筆請求的回應
    let (p, _) = mk();
    let (_, s2) = mk();
    assert!(p.open(&w.t.public_b64(), &s2.t_eph_pub, &s2.cipher, &s2.t_sig, NOW + 1).is_err());
    // 代碼已經過期
    let (p, s) = mk();
    assert_eq!(p.open(&w.t.public_b64(), &s.t_eph_pub, &s.cipher, &s.t_sig, NOW + 600).unwrap_err(), "登入代碼已經過期");
}

#[test]
fn 手機_網址不是這一家的登入主機就丟棄() {
    let w = world();
    for url in ["https://accounts.x.ai/device", "https://auth.openai.com.evil.example/x", "http://auth.openai.com/x", "https://auth.openai.com/a b"] {
        let (pending, payload, sig) = new_request(&w.p, "PC", "PH", "codex", NOW).unwrap();
        let req = verify(&w, &payload, &sig).unwrap();
        let s = seal(&req, url, CODE, NOW + 600, &w.t).unwrap();
        assert!(pending.open(&w.t.public_b64(), &s.t_eph_pub, &s.cipher, &s.t_sig, NOW + 1).is_err(), "{url}");
    }
}

#[test]
fn 電腦_代碼到期不晚於請求到期_太長或空的不加密() {
    let w = world();
    let (pending, payload, sig) = new_request(&w.p, "PC", "PH", "grok", NOW).unwrap();
    let req = verify_request(&payload, &sig, "grok", "PC", "PH", None, &w.t_known, NOW).unwrap();
    assert!(seal(&req, "https://accounts.x.ai/x", "", NOW + 60, &w.t).is_err());
    assert!(seal(&req, &format!("https://accounts.x.ai/{}", "a".repeat(1100)), CODE, NOW + 60, &w.t).is_err());
    let s = seal(&req, "https://accounts.x.ai/device", "ABCD-EFGH", NOW + 99_999, &w.t).unwrap();
    assert_eq!(s.code_exp, req.exp, "壓到請求到期");
    let c = pending.open(&w.t.public_b64(), &s.t_eph_pub, &s.cipher, &s.t_sig, NOW + 1).unwrap();
    assert_eq!(c.code.as_str(), "ABCD-EFGH");
}

#[test]
fn 除錯輸出不帶網址代碼或金鑰() {
    let w = world();
    let (pending, payload, sig) = new_request(&w.p, "PC", "PH", "codex", NOW).unwrap();
    let req = verify(&w, &payload, &sig).unwrap();
    let s = seal(&req, URL, CODE, NOW + 600, &w.t).unwrap();
    let dbg = format!("{s:?} {pending:?}");
    assert!(!dbg.contains(&s.cipher) && !dbg.contains(&s.t_sig) && !dbg.contains(&req.p_eph_pub), "{dbg}");
    let c = pending.open(&w.t.public_b64(), &s.t_eph_pub, &s.cipher, &s.t_sig, NOW + 1).unwrap();
    let dbg = format!("{c:?}");
    assert!(!dbg.contains(CODE) && !dbg.contains("openai"), "{dbg}");
}

#[test]
fn 網址檢查_只收這一家的登入主機_https_ascii_沒帳密_埠只能_443() {
    assert!(url_ok(URL, "codex"));
    assert!(url_ok("https://auth.openai.com/codex/device?x=1#y", "codex"));
    let long = format!("https://auth.openai.com/{}", "a".repeat(2100));
    for bad in [
        "javascript:alert(1)", "data:text/html,<b>x</b>", "http://auth.openai.com/x", "ftp://auth.openai.com/x", "HTTPS://auth.openai.com/x", " https://auth.openai.com/x",
        "https://user@auth.openai.com/x", "https://auth.openai.com@evil.example/x", "https://auth.openai.com:8443/x", "https://auth.openai.com.evil.example/x",
        "https://evil.example/auth.openai.com", "https://sub.auth.openai.com/x", "https://accounts.x.ai/device", "https://claude.ai/x", "https://auth.openai.com/a b",
        "https://auth.openai.com/\u{4e2d}", "https://auth.openai.com/a\\b", "https://auth.openai.com/\u{202e}x", "", long.as_str(),
    ] {
        assert!(!url_ok(bad, "codex"), "{bad:?}");
    }
    assert!(!url_ok(URL, "agy") && !url_ok(URL, ""), "不認得的種類一律不收");
    assert!(url_ok("https://accounts.x.ai/device", "grok") && !url_ok(URL, "grok"));
}
