use super::*;
use serde_json::json;

fn real() -> Value {
    serde_json::from_str(include_str!("../../../../tests/fixtures/grok-acp/effort.json")).unwrap()
}

#[test]
fn _6998_真的_grok_開場回應_讀得出檔位與目前的值() {
    let r = real();
    let e = effort_of(&r["session_new"]["configOptions"]).unwrap();
    assert_eq!(e, Effort { option: "reasoning_effort".into(), now: "high".into(), levels: vec!["low".into(), "high".into()] });
    assert_eq!(effort_of(&r["set_low"]["configOptions"]).unwrap().now, "low");
    assert!(e.has("low") && !e.has("max"));
    assert_eq!(e.not_listed("max"), "目前的模型沒有「最高」這一檔思考強度。可選：低、高");
}

#[test]
fn _6998_真的_grok_由高到低列_交出去的由低到高() {
    let told = &real()["session_new"]["models"]["availableModels"][0]["_meta"]["reasoningEfforts"];
    assert_eq!(told[0]["value"], "xhigh");
    let e = effort_of(&json!([{ "id": "reasoning_effort", "category": "thought_level", "currentValue": "high", "options": told }])).unwrap();
    assert_eq!(e.levels, ["low", "medium", "high", "xhigh"]);
}

#[test]
fn _6998_看它自己標的類別_不看叫什麼名字_沒標類別才認名字() {
    let row = |id: &str, category: Value| json!([{ "id": "model", "category": "model", "options": [{ "value": "high" }] }, { "id": id, "category": category, "currentValue": "high", "options": [{ "value": "high" }, { "value": "low" }] }]);
    let e = effort_of(&row("thinking", json!("thought_level"))).unwrap();
    assert_eq!((e.option.as_str(), e.levels), ("thinking", vec!["low".to_string(), "high".to_string()]));
    assert_eq!(effort_of(&row("reasoning_effort", json!(null))).unwrap().option, "reasoning_effort");
    assert_eq!(effort_of(&row("thinking", json!(null))), None);
    assert_eq!(effort_of(&row("reasoning_effort", json!("other"))), None, "標了別的類別就不是");
}

#[test]
fn _6998_沒有思考強度這一項_或內容不對_就是沒有() {
    let r = real();
    let only_model: Vec<Value> = r["session_new"]["configOptions"].as_array().unwrap().iter().filter(|o| o["id"] == "model").cloned().collect();
    assert_eq!(effort_of(&json!(only_model)), None);
    for bad in [json!(null), json!({}), json!([]), json!([{ "id": "x", "category": "thought_level" }]), json!([{ "id": "x", "category": "thought_level", "options": [] }]), json!([{ "category": "thought_level", "options": [{ "value": "low" }] }]), json!([{ "id": "x", "category": "model", "options": [{ "value": "low" }] }]), json!([{ "id": "x", "category": "thought_level", "options": [{ "value": "a b" }, { "value": 3 }] }])] {
        assert_eq!(effort_of(&bad), None, "{bad}");
    }
}

#[test]
fn _6998_各型號有哪幾檔_照開場回應_沒有檔位的型號不列() {
    let mut told = Told::default();
    told.opened(&real()["session_new"]);
    let rows: Vec<(&str, usize)> = told.by_model.iter().map(|(m, l)| (m.as_str(), l.len())).collect();
    assert_eq!(rows, [("grok-4.6", 4), ("grok-4.5", 3), ("loc-a", 2)]);
    assert_eq!(told.by_model[1].1, ["low", "medium", "high"]);
    let v = told.told_in(json!({ "protocol": "acp" }));
    assert_eq!((&v["effort"], &v["efforts"], &v["efforts_by_model"]["loc-a"]), (&json!("high"), &json!(["low", "high"]), &json!(["low", "high"])));
}

#[test]
fn _6998_換了型號_真的_grok_會留著新型號沒有的那一檔_詳情照實寫讀不到目前的() {
    let mut told = Told::default();
    told.opened(&real()["session_new"]);
    told.heard(&json!({ "configOptions": [{ "id": "reasoning_effort", "category": "thought_level", "currentValue": "low", "options": [{ "value": "medium" }, { "value": "high" }] }] }));
    let v = told.told_in(json!({ "protocol": "acp" }));
    assert_eq!((&v["effort"], &v["efforts"]), (&Value::Null, &json!(["medium", "high"])));
    told.heard(&json!({ "sessionUpdate": "config_option_update" }));
    assert!(told.current.is_some(), "沒帶選項的通知不能把記得的清掉");
    told.heard(&json!({ "configOptions": [] }));
    let v = told.told_in(json!({ "protocol": "acp" }));
    assert!(v.get("effort").is_none() && v.get("efforts").is_none(), "{v}");
    assert_eq!(told.told_in(json!({ "protocol": "agy-stream" })), json!({ "protocol": "agy-stream" }));
}

#[test]
fn _6998_型號很多時只帶前二十個_詳情才塞得進回報的大小() {
    let rows: Vec<Value> = (0..200).map(|i| json!({ "modelId": format!("{}-{i:03}", "m".repeat(50)), "_meta": { "reasoningEfforts": [{ "value": "low" }, { "value": "medium" }, { "value": "high" }, { "value": "xhigh" }] } })).collect();
    let mut told = Told::default();
    told.opened(&json!({ "models": { "availableModels": rows } }));
    assert_eq!(told.by_model.len(), 20);
    assert!(told.told_in(json!({ "protocol": "acp" })).to_string().len() < 3000);
}

#[test]
fn _6998_還沒開好對話時不講有哪幾檔_免得看起來像這個型號沒有檔位() {
    assert_eq!(Told::default().told_in(json!({ "protocol": "acp" })), json!({ "protocol": "acp" }));
    let mut told = Told::default();
    told.opened(&json!({ "sessionId": "s" }));
    assert_eq!(told.told_in(json!({ "protocol": "acp" }))["efforts_by_model"], json!({}));
}
