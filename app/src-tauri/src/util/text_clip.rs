//! 字串截斷：最多留幾個「字元」（不是位元組，中文不會被切一半），不補省略號。
//! 全專案共用（#2479 清債：ACP 引擎、名單、終端提示判讀原本各抄了一份）；要補省略號或先去空白的截法邏輯不同，各處自己寫。

/// 截到最多 `max` 個字元
pub(crate) fn clip_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

#[cfg(test)]
mod tests {
    use super::clip_chars;

    #[test]
    fn 以字元計不是位元組_沒超過就原樣() {
        assert_eq!(clip_chars("abcdef", 3), "abc");
        assert_eq!(clip_chars("夥伴的名字", 2), "夥伴");
        assert_eq!(clip_chars("ab", 3), "ab");
        assert_eq!(clip_chars("", 3), "");
        assert_eq!(clip_chars("abc", 0), "");
    }
}
