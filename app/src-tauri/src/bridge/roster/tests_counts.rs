use super::*;

#[test]
fn _2754_6492_上傳名單_沒有上限時只送已用_只有上限兩欄都不送() {
    let mut w = Window::claude("甲", Some("busy".into()), "/x", 1, 0, Some("s1".into()));
    w.context_used = Some(112_000);
    w.context_limit = Some(400_000);
    let a = &roster_body(std::slice::from_ref(&w), None, Value::Null)["agents"][0];
    assert_eq!(a["context_used"], json!(112_000));
    assert_eq!(a["context_limit"], json!(400_000));
    w.context_limit = None;
    let a = &roster_body(std::slice::from_ref(&w), None, Value::Null)["agents"][0];
    assert_eq!(a["context_used"], json!(112_000));
    assert!(a.get("context_limit").is_none() && a.get("context_pct").is_none(), "只有已用：不編上限與百分比");
    w.context_used = None;
    w.context_limit = Some(400_000);
    let a = &roster_body(std::slice::from_ref(&w), None, Value::Null)["agents"][0];
    assert!(a.get("context_used").is_none() && a.get("context_limit").is_none(), "只有上限：兩欄都不送");
}

#[test]
fn _2754_上限與百分比_模型視窗比壓縮窗小時用較小的() {
    let v = json!({ "context": { "used": 112_000, "limit": 200_000 } });
    assert_eq!(context_counts(&v, 400_000), (Some(56), Some(112_000), Some(200_000)));
    let v = json!({ "context": { "used": 112_000, "limit": 1_000_000 } });
    assert_eq!(context_counts(&v, 400_000), (Some(28), Some(112_000), Some(400_000)));
}

#[test]
fn _2754_狀態檔到上傳_json_已用與上限串接() {
    let d = tempfile::tempdir().unwrap();
    let now = 10_000_000_000u64;
    let doc = json!({"sessionId":"s1","state":"busy","detail":"","at":now - 1000,"model":"claude-opus-5-5","context":{"used":112000,"limit":1000000}});
    std::fs::write(d.path().join("s1.json"), doc.to_string()).unwrap();
    let mut ws = [Window::claude("甲", Some("idle".into()), "/x", 1, 0, Some("s1".into()))];
    apply_mod_status(&mut ws, d.path(), now);
    assert_eq!(ws[0].context_pct, Some(28));
    assert_eq!(ws[0].context_used, Some(112_000));
    assert_eq!(ws[0].context_limit, Some(400_000));
    let a = &roster_body(&ws, None, Value::Null)["agents"][0];
    assert_eq!(a["context_pct"], json!(28));
    assert_eq!(a["context_used"], json!(112_000));
    assert_eq!(a["context_limit"], json!(400_000));
}
