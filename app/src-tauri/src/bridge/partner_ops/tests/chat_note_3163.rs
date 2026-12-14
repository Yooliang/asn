//! #3163：遠端操作失敗、詢問框允許／拒絕的小字由執行的電腦請後台記。
//! 還原驗證：`finish` 拿掉 `noted_failure` → 前兩支紅；`note_answer` 不寄 → 詢問框那支紅；
//! 兩個詢問框入口任一個拿掉 `note_answer` → 接線那支紅。
use super::chat_note::{ask_code, reason_code};
use super::*;

const RID: &str = "00000000-0000-0000-0000-000000003163";

fn golden() -> Value {
    serde_json::from_str(include_str!("../../../../../test/golden/op-note-3163.json")).unwrap()
}

async fn remote(op: &str, typed: &str, old_backend: bool) -> (Value, Vec<Value>, String) {
    let st = Arc::new(Mutex::new(Srv { no_chat_note: old_backend, ..Default::default() }));
    let r = rig_with_server(Opt::default(), st.clone());
    let id = rig_partner(&r, "目標");
    st.lock().unwrap().ops = vec![json!({ "id": "o1", "name": "目標", "partner_id": id, "op": op, "new_name": typed,"requested_by": "U1", "created_at": "t" })];
    r.ops.pull().await;
    let res = wait_results(&st, 1).await;
    let notes = st.lock().unwrap().notes.clone();
    (res[0].clone(), notes, id)
}

#[tokio::test]
async fn _3163_認得的原因_後台記代碼_結果帶_noted() {
    let (res, notes, id) = remote("rename", "目標", false).await;
    assert_eq!((res["status"].as_str(), res["detail"].as_str()), (Some("failed"), Some("新名字和目前的一樣")), "{res}");
    assert_eq!(notes, [json!({ "partner_id": id, "code": "fail_same_name" })]);
    assert_eq!(res["result"], json!({ "noted": true }));
}

#[tokio::test]
async fn _3163_不認得的原因_不上傳原因_結果帶那則的編號() {
    let (res, notes, id) = remote("rename", "別人", false).await;
    assert!(res["detail"].as_str().unwrap().contains("別人"), "前提：原因帶了名字，不在固定清單：{res}");
    assert_eq!(notes, [json!({ "partner_id": id, "code": "op_failed" })], "只給代號與代碼，沒有任何原因文字");
    assert_eq!(res["result"], json!({ "note_rid": RID }));
}

#[tokio::test]
async fn _3163_成功與查詢不記_舊後台不標任何東西() {
    let (res, notes, _) = remote("info", "", false).await;
    assert_eq!((res["status"].as_str(), notes.len()), (Some("ok"), 0), "{res}");
    let (res, notes, _) = remote("rename", "目標", true).await;
    assert_eq!(res["status"], "failed");
    assert!(notes.is_empty() && res.get("result").is_none(), "{res}");
}

#[tokio::test]
async fn _3163_超過每小時額度_算沒記到() {
    let st = Arc::new(Mutex::new(Srv { note_full: true, ..Default::default() }));
    let r = rig_with_server(Opt::default(), st.clone());
    let id = rig_partner(&r, "目標");
    assert!(!crate::perm_remote::note_answer(&r.ops.relay, &id, Some("ask_allowed")).await);
    st.lock().unwrap().ops = vec![json!({ "id": "o1", "name": "目標", "partner_id": id, "op": "rename", "new_name": "目標", "requested_by": "U1", "created_at": "t" })];
    r.ops.pull().await;
    let res = wait_results(&st, 1).await;
    assert_eq!(res[0]["status"], "failed");
    assert!(res[0].get("result").is_none(), "不標記過了，按的那台照舊自己記：{}", res[0]);
}

#[tokio::test]
async fn _3163_詢問框_有代碼才寄_寄成了才回_true() {
    for (code, old_backend, sent, want) in [(Some("ask_allowed"), false, 1, true), (None, false, 0, false), (Some("ask_denied"), true, 0, false)] {
        let st = Arc::new(Mutex::new(Srv { no_chat_note: old_backend, ..Default::default() }));
        let r = rig_with_server(Opt::default(), st.clone());
        let got = crate::perm_remote::note_answer(&r.ops.relay, "p_0123456789abcdef0123", code).await;
        assert_eq!((got, st.lock().unwrap().notes.len()), (want, sent), "{code:?} 舊後台={old_backend}");
    }
}

#[tokio::test]
async fn _3163_換班成功_結果帶那則的編號_不標_noted() {
    let st = Arc::new(Mutex::new(Srv::default()));
    let r = rig_with_server(Opt::default(), st.clone());
    write_old_transcript(&r);
    let id = rig_partner(&r, "目標");
    st.lock().unwrap().ops = vec![json!({ "id": "h1", "name": "目標", "partner_id": id, "op": "handover", "requested_by": "U1", "created_at": "t" })];
    r.ops.pull().await;
    let res = wait_results(&st, 1).await;
    assert_eq!(res[0]["status"], "ok", "{}", res[0]);
    assert_eq!(res[0]["result"]["note_rid"], json!(RID), "{}", res[0]);
    assert!(res[0]["result"].get("noted").is_none(), "{}", res[0]);
}

#[test]
fn _3163_兩邊的框都接到同一支() {
    let remote = include_str!("../../../view/perm_remote.rs");
    assert!(remote.contains("note_answer(relay, &who, code).await"), "手機與別台按的（perm_remote）");
    assert!(include_str!("../../../view/ask_local.rs").contains("super::note_answer(relay, &id, code).await"), "這台對話裡按的（ask_local）");
    for src in [remote, include_str!("../../../view/ask_local.rs")] {
        assert!(!src.contains("\"chat_note\""), "不另寫一條寄法");
    }
}

#[test]
fn _3163_原因與代碼和畫面同一份清單() {
    let g = golden();
    let reasons = g["reasons"].as_array().unwrap();
    for c in reasons {
        assert_eq!(reason_code(c["detail"].as_str().unwrap()), c["code"].as_str(), "{c}");
    }
    let table = include_str!("../chat_note.rs").lines().filter(|l| l.trim_start().starts_with("(\"fail_")).count();
    assert_eq!(table, reasons.len(), "電腦端清單與對照檔要一樣多");
    assert_eq!(reason_code("新名字和目前的一樣。"), None, "只認整句");
    for c in g["ask"].as_array().unwrap() {
        assert_eq!(ask_code(c["kind"].as_str().unwrap(), c["label"].as_str().unwrap()), c["code"].as_str(), "{c}");
    }
}
