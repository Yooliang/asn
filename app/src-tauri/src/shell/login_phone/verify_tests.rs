use super::test_world::*;
use super::verify::*;
use crate::device_id::KnownPeers;
use serde_json::json;

fn me(w: &World, node_pub: &str) -> (String, String) {
    let _ = w;
    (T_NODE.to_string(), node_pub.to_string())
}

fn eval(w: &World, b: &Built, known: &KnownPeers, code: Option<&str>, backend_pub: Option<&str>, now: i64) -> Result<Approved, Denied> {
    let (node, my_pub) = me(w, &w.node_pub());
    let rid = b.rid();
    evaluate(&Me { node: &node, sign_pub: &my_pub }, &Ask { payload: &b.payload, sig: &b.sig, rid: &rid, p_node: P_NODE, backend_pub }, known, code, now)
}

#[test]
fn 沒見過的手機沒帶證明_拒絕_不算失敗次數() {
    let w = world();
    let now = now_s();
    let b = build(&w, now, None);
    let d = eval(&w, &b, &KnownPeers::default(), Some(CODE), Some(&w.phone_pub()), now).unwrap_err();
    assert_eq!((d.text, d.counts), (NEED_PAIR, false));
}

#[test]
fn 沒見過的手機帶對的證明_通過_要記住() {
    let w = world();
    let now = now_s();
    let b = build(&w, now, Some(CODE));
    let ok = eval(&w, &b, &KnownPeers::default(), Some(CODE), Some(&w.phone_pub()), now).unwrap();
    assert_eq!(ok.trust, Trust::Paired { sign_pub: w.phone_pub(), replaces_old: false });
    assert_eq!(ok.req.rid, b.rid());
}

#[test]
fn 沒有有效的配對碼_就算證明對也拒絕() {
    let w = world();
    let now = now_s();
    let b = build(&w, now, Some(CODE));
    let d = eval(&w, &b, &KnownPeers::default(), None, Some(&w.phone_pub()), now).unwrap_err();
    assert_eq!((d.text, d.counts), (NEED_PAIR, false));
}

#[test]
fn 後台換掉節點公鑰_手機算的證明綁假公鑰_真節點驗不過_並計失敗() {
    let w = world();
    let now = now_s();
    let fake = "FAKEPUBCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
    let b = build_with(&w.phone_key, fake, &w.phone_pub(), now, Some(CODE));
    let d = eval(&w, &b, &KnownPeers::default(), Some(CODE), Some(&w.phone_pub()), now).unwrap_err();
    assert_eq!((d.text, d.counts), (NEED_PAIR, true));
}

#[test]
fn 後台換掉手機公鑰_證明綁的不是這把_拒絕() {
    let w = world();
    let (_d, other) = key();
    let now = now_s();
    let b = build(&w, now, Some(CODE));
    let d = eval(&w, &b, &KnownPeers::default(), Some(CODE), Some(&other.public_b64()), now).unwrap_err();
    assert!(d.counts);
    let signed_by_other = build_with(&other, &w.node_pub(), &w.phone_pub(), now, Some(CODE));
    let d = eval(&w, &signed_by_other, &KnownPeers::default(), Some(CODE), Some(&other.public_b64()), now).unwrap_err();
    assert_eq!((d.text, d.counts), (NEED_PAIR, true));
}

#[test]
fn 配對碼錯_計失敗_文字不分辨是碼錯還是過期() {
    let w = world();
    let now = now_s();
    let b = build(&w, now, Some("7QK2M9XD4TH8WPVD"));
    let d = eval(&w, &b, &KnownPeers::default(), Some(CODE), Some(&w.phone_pub()), now).unwrap_err();
    assert_eq!((d.text, d.counts), (NEED_PAIR, true));
    let none = eval(&w, &b, &KnownPeers::default(), None, Some(&w.phone_pub()), now).unwrap_err();
    assert_eq!(none.text, d.text);
}

#[test]
fn 簽章壞與證明錯都計失敗_而且簽章先驗() {
    let w = world();
    let now = now_s();
    let good_proof_bad_sig = {
        let mut b = build(&w, now, Some(CODE));
        b.sig = w.phone_key.sign_b64(b"something else");
        b
    };
    let d = eval(&w, &good_proof_bad_sig, &KnownPeers::default(), Some(CODE), Some(&w.phone_pub()), now).unwrap_err();
    assert_eq!((d.text, d.counts), (BAD_SIGNATURE, true));
    let bad_proof_good_sig = build(&w, now, Some("7QK2M9XD4TH8WPVD"));
    let d = eval(&w, &bad_proof_good_sig, &KnownPeers::default(), Some(CODE), Some(&w.phone_pub()), now).unwrap_err();
    assert_eq!((d.text, d.counts), (NEED_PAIR, true));
}

