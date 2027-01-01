use super::*;
use serde_json::Value;

fn asked(v: &Value) -> Vec<Question> {
    let s = |v: &Value| v.as_str().unwrap_or("").to_string();
    let one = |q: &Value| Question { words: s(&q["words"]), many: q["many"] == true, options: q["options"].as_array().unwrap().iter().map(|o| (s(&o[0]), s(&o[1]))).collect() };
    v.as_array().unwrap().iter().map(one).collect()
}

#[test]
fn _9229_寫給擁有者和寫給別人的樣子_跟畫面共用樣本() {
    let doc: Value = serde_json::from_str(include_str!("../../../../../../shared/test-vectors/ask-back.json")).unwrap();
    for c in doc["cases"].as_array().unwrap() {
        let all = asked(&c["asked"]);
        assert_eq!((text_of(&all, true), text_of(&all, false)), (c["owner"].as_str().unwrap().into(), c["plain"].as_str().unwrap().into()), "{}", c["name"]);
    }
}
