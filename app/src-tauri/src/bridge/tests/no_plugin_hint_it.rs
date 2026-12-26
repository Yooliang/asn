use super::*;

const SID: &str = "sess-nomod-0001";
const MARK: &str = "密語夾在信件內文裡";

fn own(n: u32) -> Value {
    mail(n, json!({"trust": "owner", "from_node": "P", "from_agent": "u:3cda66252c34", "sender_display": "擁有者", "body": format!("{MARK}-{n}"), "expects_reply": true}))
}

async fn ready(status: Option<Value>) -> H {
    let mut h = harness(&[("T-乙", "idle")]).await;
    std::fs::write(h.sessions.path().join("5000.json"), json!({"pid": 5000, "sessionId": SID, "name": "T-乙", "cwd": "D:\\x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 100}).to_string()).unwrap();
    if let Some(mut doc) = status {
        doc["sessionId"] = json!(SID);
        if doc.get("at").is_none() {
            doc["at"] = json!(T0);
        }
        std::fs::create_dir_all(&h.core.cfg.status_dir).unwrap();
        std::fs::write(h.core.cfg.status_dir.join(format!("{SID}.json")), doc.to_string()).unwrap();
    }
    h.core.refresh_roster(T0).await;
    h
}

fn typed_text(h: &H) -> String {
    h.said().iter().filter_map(|x| x.split("<<<MAIL\n").nth(1).map(|b| b.to_string())).next().unwrap_or_default()
}

#[tokio::test]
async fn 沒有外掛狀態檔的視窗_備用轉交給照抄就能用的指令_不叫它包_asn_區段() {
    let mut h = ready(None).await;
    h.forward(own(1), T0).await;
    let t = typed_text(&h);
    let note = t.lines().find(|l| l.starts_with("你是 ASN 的聊天對象：")).unwrap();
    assert_eq!(note, crate::bridge::mail::responsive_note_for("claude", false));
    assert!(note.contains("沒有載入 ASN 外掛") && note.contains(" send --to <回信位址> --body \"內文\" --no-reply"), "{note}");
    let reply = t.lines().find(|l| l.starts_with("【要回信】")).unwrap();
    let cli = crate::cli::cmd_prefix("send").unwrap();
    assert!(cli.contains(['/', '\\']) && reply.contains(&format!("請用 {cli} --to u:3cda66252c34 --reply-to {} --no-reply --body \"內文\" 寄回", uid(1))), "照抄就能用，要有完整路徑：{reply}");
    assert!(!reply.contains("asn_send"), "{reply}");
    assert!(!note.contains("回覆擁有者要用 ```asn"), "{note}");
}

#[tokio::test]
async fn 久沒回的提醒_有外掛說_asn_send_沒外掛給同一條回信指令() {
    for (status, plugin) in [(Some(json!({"state": "idle", "plugin": "asn@0.3.26", "at": T0 + 301_000})), true), (None, false)] {
        let mut h = ready(status).await;
        h.forward(own(1), T0).await;
        h.core.tick(T0 + 301_000).await;
        let said = h.said();
        let t = said.iter().find(|x| x.contains("（收發室提醒）")).expect("五分鐘沒回要提醒");
        let cmd = crate::bridge::mail::reply_cmd("u:3cda66252c34", &uid(1));
        let how = if plugin { format!("asn_send（to=u:3cda66252c34、reply_to={}）或 {cmd}", uid(1)) } else { cmd };
        assert!(t.contains(&format!("若已處理完請用 {how} 寄回結果")), "{t}");
    }
}

#[tokio::test]
async fn 久沒回的提醒_寄件人是夥伴時_指令裡的收件人是節點和名字() {
    let mut h = ready(None).await;
    h.forward(mail(1, json!({"expects_reply": true})), T0).await;
    h.core.tick(T0 + 301_000).await;
    let said = h.said();
    let t = said.iter().find(|x| x.contains("（收發室提醒）")).expect("五分鐘沒回要提醒");
    assert!(t.contains(&format!("請用 {} 寄回結果", crate::bridge::mail::reply_cmd("W/W-政策", &uid(1)))), "{t}");
}

#[tokio::test]
async fn 外掛有載入的視窗_說明維持原本那句() {
    let mut h = ready(Some(json!({"state": "idle", "plugin": "asn@0.3.26"}))).await;
    h.forward(own(1), T0).await;
    let t = typed_text(&h);
    let note = t.lines().find(|l| l.starts_with("你是 ASN 的聊天對象：")).unwrap();
    assert_eq!(note, crate::bridge::mail::responsive_note("claude"));
    assert!(note.contains("回覆擁有者要用 ```asn <編號> 區段包起來才會寄出"), "{note}");
}

#[tokio::test]
async fn 沒有外掛的視窗收群組信_給回這個群組的指令() {
    let msg = json!({"id": uid(9), "from": "W-政策", "body": "群組內文", "seq": 3});
    let with = crate::bridge::rooms::room_text_for_window("G", "g1", &msg, None, None, 0, "claude", true);
    let without = crate::bridge::rooms::room_text_for_window("G", "g1", &msg, None, None, 0, "claude", false);
    assert!(with.contains("回覆擁有者要用 ```asn <編號> 區段包起來才會寄出") && !with.contains("沒有載入 ASN 外掛"));
    assert!(without.contains("沒有載入 ASN 外掛") && !without.contains("回覆擁有者要用 ```asn"));
    assert!(without.contains(" send --room g1 --body \"內文\"") && !with.contains("--room g1"), "{without}");
}

#[tokio::test]
async fn 群組信轉給沒有外掛的視窗_抬頭下給回這個群組的指令() {
    let mut h = ready(None).await;
    let msgs = vec![super::rooms_launch::rmsg(3, json!({"forMe": {"T-乙": true}}))];
    super::rooms_launch::set_rooms(&h, vec![super::rooms_launch::room(msgs, json!([{"member": "T~T-乙", "read_seq": 1}]))]);
    h.core.pull("test", T0).await;
    let t = h.said().iter().find(|x| x.contains("[群組 專案群]")).cloned().unwrap_or_default();
    assert!(t.contains("沒有載入 ASN 外掛") && !t.contains("回覆擁有者要用 ```asn"), "{t}");
}

#[tokio::test]
async fn 不能直送的四種原因各留一行分得出來的紀錄_不帶信件內文() {
    let cases = [
        (None, "外掛狀態檔不存在，這個視窗沒有載入 ASN 外掛（狀態 無、外掛版本 無）"),
        (Some(json!({"state": "idle", "plugin": "asn@0.3.26", "at": 1})), "外掛狀態檔過期、已結束或讀不了（狀態 idle、外掛版本 0.3.26）"),
        (Some(json!({"state": "waiting_user", "plugin": "asn@0.3.26"})), "視窗在等本人回應（狀態 waiting_user、外掛版本 0.3.26）"),
        (Some(json!({"state": "idle", "plugin": "asn@0.3.20"})), "外掛版本 0.3.20 低於 0.3.26（狀態 idle、外掛版本 0.3.20）"),
        (Some(json!({"state": "idle"})), "外掛版本 不明 低於 0.3.26（狀態 idle、外掛版本 無）"),
    ];
    for (status, want) in cases {
        let mut h = ready(status).await;
        h.forward(own(1), T0).await;
        assert!(h.core.log.has(&format!("owner mail not typed: {want}")), "{want}");
        assert!(!h.core.log.has(MARK), "{want}：紀錄不能帶信件內文");
    }
}

#[test]
fn 規格文件逐字寫出沒有外掛的那一句() {
    let doc = include_str!("../../../../../docs/design/MAIL-HEADER.md");
    assert!(doc.contains(crate::bridge::claude_mail::owner_ask_note_no_mod()), "MAIL-HEADER.md 要逐字寫出沒有外掛的那一句");
}
