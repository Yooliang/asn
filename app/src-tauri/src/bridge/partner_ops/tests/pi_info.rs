use super::*;

fn put_window(r: &Rig, extra: Value) {
    put_pi_window_ext(r, "小丙", 4001, "busy");
    let file = r.env.pi_home.join(".asn").join("pi-windows").join("psid.json");
    let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    std::fs::write(file, v.to_string()).unwrap();
}

fn look(r: &Rig) -> OpResult {
    r.run("info", json!({ "name": "小丙" }))
}

#[test]
fn pi_詳情_型號_資料夾_開啟時間_用量都有_不用開放遠端管理_也不碰任何程序() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    put_pi_proc(&r, false);
    put_window(&r, json!({ "model": "MiniMax-M3.1-Flash", "provider": "minimax", "contextUsed": 50_000, "contextLimit": 200_000 }));
    let res = look(&r);
    assert_eq!(res.status, "ok", "{}", res.detail);
    let v = res.result.unwrap();
    assert_eq!(v["pid"], 4001);
    assert_eq!(v["engine"], "pi");
    assert_eq!(v["model"], "minimax/MiniMax-M3.1-Flash");
    assert_eq!(v["cwd"], "D:/g/x");
    assert_eq!(v["started_at"], NOW - 60_000);
    assert_eq!(v["status"], "busy");
    assert_eq!(v["opened_by"], "user");
    assert_eq!(v["mod_installed"], true);
    assert_eq!(v["context"], json!({ "used": 50_000, "limit": 200_000, "percent": 25 }));
    assert_eq!(v["shell_chain"].as_array().unwrap().last().unwrap(), "node.exe");
    assert!(!v.to_string().contains("psid"), "對話編號不送出去，跟 Claude 的詳情一樣");
    assert!(r.terminated().is_empty() && r.launched().is_empty() && r.os().closed.lock().unwrap().is_empty(), "唯讀");
}

#[test]
fn pi_詳情_asn_開的講得出來_讀不到的欄位不送() {
    let r = rig(Opt::default());
    put_pi_proc(&r, true);
    put_window(&r, json!({}));
    r.os().started.lock().unwrap().remove(&4001);
    let v = look(&r).result.unwrap();
    assert_eq!(v["opened_by"], "asn");
    for key in ["model", "started_at", "context", "term_state"] {
        assert!(v.get(key).is_none(), "{key}：{v}");
    }
}

#[test]
fn pi_詳情_程序編號被別的程式拿去用就說找不到_不拿別人的資料充數() {
    let r = rig(Opt::default());
    put_pi_proc(&r, false);
    put_window(&r, json!({}));
    r.os().started.lock().unwrap().insert(4001, NOW + 1);
    let res = look(&r);
    assert_eq!((res.status, res.detail.as_str()), ("failed", PI_WINDOW_GONE));
}
