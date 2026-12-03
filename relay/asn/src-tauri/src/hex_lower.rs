//! 位元組轉小寫十六進位字串。手機的一次性憑證（consent）與四選一題目的編號（known_pick）共用。

const HEX: &[u8; 16] = b"0123456789abcdef";

pub(crate) fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().flat_map(|b| [HEX[(b >> 4) as usize] as char, HEX[(b & 15) as usize] as char]).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 每個位元組兩個小寫十六進位字元() {
        assert_eq!(hex_of(&[]), "");
        assert_eq!(hex_of(&[0x00, 0x0f, 0xa5, 0xff]), "000fa5ff");
    }
}