#[test]
fn 已配對的手機_只驗簽章與編號期限_不需要碼() {
    let w = world();
    let now = now_s();
    let known = w.known_with_paired_phone();
    let b = build(&w, now, None);
    let ok = eval(&w, &b, &known, None, Some(&w.phone_pub()), now).unwrap();
    assert_eq!(ok.trust, Trust::Known);
    let ok_v2 = build(&w, now, Some("7QK2M9XD4TH8WPVD"));
    assert_eq!(eval(&w, &ok_v2, &known, None, Some(&w.phone_pub()), now).unwrap().trust, Trust::Known, "已配對的不看證明");
    let mut bad = build(&w, now, None);
    bad.sig = w.phone_key.sign_b64(b"x");
    let d = eval(&w, &bad, &known, None, Some(&w.phone_pub()), now).unwrap_err();
    assert_eq!((d.text, d.counts), (BAD_SIGNATURE, false), "已配對手機的簽章失敗不吃配對碼的次數");
}

#[test]
fn 只被看畫面記住過_沒配對過的手機_不算已配對() {
    let w = world();
    let now = now_s();
    let mut known = KnownPeers::default();
    known.remember(P_NODE, "手機", &w.phone_pub(), 1).unwrap();
    assert!(!known.paired(P_NODE));
    let b = build(&w, now, None);
    let d = eval(&w, &b, &known, Some(CODE), Some(&w.phone_pub()), now).unwrap_err();
    assert_eq!(d.text, NEED_PAIR);
    let with_proof = build(&w, now, Some(CODE));
    let ok = eval(&w, &with_proof, &known, Some(CODE), Some(&w.phone_pub()), now).unwrap();
    assert_eq!(ok.trust, Trust::Paired { sign_pub: w.phone_pub(), replaces_old: false });
}

#[test]
fn 手機換了金鑰_沒證明講舊金鑰_有證明才取代() {
    let w = world();
    let now = now_s();
    let (_d, new_key) = key();
    let known = w.known_with_paired_phone();
    let no_proof = build_with(&new_key, &w.node_pub(), &new_key.public_b64(), now, None);
    let d = eval(&w, &no_proof, &known, Some(CODE), Some(&new_key.public_b64()), now).unwrap_err();
    assert_eq!((d.text, d.counts), (OLD_KEY, false));
    let with_proof = build_with(&new_key, &w.node_pub(), &new_key.public_b64(), now, Some(CODE));
    let ok = eval(&w, &with_proof, &known, Some(CODE), Some(&new_key.public_b64()), now).unwrap();
    assert_eq!(ok.trust, Trust::Paired { sign_pub: new_key.public_b64(), replaces_old: true });
}

#[test]
fn 本文格式_第一版與第二版分開驗() {
    let w = world();
    let now = now_s();
    let known = w.known_with_paired_phone();
    let v1 = build(&w, now, None);
    let v2 = build(&w, now, Some(CODE));
    let reject = |payload: String| {
        let b = Built { sig: w.phone_key.sign_b64(payload.as_bytes()), payload, pending: build(&w, now, None).pending };
        let rid = v1.rid();
        evaluate(&Me { node: T_NODE, sign_pub: &w.node_pub() }, &Ask { payload: &b.payload, sig: &b.sig, rid: &rid, p_node: P_NODE, backend_pub: Some(&w.phone_pub()) }, &known, Some(CODE), now).unwrap_err()
    };
    assert_eq!(reject(tamper(&v1.payload, |o| { o.insert("pair_proof".into(), json!("a".repeat(64))); })).text, BAD_FORMAT, "第一版不准多欄位");
    assert_eq!(reject(tamper(&v2.payload, |o| { o.remove("pair_proof"); })).text, BAD_FORMAT, "第二版少了證明");
    assert_eq!(reject(tamper(&v2.payload, |o| { o.insert("pair_proof".into(), json!("XYZ")); })).text, BAD_FORMAT);
    assert_eq!(reject(tamper(&v1.payload, |o| { o.insert("extra".into(), json!(1)); })).text, BAD_FORMAT);
    assert_eq!(reject(tamper(&v1.payload, |o| { o.insert("v".into(), json!("asn-device-login-req-v9")); })).text, BAD_FORMAT);
    assert_eq!(reject(tamper(&v1.payload, |o| { o.insert("vendor".into(), json!("codex")); })).text, BAD_FORMAT);
    assert_eq!(reject(tamper(&v1.payload, |o| { o.insert("t_node".into(), json!("OTHER")); })).counts, false);
}

#[test]
fn 編號對不上_期限不對_拒絕() {
    let w = world();
    let now = now_s();
    let known = w.known_with_paired_phone();
    let b = build(&w, now, None);
    let node = w.node_pub();
    let go = |rid: &str, p_node: &str, at: i64| evaluate(&Me { node: T_NODE, sign_pub: &node }, &Ask { payload: &b.payload, sig: &b.sig, rid, p_node, backend_pub: Some(&w.phone_pub()) }, &known, None, at);
    assert!(go(&b.rid(), P_NODE, now).is_ok());
    assert_eq!(go("AAAAAAAAAAAAAAAAAAAAAA", P_NODE, now).unwrap_err().text, BAD_FORMAT);
    assert_eq!(go(&b.rid(), "OTHER", now).unwrap_err().text, BAD_FORMAT);
    assert!(go(&b.rid(), P_NODE, now + 15 * 60).is_err(), "到期");
    assert!(go(&b.rid(), P_NODE, now - 600).is_err(), "到期時間太遠");
}
