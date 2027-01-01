//! 字串截斷：最多留幾個「字元」（不是位元組，中文不會被切一半），不補省略號。
//! 全專案共用（#2479 清債：ACP 引擎、名單、終端提示判讀原本各抄了一份）；要補省略號或先去空白的截法邏輯不同，各處自己寫。

/// 截到最多 `max` 個字元
pub(crate) fn clip_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

pub(crate) fn clip_utf16(text: &str, max: usize) -> String {
    static WHOLE_CHAR: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?s)(?:\p{RI}\p{RI}|\p{gcb=L}*[\p{gcb=V}\p{gcb=LV}\p{gcb=LVT}]|\p{gcb=L}+|.)(?:[\p{gcb=V}\p{gcb=T}\p{gcb=Extend}\p{gcb=SpacingMark}]|\p{gcb=ZWJ}\p{ExtPict}?)*").expect("a fixed pattern")
    });
    let mut units = 0;
    let fits = |part: &regex::Match| {
        units += part.as_str().encode_utf16().count();
        units <= max
    };
    WHOLE_CHAR.find_iter(text).take_while(fits).map(|part| part.as_str()).collect()
}

pub(crate) fn clean_text(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).collect::<String>().trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::{clip_chars, clip_utf16};

    #[test]
    fn 以字元計不是位元組_沒超過就原樣() {
        assert_eq!(clip_chars("abcdef", 3), "abc");
        assert_eq!(clip_chars("夥伴的名字", 2), "夥伴");
        assert_eq!(clip_chars("ab", 3), "ab");
        assert_eq!(clip_chars("", 3), "");
        assert_eq!(clip_chars("abc", 0), "");
    }

    #[test]
    fn 照手機的算法算長度_不切在一個字中間() {
        for one in ["長", "👍", "👍🏽", "🇹🇼", "e\u{301}", "\u{1112}\u{1161}\u{11ab}", "\u{1100}\u{1100}\u{1161}", "\u{1100}가", "नि", "👩\u{200d}💻"] {
            let size = one.encode_utf16().count();
            let text = one.repeat(80);
            for max in [60, 60 - size, 61, 59, size, size - 1] {
                let got = clip_utf16(&text, max);
                assert_eq!(got, one.repeat(max / size), "{one} 最多 {max}");
            }
        }
        assert_eq!(clip_utf16(&"長".repeat(60), 60), "長".repeat(60));
        assert_eq!(clip_utf16(&format!("{}👍", "長".repeat(58)), 60), format!("{}👍", "長".repeat(58)));
        assert_eq!(clip_utf16(&format!("{}👍", "長".repeat(59)), 60), "長".repeat(59));
        assert_eq!(clip_utf16("", 60), "");
        assert_eq!(clip_utf16("甲\n乙", 3), "甲\n乙");
        assert_eq!(clip_utf16("\u{1112}🇹🇼", 4), "\u{1112}");
    }
}
