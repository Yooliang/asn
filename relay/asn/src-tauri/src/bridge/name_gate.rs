//! 「ASN 實際用哪個名字」的出口（#2498 PR-3a）。
//!
//! 夥伴視窗的名字（Claude 的 sessions 檔裡的 name）使用者可以隨便改：含空格、底線、超過 40 字都收。
//! ASN 自己（名單、各表、寄信、接回）只認 [`is_compliant`] 的名字；這個出口把「視窗現在的名字」（raw）
//! 換成「ASN 實際用的名字」（name），規則只留這一份：
//! - 合規 → 用 raw；
//! - 不合規、有最後一個合規的名字 → 沿用那個舊名，標成「名字待改」；
//! - 不合規、沒有舊名可沿用 → 還是照舊用 raw 對外（不讓使用者現在寄得到的視窗突然消失），標成「名字待改」；
//!   其中超過後台上限（[`super::roster::ROSTER_NAME_MAX`]）的那一筆連 raw 都不能上傳。
//!
//! 本張（3a）只把出口用在「通知」與「名單上傳判斷」；名單顯示、內部各表、送達改用 `name` 是 3b／3c。
//! 純函式、不讀檔、不寫 log。
use super::roster::ROSTER_NAME_MAX;

/// 為什麼「名字待改」
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pending {
    /// 名字合規，沒有待改
    None,
    /// 不合 ASN 的命名規則
    NotAsnRule,
    /// 不合規則、又超過後台上限、沒有舊名可退：這一筆不能上傳
    TooLongForBackend,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Effective {
    /// ASN 實際用的名字
    pub name: String,
    /// 視窗現在真正的名字（只有「找實際視窗」與「送達」可以用）
    pub raw: String,
    pub pending: Pending,
    /// `name` 是沿用的舊名
    pub from_last_good: bool,
}

impl Effective {
    /// 電腦端不上傳這一筆（沒有舊名可退、又超過後台上限）
    pub fn upload_withheld(&self) -> bool {
        self.pending == Pending::TooLongForBackend
    }
}

/// ASN 認得的名字規則：只有這一份（入口驗證 `valid_partner_name` 也是它）
pub fn is_compliant(name: &str) -> bool {
    crate::launch::config::valid_partner_name(name)
}

/// 視窗現名 `raw` 與最後一個合規的名字 `last_good`（沒有就 None）→ ASN 實際用的名字
pub fn effective(raw: &str, last_good: Option<&str>) -> Effective {
    let make = |name: &str, pending, from_last_good| Effective { name: name.to_string(), raw: raw.to_string(), pending, from_last_good };
    if is_compliant(raw) {
        return make(raw, Pending::None, false);
    }
    match last_good.filter(|g| is_compliant(g)) {
        Some(g) => make(g, Pending::NotAsnRule, true),
        None if raw.chars().count() > ROSTER_NAME_MAX => make(raw, Pending::TooLongForBackend, false),
        None => make(raw, Pending::NotAsnRule, false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 合規的名字照用_沒有待改() {
        let e = effective("T-甲", Some("舊名"));
        assert_eq!((e.name.as_str(), e.raw.as_str(), e.pending, e.from_last_good), ("T-甲", "T-甲", Pending::None, false));
        assert!(!e.upload_withheld());
    }

    #[test]
    fn 不合規_有最後合規名_沿用舊名_標待改() {
        let e = effective("my partner", Some("T-甲"));
        assert_eq!((e.name.as_str(), e.raw.as_str(), e.pending, e.from_last_good), ("T-甲", "my partner", Pending::NotAsnRule, true));
        assert!(!e.upload_withheld());
    }

    #[test]
    fn 不合規_沒有舊名_照舊用原名對外_標待改() {
        let e = effective("my partner", None);
        assert_eq!((e.name.as_str(), e.pending, e.from_last_good), ("my partner", Pending::NotAsnRule, false));
        assert!(!e.upload_withheld(), "不超過後台上限：照舊上傳");
        // 舊名本身也不合規則：當沒有
        assert_eq!(effective("my partner", Some("also bad")).name, "my partner");
        // 43 字的預設名字（含底線）不超過 60 字，照傳
        assert!(!effective(&format!("a_{}", "b".repeat(41)), None).upload_withheld());
    }

    #[test]
    fn 超過後台上限又沒有舊名_不上傳_有舊名就不算() {
        let long = format!("my partner {}", "長".repeat(59));
        assert_eq!(long.chars().count(), 70);
        let e = effective(&long, None);
        assert_eq!(e.pending, Pending::TooLongForBackend);
        assert!(e.upload_withheld());
        let e2 = effective(&long, Some("T-甲"));
        assert_eq!((e2.name.as_str(), e2.pending), ("T-甲", Pending::NotAsnRule));
        assert!(!e2.upload_withheld());
        // 剛好 60 字不算超過
        assert!(!effective(&"長 ".repeat(30), None).upload_withheld());
    }

    #[test]
    fn 出口的規則就是入口的規則() {
        for n in ["T-甲", "-甲", "a b", "a_b", "", &"長".repeat(41), &"長".repeat(40)] {
            assert_eq!(is_compliant(n), crate::launch::config::valid_partner_name(n), "{n:?}");
        }
    }
}
