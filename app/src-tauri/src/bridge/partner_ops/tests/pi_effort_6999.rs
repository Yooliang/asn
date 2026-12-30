use super::*;
use crate::bridge::engines::pi_control::control_dir;

fn window(r: &Rig, extra: Value) {
    let dir = r.env.pi_home.join(".asn").join("pi-windows");
    std::fs::create_dir_all(&dir).unwrap();
    let mut v = json!({ "v": 1, "engine": "pi", "ext": 7, "sessionId": "psid", "name": "小丙", "pid": 4001, "cwd": "D:/g/x", "state": "idle", "model": "claude-sonnet-5", "provider": "anthropic", "at": NOW });
    for (key, value) in extra.as_object().unwrap() {
        v[key] = value.clone();
    }
    std::fs::write(dir.join("psid.json"), v.to_string()).unwrap();
    r.os().alive.lock().unwrap().insert(4001);
}

fn pi(extra: Value, reply: Value) -> Rig {
    let r = rig(Opt::default());
    window(&r, extra);
    *r.env.pi_reply.lock().unwrap() = Some(reply);
    r
}

fn requests(r: &Rig) -> Vec<Value> {
    let Ok(dir) = std::fs::read_dir(control_dir(&r.env.pi_home).join("psid")) else { return vec![] };
    dir.flatten().filter(|e| !e.file_name().to_string_lossy().ends_with(".result.json")).map(|e| serde_json::from_str(&std::fs::read_to_string(e.path()).unwrap()).unwrap()).collect()
}

fn ask(r: &Rig, model: &str, effort: &str) -> OpResult {
    r.run("model", json!({ "name": "小丙", "model": model, "effort": effort }))
}

const DONE: &str = r#"{"ok":true,"model":"gpt-6","provider":"openai"}"#;

fn done(thinking: &str) -> Value {
    let mut v: Value = serde_json::from_str(DONE).unwrap();
    v["thinking"] = json!(thinking);
    v
}

#[test]
fn _6999_一次換型號與思考強度_同一個請求_回報實際的那一檔() {
    let r = pi(json!({}), done("high"));
    let res = ask(&r, "openai[gpt-6]", "high");
    assert_eq!((res.status, res.detail.as_str()), ("ok", "已切換模型"));
    assert_eq!(res.result.unwrap(), json!({ "engine": "pi", "model": "gpt-6", "provider": "openai", "effort": "high" }));
    let sent = requests(&r);
    assert_eq!(sent.len(), 1);
    assert_eq!((&sent[0]["op"], &sent[0]["provider"], &sent[0]["model"], &sent[0]["thinking"]), (&json!("set_model"), &json!("openai"), &json!("gpt-6"), &json!("high")));
}

#[test]
fn _6999_型號沒有那一檔_講出改用哪一檔() {
    let res = ask(&pi(json!({}), done("off")), "openai[gpt-6]", "high");
    assert_eq!(res.status, "ok");
    assert_eq!(res.detail, "已切換模型；這個型號沒有 high 這一檔思考強度，pi 改用 off");
    assert_eq!(res.result.unwrap()["effort"], "off");
}

#[test]
fn _6999_只換思考強度_帶目前的提供者與型號() {
    let r = pi(json!({}), done("low"));
    assert_eq!(ask(&r, "", "low").status, "ok");
    let sent = requests(&r);
    assert_eq!((&sent[0]["provider"], &sent[0]["model"], &sent[0]["thinking"]), (&json!("anthropic"), &json!("claude-sonnet-5"), &json!("low")));
}

#[test]
fn _6999_擴充太舊又選了思考強度_不寫請求_請人更新_沒選就照舊送() {
    let old = pi(json!({ "ext": 6 }), done("high"));
    let res = ask(&old, "openai[gpt-6]", "high");
    assert_eq!((res.status, res.detail.as_str()), ("failed", "這個 pi 的 ASN 擴充太舊，不能換思考強度；請更新 pi 的 ASN 擴充並重開 pi 再試"));
    assert!(requests(&old).is_empty());
    assert_eq!(ask(&old, "openai[gpt-6]", "").status, "ok");
    let sent = requests(&old);
    let mut keys: Vec<&String> = sent[0].as_object().unwrap().keys().collect();
    keys.sort();
    assert_eq!(keys, ["at", "id", "model", "op", "provider", "v"]);
}

#[test]
fn _6999_型號換了但思考強度沒換成_回報失敗並講清楚() {
    let mut half: Value = serde_json::from_str(DONE).unwrap();
    half["thinkingError"] = json!("failed");
    let res = ask(&pi(json!({}), half), "openai[gpt-6]", "high");
    assert_eq!(res.status, "failed");
    assert!(res.detail.starts_with("模型已換成 gpt-6，但是"), "{}", res.detail);
}

#[test]
fn _6999_忙的時候排隊_不說已經換好_不認得的檔位不送() {
    let busy = pi(json!({ "state": "busy" }), done("high"));
    let res = ask(&busy, "openai[gpt-6]", "xhigh");
    assert_eq!((res.status, res.detail.as_str()), ("ok", "pi 正在忙，已排隊：做完這一輪就會切換模型"));
    let v = res.result.unwrap();
    assert_eq!((&v["queued"], &v["effort"]), (&json!(true), &json!("xhigh")));
    let r = pi(json!({}), done("high"));
    assert_eq!(ask(&r, "openai[gpt-6]", "ultra").status, "failed");
    assert!(requests(&r).is_empty());
}

#[test]
fn _6999_詳情回目前的型號與思考強度_舊擴充不帶那一欄() {
    let info = |extra: Value| pi(extra, json!({})).run("info", json!({ "name": "小丙" })).result.unwrap();
    let now = info(json!({ "thinking": "medium" }));
    assert_eq!((&now["engine"], &now["model"], &now["effort"], &now["status"]), (&json!("pi"), &json!("anthropic/claude-sonnet-5"), &json!("medium"), &json!("idle")));
    let unknown = info(json!({ "thinking": "<b>" }));
    assert_eq!(unknown.get("effort"), Some(&Value::Null));
    assert!(info(json!({ "ext": 6, "thinking": "medium" })).get("effort").is_none());
}
