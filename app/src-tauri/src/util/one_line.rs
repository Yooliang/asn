pub(crate) fn is_one_line(s: &str) -> bool {
    !s.chars().any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}

#[cfg(test)]
mod tests {
    use super::is_one_line;

    #[test]
    fn 換行_控制字元_分行分段符號都不算一行() {
        for bad in ["改標題\n下一行", "改\r標題", "改\t標題", "改\u{0}標題", "改\u{7f}標題", "改\u{85}標題", "改\u{2028}標題", "改\u{2029}標題"] {
            assert!(!is_one_line(bad), "{bad:?}");
        }
        for ok in ["", "改標題", "改 標題　😀"] {
            assert!(is_one_line(ok), "{ok:?}");
        }
    }
}
