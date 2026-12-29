use super::*;
use crate::bridge::engines::{pi, pi_control};

const SID: &str = "psid";

fn put(r: &Rig, state: &str, extra: Value) -> PartnerId {
    put_ext(r, 7, state, extra)
}

fn put_ext(r: &Rig, ext: u64, state: &str, extra: Value) -> PartnerId {
    let dir = pi::windows_dir(&r.env.pi_home);
    std::fs::create_dir_all(&dir).unwrap();
    let mut v = json!({ "v": 1, "engine": "pi", "ext": ext, "sessionId": SID, "name": "小丙", "pid": 4001, "cwd": "D:/g/x", "state": state, "at": NOW });
    v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    std::fs::write(dir.join(format!("{SID}.json")), v.to_string()).unwrap();
    r.os().alive.lock().unwrap().insert(4001);
    rig_engine(r, "pi", "小丙", Some(SID), Some(4001))
}

fn asked(r: &Rig) -> Vec<Value> {
    let Ok(dir) = std::fs::read_dir(pi_control::control_dir(&r.env.pi_home).join(SID)) else { return vec![] };
    dir.flatten().filter(|e| !e.file_name().to_string_lossy().ends_with(".result.json")).map(|e| serde_json::from_str(&std::fs::read_to_string(e.path()).unwrap()).unwrap()).collect()
}

fn pi_answers(r: &Rig, reply: Value) {
    *r.env.pi_reply.lock().unwrap() = Some(reply);
}

fn typed(r: &Rig, id: &PartnerId, line: &str) -> (bool, String) {
    let s = crate::bridge::slash::parse_body(line).unwrap();
    r.ops.worker_command(&CommandJob { mail_id: "m1".into(), partner: id.clone(), window: "小丙".into(), command: s.command, args: s.args, from_node: "P".into(), from_agent: "u:1".into(), sender: "擁有者".into(), reply_from: "收發室".into() })
}

fn press(r: &Rig, id: &PartnerId, op: &str) -> OpResult {
    r.ops.execute(&Op::parse(&json!({ "id": "o1", "name": "小丙", "op": op, "partner_id": id.to_string() })))
}

#[test]
fn _1917_pi_停下這一輪_忙的時候也停得下來_閒著就說沒有在做() {
    let r = rig(Opt::default());
    let id = put(&r, "busy", json!({}));
    pi_answers(&r, json!({ "ok": true, "did": "aborted" }));
    let res = press(&r, &id, "interrupt");
    assert_eq!((res.status, res.detail.as_str()), ("ok", "已停下這一輪，對話留著；寄件人會收到「沒有做完」"));
    assert_eq!(asked(&r)[0]["op"], "abort");

    let r = rig(Opt::default());
    let id = put(&r, "idle", json!({}));
    assert_eq!(press(&r, &id, "interrupt").detail, "它現在沒有在做事，不用停");
    assert!(asked(&r).is_empty());
}

#[test]
fn _1917_pi_停下這一輪_沒有回應就把請求收回_擴充太舊直接說() {
    let r = rig(Opt::default());
    let id = put(&r, "busy", json!({}));
    let res = press(&r, &id, "interrupt");
    assert!(res.status == "failed" && res.detail.starts_with("pi 沒有回應"), "{}", res.detail);
    assert!(asked(&r).is_empty(), "留著的話，之後會停掉不相干的一輪");

    let r = rig(Opt::default());
    let id = put_ext(&r, 6, "busy", json!({}));
    assert_eq!(press(&r, &id, "interrupt").detail, pi_control::old_ext_self_ops());
    assert!(asked(&r).is_empty());
}

#[test]
fn _1917_pi_開新對話_還在做事或等人回答就先不開_不動它的視窗() {
    for (state, extra) in [("busy", json!({})), ("busy", json!({ "asking": { "kind": "confirm", "title": "要執行嗎？" } }))] {
        let r = rig(Opt::default());
        let id = put(&r, state, extra);
        let res = press(&r, &id, "new_chat");
        assert!(res.status == "failed" && res.detail.contains("先按「停下這一輪」"), "{}", res.detail);
        assert!(r.os().terminated.lock().unwrap().is_empty(), "做到一半的不能被關掉");
    }
    let r = rig(Opt::default());
    let id = put(&r, "idle", json!({}));
    assert!(!press(&r, &id, "new_chat").detail.contains("先按「停下這一輪」"), "閒著就不攔");
}

#[test]
fn _1917_對_pi_打斜線指令_真的執行_只能在視窗打的講清楚() {
    for (line, reply, want, good) in [
        ("/compact 只留重點", json!({ "ok": true, "did": "compacting" }), "已開始壓縮這段對話", true),
        ("/skill:review src/a", json!({ "ok": true, "did": "sent" }), "已執行 /skill:review", true),
        ("/settings", json!({ "ok": false, "error": "terminal_only" }), "沒執行 /settings：這個指令只能在它的視窗裡打", false),
        ("/fix", json!({ "ok": false, "error": "failed" }), "沒執行 /fix：pi 沒能執行這個指令", false),
    ] {
        let r = rig(Opt::default());
        let id = put(&r, "idle", json!({}));
        pi_answers(&r, reply);
        let (ok, said) = typed(&r, &id, line);
        assert!(ok == good && said.starts_with(want), "{line}: {said}");
        let sent = &asked(&r)[0];
        assert_eq!(format!("/{} {}", sent["command"].as_str().unwrap(), sent["args"].as_str().unwrap()).trim(), line);
    }
    let r = rig(Opt::default());
    let id = put(&r, "busy", json!({}));
    assert_eq!(typed(&r, &id, "/fix"), (true, "/fix：pi 正在忙，已排隊：做完這一輪就會執行".into()));
    assert_eq!(asked(&r).len(), 1);
}

#[test]
fn _1917_對_pi_打斜線指令_切換模型_改名_停下_走同一份遠端操作() {
    let r = rig(Opt::default());
    let id = put(&r, "idle", json!({}));
    pi_answers(&r, json!({ "ok": true, "model": "MiniMax-M3.1", "provider": "minimax" }));
    assert_eq!(typed(&r, &id, "/model minimax/MiniMax-M3.1"), (true, "已切換模型".into()));
    let r = rig(Opt::default());
    let id = put(&r, "idle", json!({}));
    pi_answers(&r, json!({ "ok": true, "name": "小丁" }));
    assert_eq!(typed(&r, &id, "/name 小丁"), (true, "已改名".into()));
    assert_eq!((asked(&r)[0]["op"].as_str(), asked(&r)[0]["name"].as_str()), (Some("set_name"), Some("小丁")));
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    let id = put(&r, "idle", json!({}));
    assert_eq!(typed(&r, &id, "/compact"), (false, format!("沒執行 /compact：{CONSENT_OFF}")));
    assert!(asked(&r).is_empty());
}

#[test]
fn _1917_pi_在等人回答_名單寫等你回答與問什麼_算在忙() {
    let r = rig(Opt::default());
    let id = put(&r, "busy", json!({ "asking": { "kind": "confirm", "title": "危險指令\n要執行嗎？" } }));
    let ws = pi::read_windows(&pi::windows_dir(&r.env.pi_home), NOW, |_| true);
    assert_eq!((ws[0].status.as_deref(), ws[0].detail.as_deref()), (Some("waiting"), Some("等你回答：危險指令 要執行嗎？")));
    assert!(typed(&r, &id, "/fix").1.contains("已排隊"));
    pi_answers(&r, json!({ "ok": true, "did": "aborted" }));
    assert_eq!(press(&r, &id, "interrupt").status, "ok");
}
