use crate::presence_conn::{Ended, Event};
use crate::presence_view::*;
use crate::presence_wire::Roster;
use serde_json::json;

const P1: &str = "p_0123456789abcdef0123";
const P2: &str = "p_abcdef0123456789abcd";

fn roster(pairs: &[(&str, serde_json::Value)]) -> Roster {
    pairs.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
}

#[test]
fn _5111_節點對夥伴編號對狀態碼() {
    let r = roster(&[("node-a", json!({"v": 1, "p": {P1: "b", P2: "w"}})), ("node-b", json!({"v": 1, "p": {P1: "i"}}))]);
    let by = by_node_of(&r);
    assert_eq!(by["node-a"][P1], "b");
    assert_eq!(by["node-a"][P2], "w");
    assert_eq!(by["node-b"][P1], "i");
    assert_eq!(Update { joined: true, by_node: by }.payload()["by_node"]["node-a"][P2], "w");
}

#[test]
fn _5111_不認得的格式與亂填的值不收() {
    let r = roster(&[
        ("old", json!({"state": "busy"})),
        ("future", json!({"v": 2, "p": {P1: "b"}})),
        ("junk", json!({"v": 1, "p": {P1: "x", "小明": "b", P2: 7}})),
        ("empty", json!({"v": 1, "p": {}})),
        ("noP", json!({"v": 1})),
    ]);
    let by = by_node_of(&r);
    assert!(!by.contains_key("old") && !by.contains_key("future") && !by.contains_key("noP"));
    assert!(by["junk"].is_empty(), "只剩合法的：{:?}", by["junk"]);
    assert!(by["empty"].is_empty());
}

#[test]
fn _5111_加入之後收到整份名單才算可用() {
    let mut t = Tracker::default();
    assert!(!t.ready());
    assert_eq!(t.apply(Event::Joined), None, "加入成功還不算可用，也不通知畫面");
    assert!(!t.ready(), "沒收到整份名單不能報可用");
    let sync = roster(&[("node-a", json!({"v": 1, "p": {P1: "b"}}))]);
    let update = t.apply(Event::Roster(sync)).expect("收到名單要通知畫面");
    assert!(update.joined && update.by_node["node-a"][P1] == "b");
    assert!(t.ready());
}

#[test]
fn _5111_還沒加入就來的名單不理() {
    let mut t = Tracker::default();
    assert_eq!(t.apply(Event::Roster(roster(&[("n", json!({"v": 1, "p": {}}))]))), None);
    assert!(!t.ready());
}

#[test]
fn _5111_斷線_被拒_結束都退回沒有忙閒() {
    for ev in [Event::Down, Event::Refused("原因".into()), Event::Ended(Ended::RefusedTooMany)] {
        let mut t = Tracker::default();
        t.apply(Event::Joined);
        t.apply(Event::Roster(roster(&[("n", json!({"v": 1, "p": {P1: "b"}}))])));
        assert!(t.ready());
        let update = t.apply(ev).expect("要通知畫面退回名單值");
        assert_eq!(update, Update { joined: false, by_node: Default::default() });
        assert!(!t.ready());
    }
}

#[test]
fn _5111_同樣的畫面不重複通知() {
    let mut t = Tracker::default();
    assert_eq!(t.apply(Event::Down), None, "本來就是沒有，不用通知");
    t.apply(Event::Joined);
    let r = roster(&[("n", json!({"v": 1, "p": {P1: "b"}}))]);
    assert!(t.apply(Event::Roster(r.clone())).is_some());
    assert_eq!(t.apply(Event::Roster(r)), None);
}
