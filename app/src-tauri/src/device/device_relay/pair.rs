use ring::hmac;
use ring::rand::{SecureRandom, SystemRandom};
use zeroize::Zeroizing;

pub const CODE_LEN: usize = 16;
pub const BITS: usize = 80;
pub const PROOF_TAG: &str = "asn-pair-v1";
pub const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const RANDOM_BYTES: usize = BITS / 8;
const _: () = assert!(CODE_LEN * 5 == BITS);

pub fn generate() -> Result<Zeroizing<String>, &'static str> {
    let mut raw = Zeroizing::new([0u8; RANDOM_BYTES]);
    SystemRandom::new().fill(&mut raw[..]).map_err(|_| "產生配對碼失敗")?;
    let mut bits: u128 = 0;
    for b in raw.iter() {
        bits = (bits << 8) | u128::from(*b);
    }
    let mut out = Zeroizing::new(String::with_capacity(CODE_LEN));
    for i in (0..CODE_LEN).rev() {
        out.push(ALPHABET[((bits >> (i * 5)) & 31) as usize] as char);
    }
    Ok(out)
}

pub fn display(code: &str) -> String {
    code.as_bytes().chunks(4).map(|c| String::from_utf8_lossy(c).into_owned()).collect::<Vec<_>>().join("-")
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn normalise(input: &str) -> Option<Zeroizing<String>> {
    let mut out = Zeroizing::new(String::with_capacity(CODE_LEN));
    for c in input.chars() {
        let c = c.to_ascii_uppercase();
        let mapped = match c {
            '-' | '_' => continue,
            w if w.is_whitespace() => continue,
            'O' => '0',
            'I' | 'L' => '1',
            other => other,
        };
        if !mapped.is_ascii() || !ALPHABET.contains(&(mapped as u8)) {
            return None;
        }
        out.push(mapped);
    }
    (out.len() == CODE_LEN).then_some(out)
}

pub struct ProofParts<'a> {
    pub t_node: &'a str,
    pub t_sign_pub: &'a str,
    pub p_node: &'a str,
    pub p_sign_pub: &'a str,
    pub rid: &'a str,
}

fn message(p: &ProofParts) -> String {
    format!("{PROOF_TAG}\n{}\n{}\n{}\n{}\n{}", p.t_node, p.t_sign_pub, p.p_node, p.p_sign_pub, p.rid)
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn proof(code: &str, p: &ProofParts) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, code.as_bytes());
    crate::hex_lower::hex_of(hmac::sign(&key, message(p).as_bytes()).as_ref())
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

pub fn verify(code: &str, p: &ProofParts, given_hex: &str) -> bool {
    let Some(tag) = unhex(given_hex) else { return false };
    let key = hmac::Key::new(hmac::HMAC_SHA256, code.as_bytes());
    hmac::verify(&key, message(p).as_bytes(), &tag).is_ok()
}
