use super::*;
use crate::bridge::engines::pi_control::{parse_model_spec, OLD_EXT_MODEL};

const CLAUDE_VIA_OPENROUTER: &str = "openrouter[anthropic/claude-sonnet-5]";

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../../../../../shared/test-vectors/pi-model-spec.json")).unwrap()
}

fn window(r: &Rig, ext: u64, state: &str) {
    let d = r.env.pi_home.join(".asn").join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    let v = json!({ "v": 1, "engine": "pi", "ext": ext, "sessionId": "psid", "name": "小丙", "pid": 4001, "cwd": "D:/g/x", "state": state, "at": NOW });
    std::fs::write(d.join("psid.json"), v.to_string()).unwrap();
    r.os().alive.lock().unwrap().insert(4001);
}

fn requests(r: &Rig) -> Vec<Value> {
    let Ok(dir) = std::fs::read_dir(r.env.pi_home.join(".asn").join("pi-control").join("psid")) else { return vec![] };
    dir.flatten().filter(|e| !e.file_name().to_string_lossy().ends_with(".result.json")).map(|e| serde_json::from_str(&std::fs::read_to_string(e.path()).unwrap()).unwrap()).collect()
}

#[test]
fn issue_6635_後台送來的寫法_還原後只用第一個斜線拆_跟共用向量一樣() {
    let v = vectors();
    for a in v["accept"].as_array().unwrap() {
        let spec = pi_model_spec(a["wire"].as_str().unwrap());
        assert_eq!(spec, a["spec"].as_str().unwrap());
        assert_eq!(pi_model_spec(&spec), spec, "直接帶斜線送來也一樣");
        let provider = Some(a["provider"].as_str().unwrap().to_string()).filter(|p| !p.is_empty());
        assert_eq!(parse_model_spec(&spec), Some((provider, a["model"].as_str().unwrap().to_string())), "{a}");
    }
    for bad in v["reject"].as_array().unwrap() {
        assert_eq!(parse_model_spec(&pi_model_spec(bad.as_str().unwrap())), None, "{bad}");
    }
}

#[test]
fn issue_6635_切到_openrouter_的兩層斜線型號_寫給擴充的提供者與模型都對() {
    let r = rig(Opt::default());
    window(&r, 5, "idle");
    *r.env.pi_reply.lock().unwrap() = Some(json!({ "ok": true, "model": "anthropic/claude-sonnet-5", "provider": "openrouter", "at": NOW }));
    let res = r.run("model", json!({ "name": "小丙", "model": CLAUDE_VIA_OPENROUTER }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.result.unwrap()["model"], "anthropic/claude-sonnet-5");
    let req = requests(&r).remove(0);
    assert_eq!((req["provider"].as_str(), req["model"].as_str()), (Some("openrouter"), Some("anthropic/claude-sonnet-5")));
}

#[test]
fn issue_6635_擴充還是舊的_馬上說要更新_不寫請求_忙的時候也不說已排隊_一般型號照切() {
    for state in ["idle", "busy"] {
        let r = rig(Opt::default());
        window(&r, 4, state);
        let res = r.run("model", json!({ "name": "小丙", "model": CLAUDE_VIA_OPENROUTER }));
        assert_eq!((res.status, res.detail.as_str()), ("failed", OLD_EXT_MODEL), "{state}");
        assert!(requests(&r).is_empty(), "{state}");
    }
    let r = rig(Opt::default());
    window(&r, 3, "busy");
    assert_eq!(r.run("model", json!({ "name": "小丙", "model": "ollama[qwen3:32b]" })).status, "ok");
    assert_eq!(requests(&r).remove(0)["model"], "qwen3:32b");
}
