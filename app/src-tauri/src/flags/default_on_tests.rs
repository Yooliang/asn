//! 預設開的開關（#2945 ②）：`ASN_FORWARD_EXACT` 沒設就是開，值 trim 後剛好是 "0" 才關。其他旗標的讀法不變。
use super::*;

fn t(v: Option<&str>) -> bool {
    on_default_from(&|_| v.map(String::from), "ASN_FORWARD_EXACT")
}

#[test]
fn 沒設_空字串_1_true_都是開_只有剛好_0_才關() {
    assert!(t(None), "未設定＝開");
    for s in ["", " ", "1", " 1 ", "true", "TRUE", "yes", "2", "00", "off", "false"] {
        assert!(t(Some(s)), "{s:?} 不是剛好的 0，要算開");
    }
    for s in ["0", " 0 ", "\t0\n"] {
        assert!(!t(Some(s)), "{s:?} 要關");
    }
}

#[test]
fn 登記表_轉交原文替換預設開_型別與預設值釘住() {
    let f = find("ASN_FORWARD_EXACT").unwrap();
    assert_eq!(f.typed, Typed::DefaultOn);
    assert_eq!(f.pin, Pin::Value("true"));
    assert!(f.default.starts_with("開") && f.default.contains("設 0 關"));
    assert!(f.legacy.is_none() && crate::envc::legacy("ASN_FORWARD_EXACT").is_none());
}

#[test]
fn 強制生效仍是剛好_1_才開_沒設是關() {
    let u = |v: Option<&str>| on_exact_1_from(&|_| v.map(String::from), "ASN_FORWARD_EXACT_UNVERIFIED");
    assert!(!u(None) && !u(Some("0")) && !u(Some("true")) && !u(Some("")));
    assert!(u(Some("1")) && u(Some(" 1 ")));
    assert_eq!(find("ASN_FORWARD_EXACT_UNVERIFIED").unwrap().typed, Typed::Exact1);
    assert_eq!(find("ASN_WAIT_ALERT").unwrap().typed, Typed::Exact1, "別的旗標沒被動到");
}
