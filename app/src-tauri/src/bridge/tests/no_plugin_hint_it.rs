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
async fn 沒有外掛狀態檔的視窗_備用轉交的說明叫夥伴用_asn_send_回_不叫它包_asn_區段() {
    let mut h = ready(None).await;
    h.forward(own(1), T0).await;
    let t = typed_text(&h);
    let note = t.lines().find(|l| l.starts_with("你是 ASN 的聊天對象：")).unwrap();
    assert_eq!(note, crate::bridge::mail::responsive_note_for("claude", false));
    assert!(note.contains("沒有載入 ASN 外掛") && note.contains("asn_send（to=回信位址、reply_to=信件編號）"), "{note}");
    assert!(!note.contains("回覆擁有者要用 ```asn"), "{note}");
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
async fn 沒有外掛的視窗收群組信_說明也叫夥伴用_asn_send_回() {
    let msg = json!({"id": uid(9), "from": "W-政策", "body": "群組內文", "seq": 3});
    let with = crate::bridge::rooms::room_text_for_window("G", &msg, None, 0, "claude", true);
    let without = crate::bridge::rooms::room_text_for_window("G", &msg, None, 0, "claude", false);
    assert!(with.contains("回覆擁有者要用 ```asn <編號> 區段包起來才會寄出") && !with.contains("沒有載入 ASN 外掛"));
    assert!(without.contains("沒有載入 ASN 外掛") && !without.contains("回覆擁有者要用 ```asn"));
}

#[tokio::test]
async fn 群組信轉給沒有外掛的視窗_抬頭下的說明叫夥伴用_asn_send_回() {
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

#[tokio::test]
async fn 備用轉交的本人信等回覆逾時_白話通知本人_夥伴的信不通知() {
    let mut h = ready(None).await;
    h.forward(own(1), T0).await;
    h.forward(mail(2, json!({"from_node": "W", "from_agent": "W-政策"})), T0).await;
    h.core.tick(T0 + 601_500).await;
    let sent = h.fr.sent();
    assert_eq!(sent.len(), 1, "只有本人那封通知：{sent:?}");
    let s = &sent[0];
    assert_eq!((s["to_node"].as_str(), s["to_agent"].as_str(), s["reply_to"].as_str()), (Some("P"), Some("u:3cda66252c34"), Some(uid(1).as_str())));
    let body = s["body"].as_str().unwrap();
    assert!(body.contains("T-乙") && body.contains("等了 10 分鐘還沒看到回覆寄出") && body.contains("再寄一次"), "{body}");
    assert!(!body.contains(MARK), "通知不帶信件內文：{body}");
    assert!(h.core.log.has("owner told=true"));
    assert!(h.core.pending.iter().all(|p| p.state == State::Notified), "信仍保留，等遲到的回覆");
}

#[tokio::test]
async fn 本人的信已用寄信指令回了_逾時不再通知() {
    let mut h = ready(None).await;
    h.forward(own(1), T0).await;
    h.core.on_worker_line(res(&reply_block("T-乙", "好的，已處理")), T0 + 3_000).await;
    let before = h.fr.sent().len();
    h.core.tick(T0 + 601_500).await;
    assert_eq!(h.fr.sent().len(), before, "已回的信不再通知");
}
