use super::*;
use serde_json::json;
use super::builders::GROUP_CARDS_MAX;

const PID: &str = "p_0123456789abcdef0123";
const X: &str = "x:22222222-2222-2222-2222-222222222222";

#[test]
fn 讀身分備註與張數_只送群組代號() {
    assert!(GROUP_ACTIONS.contains(&"group_note_list"));
    assert_eq!(build_group_body("group_note_list", &json!({ "room": "g1", "p_user": "偷塞" })).unwrap(), json!({ "room": "g1" }));
    assert!(build_group_body("group_note_list", &json!({})).is_err());
}

#[test]
fn 補卡_成員鍵夥伴卡別張數照送_沒給改成就是加上() {
    assert!(GROUP_ACTIONS.contains(&"group_card_grant"));
    assert_eq!(
        build_group_body("group_card_grant", &json!({ "room": "g1", "member": X, "ai": PID, "kind": "exec", "count": 2, "p_user": "偷塞" })).unwrap(),
        json!({ "room": "g1", "member": X, "ai": PID, "kind": "exec", "count": 2, "set": false })
    );
    let u = "~u:11111111-1111-1111-1111-111111111111";
    assert_eq!(
        build_group_body("group_card_grant", &json!({ "room": "g1", "member": u, "ai": PID, "kind": "ask", "count": 0, "set": true })).unwrap(),
        json!({ "room": "g1", "member": u, "ai": PID, "kind": "ask", "count": 0, "set": true })
    );
}

#[test]
fn 補卡_格式不對的不送() {
    let ok = json!({ "room": "g1", "member": X, "ai": PID, "kind": "ask", "count": 1 });
    let with = |k: &str, v: Value| {
        let mut b = ok.clone();
        b[k] = v;
        b
    };
    for bad in [
        with("member", json!("T~財務")),
        with("member", json!("x:abc")),
        with("member", json!("y:22222222-2222-2222-2222-222222222222")),
        with("ai", json!("p_123")),
        with("ai", json!("T~財務")),
        with("kind", json!("all")),
        with("count", json!(0)),
        with("count", json!(-1)),
        with("count", json!(1.5)),
        with("count", json!("3")),
        with("set", json!("true")),
        with("count", json!(GROUP_CARDS_MAX + 1)),
        with("room", json!("")),
    ] {
        assert!(build_group_body("group_card_grant", &bad).is_err(), "{bad}");
    }
}

#[test]
fn 補卡_改成也不能超過上限_沒給改成方式算加上() {
    let ok = |b: Value| build_group_body("group_card_grant", &b);
    let base = json!({ "room": "g1", "member": X, "ai": PID, "kind": "ask" });
    let with = |extra: Value| {
        let mut b = base.clone();
        for (k, v) in extra.as_object().unwrap() {
            b[k] = v.clone();
        }
        b
    };
    assert!(ok(with(json!({ "set": true, "count": GROUP_CARDS_MAX + 1 }))).is_err());
    assert_eq!(ok(with(json!({ "set": true, "count": GROUP_CARDS_MAX }))).unwrap()["count"], json!(GROUP_CARDS_MAX));
    assert_eq!(ok(with(json!({ "set": null, "count": 1 }))).unwrap()["set"], json!(false));
}

fn backend_file(rel: &str) -> String {
    std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../supabase/functions/_shared").join(rel)).unwrap()
}

#[test]
fn 群組動作名單都在後台名單裡_卡片上限跟後台同一份() {
    let groups = backend_file("groups.ts");
    let start = groups.find("export const GROUP_ACTIONS = new Set([").unwrap();
    let end = start + groups[start..].find("]);").unwrap();
    let backend: Vec<&str> = groups[start..end].split('"').skip(1).step_by(2).collect();
    let missing: Vec<&str> = GROUP_ACTIONS.iter().copied().filter(|a| !backend.contains(a)).collect();
    assert!(missing.is_empty(), "電腦端放行、後台卻沒有的群組動作：{missing:?}");
    assert!(GROUP_ACTIONS.contains(&"group_note_list") && GROUP_ACTIONS.contains(&"group_card_grant"));
    let quota = backend_file("card_quota.ts");
    let line = quota.lines().find(|l| l.starts_with("export const CARDS_MAX = ")).unwrap();
    assert_eq!(line.trim_start_matches("export const CARDS_MAX = ").trim_end_matches(';').parse::<u64>().unwrap(), GROUP_CARDS_MAX);
}
