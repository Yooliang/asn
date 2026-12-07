//! 視窗詳情的上下文用量：以壓縮窗為分母，不照抄狀態檔的完整視窗與百分比（#2835）。
//! 外掛真的寫出來的形狀：`limit` 是模型的完整視窗 100 萬、`percent` 是對它算的；詳情要和名單、交接一樣用壓縮窗（測試建置固定 40 萬）。
use super::*;

fn put(r: &Rig, context: Value) {
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW - 1000, "state": "idle", "model": "claude-sonnet-5-5", "context": context }));
}

fn info_context(r: &Rig) -> Value {
    r.run("info", json!({})).result.unwrap().get("context").cloned().unwrap_or(Value::Null)
}

#[test]
fn 詳情_一百萬視窗的模型_分母是壓縮窗不是一百萬() {
    let r = rig(Opt { asn_host: true, ..Opt::default() });
    // 真的一份：198009 對 100 萬是 20%，對壓縮窗 40 萬是 50%（拿掉修正會變 20）
    put(&r, json!({ "used": 198009, "limit": 1000000, "percent": 20 }));
    assert_eq!(info_context(&r), json!({ "used": 198009, "limit": 400000, "percent": 50 }));
}

#[test]
fn 詳情_用量比壓縮窗大_照實給_不夾不藏() {
    let r = rig(Opt { asn_host: true, ..Opt::default() });
    put(&r, json!({ "used": 500000, "limit": 1000000 }));
    assert_eq!(info_context(&r), json!({ "used": 500000, "limit": 400000, "percent": 125 }));
}

#[test]
fn 詳情_模型本身的視窗比壓縮窗小_以模型的為準() {
    let r = rig(Opt { asn_host: true, ..Opt::default() });
    put(&r, json!({ "used": 120000, "limit": 200000 }));
    assert_eq!(info_context(&r), json!({ "used": 120000, "limit": 200000, "percent": 60 }));
}

#[test]
fn 詳情_沒有已用數字就什麼都不給_不拿_percent_湊() {
    let r = rig(Opt { asn_host: true, ..Opt::default() });
    put(&r, json!({ "limit": 1000000, "percent": 20 }));
    assert_eq!(info_context(&r), Value::Null);
}
