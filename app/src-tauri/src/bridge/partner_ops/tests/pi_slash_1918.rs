use super::*;
use crate::bridge::engines::pi_control::{control_dir, COMMAND_EXT};
use crate::i18n::text;

fn pi(r: &Rig, ext: u64, state: &str) -> PartnerId {
    let d = r.env.pi_home.join(".asn").join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    let v = json!({ "v": 1, "engine": "pi", "ext": ext, "sessionId": "psid", "name": "小丙", "pid": 4001, "cwd": "D:/g/x", "state": state, "model": "MiniMax-M3.1", "at": NOW });
    std::fs::write(d.join("psid.json"), v.to_string()).unwrap();
    r.os().alive.lock().unwrap().insert(4001);
    rig_engine(r, "pi", "小丙", Some("psid"), Some(4001))
}

fn asked(r: &Rig) -> Vec<Value> {
    let Ok(dir) = std::fs::read_dir(control_dir(&r.env.pi_home).join("psid")) else { return vec![] };
    dir.flatten().filter(|e| !e.file_name().to_string_lossy().ends_with(".result.json")).map(|e| serde_json::from_str(&std::fs::read_to_string(e.path()).unwrap()).unwrap()).collect()
}

fn typed(r: &Rig, id: &PartnerId, line: &str) -> (bool, String) {
    let s = crate::bridge::slash::parse_body(line).unwrap();
    r.ops.worker_command(&CommandJob { mail_id: "m1".into(), partner: id.clone(), window: "小丙".into(), command: s.command, args: s.args, from_node: "P".into(), from_agent: "u:1".into(), sender: "擁有者".into(), reply_from: "收發室".into(), seat: None })
}

#[test]
fn _1918_對_pi_打斜線指令_真的執行_只能在視窗打的講清楚() {
    let refused = |c: &str, why: String| format!("沒執行 /{c}：{why}");
    for (line, reply, want, good) in [
        ("/compact 只留重點", json!({ "ok": true, "did": "compacting" }), text("zh-Hant", "pi_slash.compacting", &[]), true),
        ("/compact", json!({ "ok": false, "error": "not_compacted" }), refused("compact", text("zh-Hant", "pi_slash.not_compacted", &[])), false),
        ("/skill:review src/a", json!({ "ok": true, "did": "sent" }), text("zh-Hant", "pi_slash.sent", &[("command", "skill:review")]), true),
        ("/settings", json!({ "ok": false, "error": "terminal_only" }), refused("settings", text("zh-Hant", "pi_slash.terminal_only", &[])), false),
        ("/fix", json!({ "ok": false, "error": "failed" }), refused("fix", text("zh-Hant", "pi_slash.failed", &[])), false),
    ] {
        let r = rig(Opt::default());
        let id = pi(&r, COMMAND_EXT, "idle");
        *r.env.pi_reply.lock().unwrap() = Some(reply);
        assert_eq!(typed(&r, &id, line), (good, want));
        let sent = &asked(&r)[0];
        assert_eq!(format!("/{} {}", sent["command"].as_str().unwrap(), sent["args"].as_str().unwrap()).trim(), line);
        assert!(r.ops.claim(&[id.to_string()]), "做完要放掉");
    }
}

#[test]
fn _1918_對_pi_打斜線指令_忙的時候排著_太舊_沒開遠端管理_正在做別的都不送() {
    let r = rig(Opt::default());
    let id = pi(&r, COMMAND_EXT, "busy");
    assert_eq!(typed(&r, &id, "/fix"), (true, text("zh-Hant", "pi_slash.queued", &[("command", "fix")])));
    assert_eq!(asked(&r).len(), 1);

    let r = rig(Opt::default());
    let id = pi(&r, COMMAND_EXT - 1, "idle");
    assert_eq!(typed(&r, &id, "/fix").1, format!("沒執行 /fix：{}", text("zh-Hant", "pi_slash.old_ext", &[])));
    assert!(r.ops.claim(&[id.to_string()]));
    let r2 = rig(Opt::default());
    let id2 = pi(&r2, COMMAND_EXT, "idle");
    assert!(r2.ops.claim(&[id2.to_string()]));
    assert_eq!(typed(&r2, &id2, "/fix").1, format!("沒執行 /fix：{}", text("zh-Hant", "worker_slash.hands_full", &[])));
    assert!(!r2.ops.claim(&[id2.to_string()]), "別人佔著的不能順手放掉");
    let r3 = rig(Opt { allow_first: 0, ..Opt::default() });
    let id3 = pi(&r3, COMMAND_EXT, "idle");
    assert_eq!(typed(&r3, &id3, "/compact").1, format!("沒執行 /compact：{CONSENT_OFF}"));
    assert!([&r, &r2, &r3].iter().all(|r| asked(r).is_empty()));
}

#[test]
fn _1918_對_pi_打斜線指令_切換模型_改名_停下_跟選單同一份() {
    let r = rig(Opt::default());
    let id = pi(&r, COMMAND_EXT, "idle");
    assert_eq!(typed(&r, &id, "/model"), (true, text("zh-Hant", "worker_slash.model_now", &[("model", "MiniMax-M3.1")])));
    *r.env.pi_reply.lock().unwrap() = Some(json!({ "ok": true, "model": "MiniMax-M3.1", "provider": "minimax" }));
    assert_eq!(typed(&r, &id, "/model minimax/MiniMax-M3.1"), (true, text("zh-Hant", "partner.model_switched", &[])));
    let r = rig(Opt::default());
    let id = pi(&r, COMMAND_EXT, "idle");
    *r.env.pi_reply.lock().unwrap() = Some(json!({ "ok": true, "name": "小丁" }));
    assert!(typed(&r, &id, "/name 小丁").0);
    assert_eq!((asked(&r)[0]["op"].as_str(), asked(&r)[0]["name"].as_str()), (Some("set_name"), Some("小丁")));
    assert_eq!(typed(&r, &id, "/stop").1, format!("沒執行 /stop：{}", text("zh-Hant", "partner.interrupt_idle", &[])));
}
