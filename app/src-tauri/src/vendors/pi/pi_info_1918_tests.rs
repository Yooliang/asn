use super::*;

#[test]
fn _1918_pi_視窗看得到詳情_遠端開關關著也看得到_不碰它() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    put_pi_window(&r, "小丙", 4001);
    let f = r.env.pi_home.join(".asn").join("pi-windows").join("psid.json");
    let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
    v["model"] = json!("claude-sonnet-5");
    v["provider"] = json!("anthropic");
    (v["contextUsed"], v["contextLimit"]) = (json!(50_000), json!(200_000));
    std::fs::write(&f, v.to_string()).unwrap();
    r.os().started.lock().unwrap().insert(4001, NOW - 60_000);
    let res = r.run("info", json!({ "name": "小丙" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let i = res.result.unwrap();
    assert_eq!((&i["pid"], &i["engine"], &i["cwd"], &i["started_at"], &i["opened_by"]), (&json!(4001), &json!("pi"), &json!("D:/g/x"), &json!(NOW - 60_000), &json!("user")));
    assert_eq!((&i["model"], &i["status"], &i["context"]), (&json!("anthropic/claude-sonnet-5"), &json!("idle"), &json!({ "used": 50_000, "limit": 200_000, "percent": 25 })));
    assert!(i.get("mod_installed").is_none(), "Claude 外掛那一列跟 pi 無關");
    let ctl = r.env.pi_home.join(".asn").join("pi-control");
    assert!(!ctl.exists() && r.terminated().is_empty() && r.launched().is_empty());
    r.os().started.lock().unwrap().insert(4001, NOW + 1);
    assert_eq!(r.run("info", json!({ "name": "小丙" })).detail, PI_WINDOW_GONE, "編號被後來開的程式用掉，不把別人的資料當成它的");
    put_pi_window(&r, "小丙", 4001);
    r.os().started.lock().unwrap().clear();
    let i = r.run("info", json!({ "name": "小丙" })).result.unwrap();
    assert!(i["model"].is_null() && i["started_at"].is_null() && i.get("context").is_none(), "不知道的不猜：{i}");
}
