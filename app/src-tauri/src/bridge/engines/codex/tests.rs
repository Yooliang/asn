use super::*;

#[test]
fn 版本解析() {
    assert_eq!(parse_version("codex-cli 0.154.0\n").map(|v| v.3), Some("0.154.0".into()));
    assert_eq!(parse_version("codex-cli 1.2.30-beta").map(|v| (v.0, v.1, v.2)), Some((1, 2, 30)));
    assert!(parse_version("沒有版本").is_none());
}

#[test]
fn turn_文字與失敗原因() {
    let t = json!({"status":"completed","completedAt":5,"items":[
        {"type":"userMessage","content":[{"text":"a"},{"text":"irori-mail:X"}]},
        {"type":"agentMessage","text":"中間","phase":"commentary"},
        {"type":"agentMessage","text":" 最終 ","phase":"final_answer"}]});
    assert!(user_text_of(&t).contains("irori-mail:X"));
    assert_eq!(reply_text_of(&t), "最終");
    assert!(!turn_open(&t));
    assert!(turn_open(&json!({"status":"inProgress","completedAt":null})));
    assert!(turn_open(&json!({"status":"interrupted"})), "被外部讀到的進行中 turn：completedAt 沒有就算進行中");
    assert!(turn_failure("甲", &json!({"status":"failed","error":{"codexErrorInfo":"usageLimitExceeded"}})).contains("額度"));
    assert!(turn_failure("甲", &json!({"status":"failed","error":{"codexErrorInfo":{"unauthorized":{}}}})).contains("登入失效"));
    assert!(turn_failure("甲", &json!({"status":"interrupted"})).starts_with("甲 收到了，但沒有做完：這一輪被中斷了。"));
    assert!(turn_failure("甲", &json!({"status":"failed","error":{"message":"boom"}})).contains("boom"));
}

#[test]
fn 標記_新名寫入_新舊兩種都認() {
    assert_eq!(mark_of("U1"), "asn-mail:U1");
    assert!(has_mark("（asn-mail:U1｜說明）", "U1"), "新標記");
    assert!(has_mark("（irori-mail:U1）", "U1"), "舊版橋寫的標記要還認得");
    assert!(!has_mark("（asn-mail:U2）", "U1"));
}

#[test]
fn 額度重置提示_相對時間_已過或沒給就不提示() {
    assert_eq!(reset_text(Some(1_000 + 90 * 60), 1_000), "，約 1 小時 30 分後重置");
    assert_eq!(reset_text(Some(1_000 + 61), 1_000), "，約 2 分後重置");
    assert_eq!(reset_text(Some(900), 1_000), "");
    assert_eq!(reset_text(None, 1_000), "");
}

#[test]
fn turns_list_讀不到或格式不對是狀態不明_明確沒有進行中才算閒置_4488() {
    let open = json!({ "data": [{ "id": "t", "status": "inProgress", "completedAt": null }] });
    let done = json!({ "data": [{ "id": "t", "status": "completed", "completedAt": 9 }] });
    assert_eq!(turn_status(&Ok(open), Some(0)), "busy");
    assert_eq!(turn_status(&Ok(done), Some(0)), "idle");
    assert_eq!(turn_status(&Ok(json!({ "data": [] })), Some(0)), "idle");
    assert_eq!(turn_status(&Err("no rollout found".into()), Some(0)), "unknown");
    assert_eq!(turn_status(&Ok(json!({})), Some(0)), "unknown");
    assert_eq!(turn_status(&Ok(json!({ "data": null })), Some(0)), "unknown");
}

#[test]
fn 名單來源_codex_pi_acp_各帶自己的_claude_以外的其他引擎不帶_4488_6548_6545() {
    let of = |engine: &str, mod_loaded: bool| {
        let mut w = crate::bridge::roster::Window::claude("x", None, "", 0, 0, None);
        w.engine = engine.into();
        w.mod_loaded = mod_loaded;
        super::super::state_source_of(&w)
    };
    assert_eq!(of(ENGINE_ID, false), Some("codex-app-server"));
    assert_eq!(of(ENGINE_ID, true), Some("codex-app-server"));
    for (engine, source) in [("pi", "pi-registry"), ("acp", "acp-worker")] {
        assert_eq!(of(engine, false), Some(source), "{engine}");
        assert_eq!(of(engine, true), Some(source), "{engine}");
    }
    for other in ["gemini", "grok", "agy", "asn", ""] {
        assert_eq!(of(other, false), None, "{other}");
        assert_eq!(of(other, true), None, "{other}");
    }
}

#[test]
fn 找_codex_測試用腳本與指定執行檔() {
    let env = |v: &[(&str, &str)]| v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>();
    assert_eq!(resolve_codex(&env(&[("IRORI_CODEX_SCRIPT", "x.mjs")])), CodexBin { command: "node".into(), pre: vec!["x.mjs".into()] });
    assert_eq!(resolve_codex(&env(&[("IRORI_CODEX_BIN", "/opt/codex")])), CodexBin { command: "/opt/codex".into(), pre: vec![] });
    assert_eq!(resolve_codex(&env(&[("PATH", "")])).command, "codex");
}

#[test]
fn 接自己供應商不用登入_9174() {
    let own = json!({"account": null, "requiresOpenaiAuth": false});
    assert!(!login_required(&own));
    assert!(!has_account(&own));
    assert!(login_required(&json!({"account": null, "requiresOpenaiAuth": true})));
    assert!(login_required(&json!({"account": null})));
    assert!(login_required(&json!({})));
    let logged = json!({"account": {"type": "chatgpt"}, "requiresOpenaiAuth": true});
    assert!(!login_required(&logged));
    assert!(has_account(&logged));
}
