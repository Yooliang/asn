use super::*;
use crate::i18n::text;
use crate::bridge::engines::pi_control::{control_dir, ABORT_EXT, NO_ANSWER};

fn window(r: &Rig, ext: u64, state: &str) {
    let d = r.env.pi_home.join(".asn").join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    let v = json!({ "v": 1, "engine": "pi", "ext": ext, "sessionId": "psid", "name": "小丙", "pid": 4001, "cwd": "D:/g/x", "state": state, "at": NOW });
    std::fs::write(d.join("psid.json"), v.to_string()).unwrap();
    r.os().alive.lock().unwrap().insert(4001);
}

fn left(r: &Rig) -> Vec<Value> {
    let Ok(dir) = std::fs::read_dir(control_dir(&r.env.pi_home).join("psid")) else { return vec![] };
    dir.flatten().filter(|e| !e.file_name().to_string_lossy().ends_with(".result.json")).map(|e| serde_json::from_str(&std::fs::read_to_string(e.path()).unwrap()).unwrap()).collect()
}

fn stop(r: &Rig) -> OpResult {
    r.run("interrupt", json!({ "name": "小丙" }))
}

#[test]
fn _1918_停下_pi_這一輪_忙的時候不排隊_等它真的停了才說停了() {
    let r = rig(Opt::default());
    window(&r, ABORT_EXT, "busy");
    *r.env.pi_reply.lock().unwrap() = Some(json!({ "ok": true, "at": NOW }));
    let res = stop(&r);
    assert_eq!((res.status, res.detail), ("ok", text("zh-Hant", "partner.interrupt_told", &[])));
    assert_eq!((&left(&r)[0]["op"], &left(&r)[0]["at"]), (&json!("abort"), &json!(NOW)));
}

#[test]
fn _1918_停下_pi_閒著_沒回應_沒停成_擴充太舊_都照實說() {
    let [idle, old, stuck] = [text("zh-Hant", "partner.interrupt_idle", &[]), text("zh-Hant", "partner.interrupt_pi_old", &[]), text("zh-Hant", "partner.interrupt_pi_failed", &[])];
    for (ext, state, reply, want) in [
        (ABORT_EXT, "idle", None, idle.as_str()),
        (ABORT_EXT, "busy", Some(json!({ "ok": false, "error": "idle" })), idle.as_str()),
        (ABORT_EXT, "busy", Some(json!({ "ok": false, "error": "failed" })), stuck.as_str()),
        (ABORT_EXT, "busy", None, NO_ANSWER),
        (ABORT_EXT - 1, "busy", None, old.as_str()),
    ] {
        let r = rig(Opt::default());
        window(&r, ext, state);
        let answered = reply.is_some();
        *r.env.pi_reply.lock().unwrap() = reply;
        let res = stop(&r);
        assert_eq!((res.status, res.detail.as_str()), ("failed", want));
        assert!(answered || left(&r).is_empty(), "留著的話，之後會停掉不相干的一輪：{want}");
    }
}
