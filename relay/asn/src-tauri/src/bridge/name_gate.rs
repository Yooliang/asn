//! 「ASN 實際用哪個名字」的出口（#2498 PR-3a）。
//!
//! 夥伴視窗的名字（Claude 的 sessions 檔裡的 name）使用者可以隨便改：含空格、底線、超過 40 字都收。
//! ASN 自己（名單、各表、寄信、接回）只認 [`is_compliant`] 的名字；這個出口把「視窗現在的名字」（raw）
//! 換成「ASN 實際用的名字」（name），規則只留這一份：
//! - 合規 → 用 raw；
//! - 不合規、有最後一個合規的名字 → 沿用那個舊名，標成「名字待改」；
//! - 不合規、沒有舊名可沿用 → 還是照舊用 raw 對外（不讓使用者現在寄得到的視窗突然消失），標成「名字待改」。
//!
//! 3a 把規則（[`is_compliant`]）與最後合規名的來源接到「改名當下的通知」；3b-1 接上送達（`name_map.rs` 的對照表）與「同一個名字」的判斷（[`same_name`]）；
//! 名單顯示、內部各表改用 `name` 要等 [`display_effective`] 打開（最後一張）；接回是 3c。
//! 純函式、不讀檔、不寫 log。
/// 為什麼「名字待改」
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pending {
    /// 名字合規，沒有待改
    None,
    /// 不合 ASN 的命名規則
    NotAsnRule,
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

/// ASN 認得的名字規則：只有這一份（入口驗證 `valid_partner_name` 也是它）
pub fn is_compliant(name: &str) -> bool {
    crate::launch::config::valid_partner_name(name)
}

/// 名單顯示、各表與寄信用的名字，要不要改用 [`effective`] 給的名字（#2498 最後一張小 PR 才打開；現在一律照原名）。
/// 關著時 `name_map` 的對照表是空的：ASN 用的名字就是視窗現名，行為與以前相同
pub const fn display_effective() -> bool {
    false
}

/// 「同一個名字」只有這一份判斷：撞名判斷、送達比對、回報對回都用它，不要自己寫 `==`。
/// 目前只認已實測確認的一條：全形空格（U+3000）與半形空格視為相同；大小寫、前後空白、全形半形英數字等待實測結果再加，不要先猜
pub fn same_name(a: &str, b: &str) -> bool {
    fn canon(s: &str) -> std::borrow::Cow<'_, str> {
        if s.contains('\u{3000}') {
            std::borrow::Cow::Owned(s.replace('\u{3000}', " "))
        } else {
            std::borrow::Cow::Borrowed(s)
        }
    }
    canon(a) == canon(b)
}

/// 視窗現名 `raw` 與最後一個合規的名字 `last_good`（沒有就 None）→ ASN 實際用的名字
pub fn effective(raw: &str, last_good: Option<&str>) -> Effective {
    let make = |name: &str, pending, from_last_good| Effective { name: name.to_string(), raw: raw.to_string(), pending, from_last_good };
    if is_compliant(raw) {
        return make(raw, Pending::None, false);
    }
    match last_good.filter(|g| is_compliant(g)) {
        Some(g) => make(g, Pending::NotAsnRule, true),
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
    }

    #[test]
    fn 不合規_有最後合規名_沿用舊名_標待改() {
        let e = effective("my partner", Some("T-甲"));
        assert_eq!((e.name.as_str(), e.raw.as_str(), e.pending, e.from_last_good), ("T-甲", "my partner", Pending::NotAsnRule, true));
    }

    #[test]
    fn 不合規_沒有舊名_照舊用原名對外_標待改() {
        let e = effective("my partner", None);
        assert_eq!((e.name.as_str(), e.pending, e.from_last_good), ("my partner", Pending::NotAsnRule, false));
        // 舊名本身也不合規則：當沒有
        assert_eq!(effective("my partner", Some("also bad")).name, "my partner");
        // 70 字含空格、沒有舊名：一樣照舊用原名（不隱藏）
        let long = format!("my partner {}", "長".repeat(59));
        assert_eq!(effective(&long, None).name, long);
        assert_eq!(effective(&long, Some("T-甲")).name, "T-甲");
    }

    #[test]
    fn 同一個名字_全形空格與半形空格相同() {
        assert!(same_name("甲 乙", "甲\u{3000}乙"));
        assert!(same_name("甲\u{3000}乙", "甲 乙"));
        assert!(same_name("T-甲", "T-甲"));
        assert!(!same_name("T-甲", "T-乙"));
    }

    /// 目前的規則：只有全形／半形空格。其他差異等西川實測結果出來再加，這裡寫明「現在不相同」，加規則時要連這支一起改
    #[test]
    fn 同一個名字_其他差異目前不算相同_等實測() {
        assert!(!same_name("Abc", "abc"), "大小寫：未實測");
        assert!(!same_name("甲 ", "甲"), "結尾空白：未實測");
        assert!(!same_name(" 甲", "甲"), "前導空白：未實測");
        assert!(!same_name("ＡＢ", "AB"), "全形英數字：未實測");
    }

    #[test]
    fn 名單顯示切換預設關著() {
        assert!(!display_effective());
    }

    #[test]
    fn 出口的規則就是入口的規則() {
        for n in ["T-甲", "-甲", "a b", "a_b", "", &"長".repeat(41), &"長".repeat(40)] {
            assert_eq!(is_compliant(n), crate::launch::config::valid_partner_name(n), "{n:?}");
        }
    }
}
