use super::pair::*;
use ring::hmac;
use std::collections::HashSet;

const CODE: &str = "7QK2M9XD4TH8WPVC";
const T_PUB: &str = "TPUBKEYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const P_PUB: &str = "PPUBKEYBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const RID: &str = "RID0123456789012345678";

fn parts<'a>() -> ProofParts<'a> {
    ProofParts { t_node: "TNODE", t_sign_pub: T_PUB, p_node: "PNODE", p_sign_pub: P_PUB, rid: RID }
}

#[test]
fn 產生器_十六個字元_八十位元_不含易混字() {
    assert_eq!(BITS, 80);
    assert_eq!(CODE_LEN * 5, 80);
    assert_eq!(ALPHABET.len(), 32);
    let distinct: HashSet<u8> = ALPHABET.iter().copied().collect();
    assert_eq!(distinct.len(), 32);
    for banned in [b'I', b'L', b'O', b'U'] {
        assert!(!ALPHABET.contains(&banned), "{}", banned as char);
    }
    let mut seen_codes = HashSet::new();
    let mut seen_symbols = HashSet::new();
    for _ in 0..3000 {
        let c = generate().unwrap();
        assert_eq!(c.len(), CODE_LEN);
        assert!(c.bytes().all(|b| ALPHABET.contains(&b)), "{}", *c);
        seen_symbols.extend(c.bytes());
        assert!(seen_codes.insert(c.to_string()), "不該重複");
    }
    assert_eq!(seen_symbols.len(), 32, "每個字元都用到五位元，不是只用一部分");
}

#[test]
fn 產生器_第一個字元也用滿三十二種() {
    let mut first = HashSet::new();
    for _ in 0..3000 {
        first.insert(generate().unwrap().as_bytes()[0]);
    }
    assert_eq!(first.len(), 32);
}

#[test]
fn 產生器用作業系統隨機源() {
    let src = include_str!("pair.rs");
    assert!(src.contains("SystemRandom::new().fill("));
    assert!(!src.contains("rand::thread_rng") && !src.contains("fastrand"));
}

#[test]
fn 顯示_四組每組四個字元() {
    assert_eq!(display(CODE), "7QK2-M9XD-4TH8-WPVC");
}

#[test]
fn 輸入正規化_大小寫不分_分隔線忽略() {
    for input in ["7qk2m9xd4th8wpvc", "7QK2-M9XD-4TH8-WPVC", "7qk2 m9xd 4th8 wpvc", "7QK2_M9XD_4TH8_WPVC", " 7qk2-m9xd-4th8-wpvc\n", "7q-k2m9-xd4t-h8wp-vc"] {
        assert_eq!(normalise(input).as_deref().map(String::as_str), Some(CODE), "{input:?}");
    }
}

#[test]
fn 輸入正規化_o_變零_i_與_l_變一() {
    assert_eq!(normalise("OOOO-IIII-LLLL-oilo").as_deref().map(String::as_str), Some("0000111111110110"));
    assert_eq!(normalise("0000-1111-1111-0110"), normalise("oooo-iiii-llll-oilo"));
}

#[test]
fn 輸入正規化_u_與其他字元與長度不對一律拒絕() {
    for bad in ["7QK2-M9XD-4TH8-WPVU", "7QK2-M9XD-4TH8-WPV", "7QK2-M9XD-4TH8-WPVCC", "", "7QK2-M9XD-4TH8-WPV!", "7QK2-M9XD-4TH8-WPV\u{ff23}", "7QK2-M9XD-4TH8-WPV\u{c3}"] {
        assert!(normalise(bad).is_none(), "{bad:?}");
    }
}

#[test]
fn 證明_與獨立算出的標準向量一致() {
    assert_eq!(proof(CODE, &parts()), "e2682b0c3d9baf7682a31ae646af282f18c5000510e91404b59368232f8b69d9");
}

#[test]
fn 證明_換掉任何一個欄位都對不上() {
    let good = proof(CODE, &parts());
    assert!(verify(CODE, &parts(), &good));
    let variants = [
        ProofParts { t_node: "TNODX", ..parts() },
        ProofParts { t_sign_pub: "TPUBKEYZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", ..parts() },
        ProofParts { p_node: "PNODX", ..parts() },
        ProofParts { p_sign_pub: "PPUBKEYZBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", ..parts() },
        ProofParts { rid: "RID0123456789012345679", ..parts() },
    ];
    for v in &variants {
        assert!(!verify(CODE, v, &good));
    }
    assert!(!verify("7QK2M9XD4TH8WPVD", &parts(), &good));
}

#[test]
fn 證明_節點公鑰一定在訊息裡_拿掉就會被這條抓到() {
    let without_t_pub = format!("{PROOF_TAG}\nTNODE\nPNODE\n{P_PUB}\n{RID}");
    let key = hmac::Key::new(hmac::HMAC_SHA256, CODE.as_bytes());
    let weak = crate::hex_lower::hex_of(hmac::sign(&key, without_t_pub.as_bytes()).as_ref());
    assert!(!verify(CODE, &parts(), &weak), "沒有綁節點公鑰的證明不能通過");
    let fake_node_pub = ProofParts { t_sign_pub: "FAKEPUBCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC", ..parts() };
    assert!(!verify(CODE, &fake_node_pub, &proof(CODE, &parts())), "後台給手機假的節點公鑰，真節點用自己的公鑰驗必然失敗");
    assert_ne!(proof(CODE, &parts()), proof(CODE, &fake_node_pub));
}

#[test]
fn 證明_格式不對的字串一律不通過() {
    for bad in ["", "zz", "e2682b0c", &"g".repeat(64), &"e2682b0c3d9baf7682a31ae646af282f18c5000510e91404b59368232f8b69d9".to_uppercase()[..63]] {
        assert!(!verify(CODE, &parts(), bad), "{bad:?}");
    }
}

#[test]
fn 比對走固定時間的函式() {
    let src = include_str!("pair.rs");
    assert!(src.contains("hmac::verify("));
    let body = src.split("pub fn verify(").nth(1).unwrap();
    assert!(!body.contains("== given_hex") && !body.contains("given_hex =="));
}
