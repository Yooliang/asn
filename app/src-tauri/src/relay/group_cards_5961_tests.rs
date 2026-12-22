use super::*;
use serde_json::json;
use super::builders::{GROUP_CARDS_MAX, GROUP_CARD_FIND_MAX};

#[test]
fn 協作頁四個動作_電腦與手機都放行() {
    for a in ["group_card_empty_list", "group_card_default_set", "group_card_find", "group_card_grant"] {
        assert!(GROUP_ACTIONS.contains(&a), "{a}");
    }
}

#[test]
fn 用完清單_不帶任何欄位() {
    assert_eq!(build_group_body("group_card_empty_list", &json!({})).unwrap(), json!({}));
    assert_eq!(build_group_body("group_card_empty_list", &json!({ "p_user": "偷塞", "room": "g1" })).unwrap(), json!({}));
    assert!(build_group_body("group_card_empty_list", &json!(null)).is_err());
}

#[test]
fn 預設張數_兩個數字都要在零到上限之間() {
    assert_eq!(
        build_group_body("group_card_default_set", &json!({ "ask": 10, "exec": 0, "p_user": "偷塞" })).unwrap(),
        json!({ "ask": 10, "exec": 0 })
    );
    assert_eq!(build_group_body("group_card_default_set", &json!({ "ask": GROUP_CARDS_MAX, "exec": GROUP_CARDS_MAX })).unwrap()["ask"], json!(GROUP_CARDS_MAX));
    for bad in [
        json!({ "ask": 10 }),
        json!({ "exec": 3 }),
        json!({ "ask": -1, "exec": 3 }),
        json!({ "ask": 1.5, "exec": 3 }),
        json!({ "ask": "10", "exec": 3 }),
        json!({ "ask": 10, "exec": GROUP_CARDS_MAX + 1 }),
    ] {
        assert!(build_group_body("group_card_default_set", &bad).is_err(), "{bad}");
    }
}

#[test]
fn 找人_去頭尾空白_空字太長控制字元都擋() {
    assert_eq!(build_group_body("group_card_find", &json!({ "q": "  小美 ", "room": "g1" })).unwrap(), json!({ "q": "小美" }));
    let max = "字".repeat(GROUP_CARD_FIND_MAX);
    assert_eq!(build_group_body("group_card_find", &json!({ "q": max })).unwrap()["q"], json!(max));
    for bad in [json!({}), json!({ "q": "" }), json!({ "q": "   " }), json!({ "q": 3 }), json!({ "q": "小\u{0000}美" }), json!({ "q": "字".repeat(GROUP_CARD_FIND_MAX + 1) })] {
        assert!(build_group_body("group_card_find", &bad).is_err(), "{bad}");
    }
}

#[test]
fn 找人字數上限_跟後台同一個數字() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../supabase/functions/_shared/groups.ts");
    let groups = std::fs::read_to_string(path).unwrap();
    let line = groups.lines().find(|l| l.starts_with("export const CARD_FIND_MAX = ")).unwrap();
    assert_eq!(line.trim_start_matches("export const CARD_FIND_MAX = ").trim_end_matches(';').parse::<usize>().unwrap(), GROUP_CARD_FIND_MAX);
}
