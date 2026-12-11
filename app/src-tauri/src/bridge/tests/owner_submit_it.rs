use super::*;
use crate::bridge::mail::Mail;
use crate::bridge::partner_ops::SubmitOutcome;
use crate::launch::term::Typed;

type Calls = Arc<Mutex<Vec<(String, String, String)>>>;

fn submitter(h: &mut H, outcomes: Vec<SubmitOutcome>) -> Calls {
    let calls: Calls = Arc::default();
    let into = calls.clone();
    let queue = Arc::new(Mutex::new(outcomes));
    h.core.set_owner_submitter(Arc::new(move |_: &crate::partner::id::PartnerId, sid: &str, id: &str, text: &str, mark: &dyn Fn() -> Result<(), String>| {
        mark().unwrap();
        into.lock().unwrap().push((sid.to_string(), id.to_string(), text.to_string()));
        let mut q = queue.lock().unwrap();
        if q.len() > 1 { q.remove(0) } else { q[0].clone() }
    }));
    calls
}

fn pasted(h: &mut H) -> Arc<Mutex<Vec<String>>> {
    let calls: Arc<Mutex<Vec<String>>> = Arc::default();
    let into = calls.clone();
    h.core.set_owner_typer(Arc::new(move |_: &crate::partner::id::PartnerId, _: u32, text: &str, mark: &dyn Fn() -> Result<(), String>| {
        mark().unwrap();
        into.lock().unwrap().push(text.to_string());
        Typed::Sent
    }));
    calls
}

const SID: &str = "sess-submit-0001";
const A: &str = "u:3cda66252c34";
const B: &str = "u:0a1b2c3d4e5f";

fn own(n: u32, from: &str, reply: bool) -> Value {
    mail(n, json!({"trust": "owner", "from_node": "P", "from_agent": from, "sender_display": "擁有者", "body": format!("內文-{n}"), "expects_reply": reply}))
}

fn put_status(h: &H, doc: Value) {
    let mut status = doc;
    status["sessionId"] = json!(SID);
    if status.get("at").is_none() {
        status["at"] = json!(T0);
    }
    std::fs::create_dir_all(&h.core.cfg.status_dir).unwrap();
    std::fs::write(h.core.cfg.status_dir.join(format!("{SID}.json")), status.to_string()).unwrap();
}

async fn ready_with(state: &str, plugin: &str) -> H {
    let mut h = harness(&[("T-乙", "idle")]).await;
    std::fs::write(h.sessions.path().join("5000.json"), json!({"pid": 5000, "sessionId": SID, "name": "T-乙", "cwd": "D:\\x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 100}).to_string()).unwrap();
    put_status(&h, json!({"state": state, "plugin": plugin, "turnId": "t1"}));
    h.core.refresh_roster(T0).await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    h
}

async fn ready() -> H {
    ready_with("idle", "asn@0.3.19").await
}

async fn pull(h: &mut H, m: Value) {
    h.fr.put(m);
    h.core.pull("test", T0).await;
}

fn notices(h: &H) -> Vec<String> {
    h.fr.st.lock().unwrap().bridge_notices.iter().map(|n| n.to_string()).collect()
}

fn count<T>(calls: &Arc<Mutex<Vec<T>>>) -> usize {
    calls.lock().unwrap().len()
}

fn book(h: &H) -> String {
    std::fs::read_to_string(h.work.path().join("typed-mails.json")).unwrap_or_default()
}

#[tokio::test]
async fn 外掛夠新_本人的信走外掛送出_不貼上_記已送出並收下() {
    let mut h = ready().await;
    let pasted = pasted(&mut h);
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    pull(&mut h, own(1, A, true)).await;
    assert_eq!((count(&calls), count(&pasted), h.said().len()), (1, 0, 0));
    let (sid, id, text) = calls.lock().unwrap()[0].clone();
    assert_eq!((sid.as_str(), id.as_str()), (SID, uid(1).as_str()));
    assert!(text.starts_with("[RELAY 來信]") && text.contains("【要回信】回信位址=u:3cda66252c34"), "{text}");
    assert_eq!(h.fr.acked(), vec![uid(1)]);
    assert!(book(&h).contains("\"sent\""), "{}", book(&h));
    h.core.tick(T0 + 2_100_000).await;
    assert!(notices(&h).is_empty() && h.fr.sent().is_empty());
}

#[tokio::test]
async fn 外掛版本不夠新_照舊貼上加_enter_不走外掛送出() {
    for plugin in ["asn@0.3.16", "asn@0.3.18"] {
        let mut h = ready_with("idle", plugin).await;
        let pasted = pasted(&mut h);
        let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
        pull(&mut h, own(1, A, true)).await;
        assert_eq!((count(&calls), count(&pasted), h.said().len()), (0, 1, 0), "{plugin}");
    }
    for plugin in ["asn@0.3.19", "asn@0.4.0"] {
        let mut h = ready_with("idle", plugin).await;
        let pasted = pasted(&mut h);
        let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
        pull(&mut h, own(1, A, true)).await;
        assert_eq!((count(&calls), count(&pasted), h.said().len()), (1, 0, 0), "{plugin}");
    }
}

#[tokio::test]
async fn 視窗在等本人回應_不走外掛送出也不貼上_照舊代送() {
    for doc in [json!({"state": "waiting_user"}), json!({"state": "busy", "waitingTool": "Bash"})] {
        let mut h = ready().await;
        let mut status = doc.clone();
        status["plugin"] = json!("asn@0.3.19");
        status["turnId"] = json!("t1");
        put_status(&h, status);
        let pasted = pasted(&mut h);
        let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
        pull(&mut h, own(1, A, true)).await;
        assert_eq!((count(&calls), count(&pasted), h.said().len()), (0, 0, 1), "{doc}");
    }
}

#[tokio::test]
async fn 視窗忙碌也走外掛送出_由外掛排隊_不寄失敗通知() {
    for state in ["busy", "background", "scheduled"] {
        let mut h = ready_with(state, "asn@0.3.19").await;
        let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
        pull(&mut h, own(1, A, true)).await;
        assert_eq!((count(&calls), h.said().len()), (1, 0), "{state}");
        h.core.tick(T0 + 7_200_000).await;
        assert!(notices(&h).is_empty(), "{state}");
    }
}

#[tokio::test]
async fn 逾時沒回報_記待確認_白話通知寄件人_不重送() {
    let mut h = ready().await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Unsure("等了 2 分鐘外掛還沒回報送出".into())]);
    pull(&mut h, own(1, A, true)).await;
    assert_eq!((count(&calls), h.said().len()), (1, 0));
    let told = notices(&h);
    assert_eq!(told.len(), 1);
    assert!(told[0].contains("可能排在選單或這一輪之後") && told[0].contains("不會自動重送"), "{}", told[0]);
    assert_eq!(h.fr.acked(), vec![uid(1)]);
    h.core.handle_mail(Mail::from_json(&own(1, A, true)).unwrap()).await;
    h.core.pull("test", T0 + 1_000).await;
    assert_eq!((count(&calls), h.said().len(), notices(&h).len()), (1, 0, 1));
}

#[tokio::test]
async fn 外掛回報不重送_也當待確認_不重送_不代送() {
    let mut h = ready().await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Unsure("submit ms=0 wait=false asUser=true next=error 外掛在這封信寫入之後重新載入過，無法確認有沒有已經送出，不重送".into())]);
    pull(&mut h, own(1, A, true)).await;
    assert_eq!((count(&calls), h.said().len(), notices(&h).len()), (1, 0, 1));
    assert!(book(&h).contains("\"told\""), "{}", book(&h));
}

