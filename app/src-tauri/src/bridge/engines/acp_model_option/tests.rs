use super::*;
use serde_json::json;

fn select(id: &str, category: Value, current: &str, options: Value) -> Value {
    json!({ "id": id, "name": "x", "category": category, "type": "select", "currentValue": current, "options": options })
}

#[test]
fn 認分類是型號的那一項_別的選項不會被當成型號() {
    let r = json!({ "configOptions": [
        select("effort", json!("thought_level"), "high", json!([{ "value": "high", "name": "High" }])),
        select("m", json!("model"), "muse-spark-1.2", json!([{ "value": "muse-spark-1.2", "name": "Spark" }, { "value": "muse-ember-1.1", "name": "Ember" }])),
    ] });
    let want = ModelOption { id: "m".into(), models: vec!["muse-spark-1.2".into(), "muse-ember-1.1".into()], current: Some("muse-spark-1.2".into()) };
    assert_eq!(read(&r), Some(want));
    let none = json!({ "configOptions": [select("effort", json!("thought_level"), "high", json!([]))] });
    assert_eq!(read(&none), None);
}

#[test]
fn 分組的清單攤平_重複的只留一個_名字不能用的不收() {
    let r = json!({ "configOptions": [select("model", Value::Null, "", json!([
        { "group": "a", "name": "A", "options": [{ "value": "muse-1" }, { "value": "muse-1" }, { "value": "--yolo" }] },
        { "value": "muse-2" },
    ]))] });
    let got = read(&r).unwrap();
    assert_eq!((got.models, got.current), (vec!["muse-1".to_string(), "muse-2".to_string()], None));
}

#[test]
fn 沒有選項或形狀不對_當作沒有() {
    for r in [json!({}), json!({ "configOptions": null }), json!({ "configOptions": [] }), json!({ "configOptions": [{ "category": "model" }] })] {
        assert_eq!(read(&r), None, "{r}");
    }
}
