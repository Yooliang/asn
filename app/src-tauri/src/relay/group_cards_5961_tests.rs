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
fn _7121_補卡張數太多_找的名字太長_退回的話跟協作頁同一句() {
    let page = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../ui/lib/rooms/collab.mjs")).unwrap();
    let words = |key: &str| page.lines().find_map(|l| l.trim().strip_prefix(&format!("{key}: '"))?.strip_suffix("',")).unwrap();
    let grant = json!({ "room": "g1", "member": "~u:00000000-0000-0000-0000-000000000001", "ai": "p_0123456789abcdef0123", "kind": "ask", "count": GROUP_CARDS_MAX + 1 });
    assert_eq!(build_group_body("group_card_grant", &grant).unwrap_err(), words("grantRefused"));
    assert_eq!(build_group_body("group_card_find", &json!({ "q": "字".repeat(GROUP_CARD_FIND_MAX + 1) })).unwrap_err(), words("findRefused"));
}

fn backend_file(rel: &str) -> String {
    std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../supabase/functions/_shared").join(rel)).unwrap()
}

fn backend_const(file: &str, const_ident: &str) -> String {
    let src = backend_file(file);
    let head = format!("export const {const_ident} = ");
    src.lines().find(|l| l.starts_with(&head)).unwrap().trim_start_matches(head.as_str()).trim_end_matches(';').to_string()
}

#[test]
fn 找人字數上限與卡片上限_跟後台同一個數字() {
    assert_eq!(backend_const("groups.ts", "CARD_FIND_MAX").parse::<usize>().unwrap(), GROUP_CARD_FIND_MAX);
    assert_eq!(backend_const("card_quota.ts", "CARDS_MAX").parse::<u64>().unwrap(), GROUP_CARDS_MAX);
}

#[test]
fn 放行的群組動作_後台都認得() {
    let groups = backend_file("groups.ts");
    let start = groups.find("export const GROUP_ACTIONS = new Set([").unwrap();
    let end = start + groups[start..].find("]);").unwrap();
    let backend: Vec<&str> = groups[start..end].split('"').skip(1).step_by(2).collect();
    for a in GROUP_ACTIONS {
        assert!(backend.contains(&a), "{a} 後台不認得");
    }
}