#[tokio::test]
async fn 外掛明確說沒送出_清掉紀錄_照舊代送() {
    for outcome in [SubmitOutcome::Refused("submit ms=3 wait=false asUser=true next=drop reason=別的指令".into()), SubmitOutcome::Skipped("寫不出控制檔".into())] {
        let mut h = ready().await;
        let calls = submitter(&mut h, vec![outcome]);
        pull(&mut h, own(1, A, true)).await;
        assert_eq!((count(&calls), h.said().len()), (1, 1));
        assert!(!book(&h).contains(&uid(1)), "{}", book(&h));
    }
}

#[tokio::test]
async fn 寄件人不同而且要回覆_前一封還在待確認時排隊_狀態檔換了一輪才送() {
    let mut h = ready().await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Unsure("逾時".into()), SubmitOutcome::Resolved]);
    pull(&mut h, own(1, A, true)).await;
    assert_eq!(count(&calls), 1);
    pull(&mut h, own(2, B, true)).await;
    assert_eq!((count(&calls), h.said().len()), (1, 0), "同一輪還沒開始，不能兩封排進同一輪");
    assert!(!h.fr.acked().contains(&uid(2)));
    h.core.pull("test", T0 + 1_000).await;
    assert_eq!(count(&calls), 1);
    put_status(&h, json!({"state": "busy", "plugin": "asn@0.3.19", "turnId": "t2"}));
    h.core.pull("test", T0 + 2_000).await;
    assert_eq!(count(&calls), 2);
    assert_eq!(calls.lock().unwrap()[1].1, uid(2));
    assert!(h.fr.acked().contains(&uid(2)));
}

#[tokio::test]
async fn 前一封的結果回報在狀態檔出現_也算送出了_後面的信照送() {
    let mut h = ready().await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Unsure("逾時".into()), SubmitOutcome::Resolved]);
    pull(&mut h, own(1, A, true)).await;
    pull(&mut h, own(2, B, true)).await;
    assert_eq!(count(&calls), 1);
    put_status(&h, json!({"state": "busy", "plugin": "asn@0.3.19", "turnId": "t1", "control": {"id": uid(1), "ok": true, "detail": "submit ms=900 wait=false asUser=true next=resolved"}}));
    h.core.pull("test", T0 + 1_000).await;
    assert_eq!(count(&calls), 2);
}

#[tokio::test]
async fn 同寄件人或不用回覆的信_前一封還在待確認也照送() {
    for (second, from, reply) in [(2, A, true), (2, B, false), (2, A, false)] {
        let mut h = ready().await;
        let calls = submitter(&mut h, vec![SubmitOutcome::Unsure("逾時".into()), SubmitOutcome::Resolved]);
        pull(&mut h, own(1, A, true)).await;
        pull(&mut h, own(second, from, reply)).await;
        assert_eq!(count(&calls), 2, "{from} reply={reply}");
        assert!(h.fr.acked().contains(&uid(second)), "{from} reply={reply}");
    }
}

#[tokio::test]
async fn 前一封待確認太久_不會永遠擋住後面的信() {
    let mut h = ready().await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Unsure("逾時".into()), SubmitOutcome::Resolved]);
    pull(&mut h, own(1, A, true)).await;
    pull(&mut h, own(2, B, true)).await;
    assert_eq!(count(&calls), 1);
    put_status(&h, json!({"state": "idle", "plugin": "asn@0.3.19", "turnId": "t1", "at": T0 + 31 * 60_000}));
    h.core.pull("test", T0 + 31 * 60_000).await;
    assert_eq!(count(&calls), 2);
}
