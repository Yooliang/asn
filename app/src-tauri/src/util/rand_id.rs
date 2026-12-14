//! 隨機 UUID（第 4 版）。寄信的 client_id、群組回覆通知、觀看編號都用這一份。
use crate::hex_lower::hex_of;

/// 取不到系統亂數時回 Err，由呼叫端決定怎麼處理（回給畫面的錯誤、或直接中止）
pub(crate) fn try_uuid_v4() -> Result<String, getrandom::Error> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b)?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h = hex_of(&b);
    Ok(format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32]))
}

/// 由固定來源導出的 UUID（第 8 版，SHA-256 前 16 位元組）：同樣的來源永遠同一個值，要「重做也算同一件事」時用（#2212）
pub(crate) fn derived_uuid(seed: &str) -> String {
    let mut h = crate::hex_lower::sha256_hex(seed.as_bytes()).into_bytes();
    h[12] = b'8';
    h[16] = b"89ab"[usize::from(h[16] % 4)];
    let h = String::from_utf8_lossy(&h);
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

/// 取不到系統亂數就中止（和原本各處自己寫的行為一樣）
pub(crate) fn uuid_v4() -> String {
    try_uuid_v4().expect("系統亂數不可用")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 是第四版的小寫_uuid_而且每次不同() {
        let a = uuid_v4();
        let p: Vec<&str> = a.split('-').collect();
        assert_eq!(p.iter().map(|s| s.len()).collect::<Vec<_>>(), [8, 4, 4, 4, 12]);
        assert!(a.chars().all(|c| c == '-' || c.is_ascii_digit() || ('a'..='f').contains(&c)));
        assert!(p[2].starts_with('4'), "第 13 個字元是版本 4：{a}");
        assert!(matches!(p[3].as_bytes()[0], b'8' | b'9' | b'a' | b'b'), "變體位元是 10：{a}");
        assert_ne!(a, uuid_v4());
        assert!(try_uuid_v4().is_ok());
    }
}
