use super::*;

fn info_with(extra: Value) -> Value {
    let r = rig(Opt { asn_host: true, ..Opt::default() });
    let mut status = json!({ "sessionId": "sid-220", "at": NOW - 1000, "state": "idle", "model": "claude-sonnet-5-5" });
    status.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    r.status_file("sid-220", status);
    r.run("info", json!({})).result.unwrap()
}

#[test]
fn 詳情_思考強度_狀態檔有就帶出() {
    for level in ["low", "medium", "high", "xhigh", "max"] {
        let v = info_with(json!({ "effort": level }));
        assert_eq!(v["effort"], level);
        assert_eq!(v["model"], "claude-sonnet-5-5");
    }
}

#[test]
fn 詳情_思考強度_不認得的值不帶_其他欄位照舊() {
    for bad in [json!("ultra"), json!("HIGH"), json!("high "), json!(""), json!("高"), json!(3), json!(null), json!({ "level": "high" })] {
        let v = info_with(json!({ "effort": bad }));
        assert!(v.get("effort").is_none(), "{bad}：{v}");
        assert_eq!(v["mod_installed"], true);
    }
}

#[test]
fn 詳情_思考強度_舊外掛沒寫_狀態檔過期_沒有外掛_都沒有這一欄() {
    let old = info_with(json!({}));
    assert!(old.get("effort").is_none(), "{old}");
    assert_eq!(old["mod_installed"], true);
    let stale = info_with(json!({ "effort": "high", "at": NOW - 3_600_000 }));
    assert!(stale.get("effort").is_none(), "{stale}");
    let none = rig(Opt::default()).run("info", json!({})).result.unwrap();
    assert!(none.get("effort").is_none(), "{none}");
    assert_eq!(none["status"], "idle");
}
