use super::test_world::*;
use super::verify::*;
use crate::device_id::KnownPeers;
use crate::device_relay::{new_paired_request, new_request, pair, PAIRED_VENDOR};

fn ask<'a>(b: &'a (crate::device_relay::Pending, String, String), pub_of_phone: &'a str, rid: &'a str) -> Ask<'a> {
    Ask { payload: &b.1, sig: &b.2, rid, p_node: P_NODE, backend_pub: Some(pub_of_phone) }
}

fn node_eval(w: &World, b: &(crate::device_relay::Pending, String, String), known: &KnownPeers, code: Option<&str>, now: i64) -> Result<Approved, Denied> {
    let rid = b.0.req.rid.clone();
    evaluate(&Me { node: T_NODE, sign_pub: &w.node_pub() }, &ask(b, &w.phone_pub(), &rid), known, code, now)
}

#[test]
fn 手機真的算出的證明_節點的驗證函式通過() {
    let w = world();
    let now = now_s();
    let b = new_paired_request(&w.phone_key, T_NODE, &w.node_pub(), P_NODE, CODE, now).unwrap();
    let ok = node_eval(&w, &b, &KnownPeers::default(), Some(CODE), now).unwrap();
    assert_eq!(ok.trust, Trust::Paired { sign_pub: w.phone_pub(), replaces_old: false });
    assert_eq!(ok.req, b.0.req);
}

#[test]
fn 配對碼輸入的各種寫法_手機正規化後節點都認() {
    let w = world();
    let now = now_s();
    for typed in ["7qk2m9xd4th8wpvc", "7QK2-M9XD-4TH8-WPVC", " 7qk2 m9xd 4th8 wpvc ", "7QK2_M9XD_4TH8_WPVC"] {
        let b = new_paired_request(&w.phone_key, T_NODE, &w.node_pub(), P_NODE, typed, now).unwrap();
        assert!(node_eval(&w, &b, &KnownPeers::default(), Some(CODE), now).is_ok(), "{typed:?}");
    }
    let o_for_zero = "7QK2M9XD4TH8WPVC".replace('0', "O");
    assert!(new_paired_request(&w.phone_key, T_NODE, &w.node_pub(), P_NODE, &o_for_zero, now).is_ok());
    assert_eq!(new_paired_request(&w.phone_key, T_NODE, &w.node_pub(), P_NODE, "7QK2", now).err(), Some(crate::device_relay::BAD_PAIR_CODE));
}

#[test]
fn 後台給手機假的節點公鑰_手機算的證明綁假公鑰_真節點拒絕並計失敗() {
    let w = world();
    let now = now_s();
    let (_d, impostor) = key();
    let b = new_paired_request(&w.phone_key, T_NODE, &impostor.public_b64(), P_NODE, CODE, now).unwrap();
    let d = node_eval(&w, &b, &KnownPeers::default(), Some(CODE), now).unwrap_err();
    assert_eq!((d.text, d.counts), (NEED_PAIR, true));
}

#[test]
fn 證明要綁手機公鑰與請求編號() {
    let w = world();
    let now = now_s();
    let a = new_paired_request(&w.phone_key, T_NODE, &w.node_pub(), P_NODE, CODE, now).unwrap();
    let other = new_paired_request(&w.phone_key, T_NODE, &w.node_pub(), P_NODE, CODE, now).unwrap();
    let proof_of = |p: &str| serde_json::from_str::<serde_json::Value>(p).unwrap()["pair_proof"].as_str().unwrap().to_string();
    assert_ne!(proof_of(&a.1), proof_of(&other.1), "每筆請求的證明不同");
    let swapped = tamper(&a.1, |o| {
        o.insert("pair_proof".into(), serde_json::json!(proof_of(&other.1)));
    });
    let sig = w.phone_key.sign_b64(swapped.as_bytes());
    let moved = (a.0, swapped, sig);
    let d = node_eval(&w, &moved, &KnownPeers::default(), Some(CODE), now).unwrap_err();
    assert!(d.counts);
}

#[test]
fn 配對成功後_手機免碼的第一版請求節點也認() {
    let w = world();
    let now = now_s();
    let first = new_paired_request(&w.phone_key, T_NODE, &w.node_pub(), P_NODE, CODE, now).unwrap();
    let Trust::Paired { sign_pub, .. } = node_eval(&w, &first, &KnownPeers::default(), Some(CODE), now).unwrap().trust else { panic!("要是第一次配對") };
    let mut known = KnownPeers::default();
    known.pair_phone(P_NODE, "手機", &sign_pub, 1).unwrap();
    let again = new_request(&w.phone_key, T_NODE, P_NODE, PAIRED_VENDOR, now).unwrap();
    let ok = node_eval(&w, &again, &known, None, now).unwrap();
    assert_eq!(ok.trust, Trust::Known);
}

#[test]
fn 沒有配對碼的手機請求_節點要求配對() {
    let w = world();
    let now = now_s();
    let b = new_request(&w.phone_key, T_NODE, P_NODE, PAIRED_VENDOR, now).unwrap();
    let d = node_eval(&w, &b, &KnownPeers::default(), Some(CODE), now).unwrap_err();
    assert_eq!((d.text, d.counts), (NEED_PAIR, false));
}

#[test]
fn 配對碼的正規化只有一份_手機用節點同一個函式() {
    let src = include_str!("../../device/device_relay.rs");
    assert!(src.contains("pair::normalise(code)") && src.contains("pair::proof(&code"));
    assert!(!src.contains("hmac::"), "證明的組裝只在 pair.rs");
}

#[test]
fn _3477_remote_forget_phone_忘記後同一支手機要重新配對_其他已配對手機不受影響() {
    let w = world();
    let now = now_s();
    let d = tempfile::tempdir().unwrap();
    let (_k, other) = key();
    crate::device_id::live::pair_phone(d.path(), P_NODE, "手機甲", &w.phone_pub(), 1_000).unwrap();
    crate::device_id::live::pair_phone(d.path(), "PNODE2", "手機乙", &other.public_b64(), 2_000).unwrap();
    let b = build(&w, now, None);
    let rid = b.rid();
    let my_pub = w.node_pub();
    let phone_pub = w.phone_pub();
    let eval = |k: &KnownPeers| evaluate(&Me { node: T_NODE, sign_pub: &my_pub }, &Ask { payload: &b.payload, sig: &b.sig, rid: &rid, p_node: P_NODE, backend_pub: Some(&phone_pub) }, k, None, now);
    assert_eq!(eval(&crate::device_id::live::known(d.path()).unwrap()).unwrap().trust, Trust::Known);
    let out = crate::headless_remote::execute(d.path(), crate::headless_remote::RemoteCmd::ForgetPhone(crate::device_id::fp_grouped(&phone_pub))).unwrap();
    assert!(out.contains("手機甲") && out.contains("重新配對"), "{out}");
    let known = crate::device_id::live::known(d.path()).unwrap();
    assert_eq!(eval(&known).unwrap_err().text, NEED_PAIR);
    assert!(known.paired("PNODE2"));
}
