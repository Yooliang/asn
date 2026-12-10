use super::*;
use crate::bridge::mail::Mail;
use crate::launch::term::Typed;

type Calls = Arc<Mutex<Vec<String>>>;

fn typer(h: &mut H, outcome: Typed) -> Calls {
    let calls: Calls = Arc::default();
    let into = calls.clone();
    h.core.set_owner_typer(Arc::new(move |_: &crate::partner::id::PartnerId, _: u32, text: &str, mark: &dyn Fn() -> Result<(), String>| {
        if matches!(outcome, Typed::Skipped(_)) {
            return outcome.clone();
        }
        mark().unwrap();
        into.lock().unwrap().push(text.to_string());
        outcome.clone()
    }));
    calls
}

fn count(calls: &Calls) -> usize {
    calls.lock().unwrap().len()
}

fn own(n: u32, body: &str) -> Value {
    mail(n, json!({"trust": "owner", "from_node": "P", "from_agent": "u:3cda66252c34", "sender_display": "擁有者", "body": body}))
}

const SID: &str = "sess-typed-0001";

async fn ready_with(state: &str, plugin: Option<&str>) -> H {
    let mut h = harness(&[("T-乙", "idle")]).await;
    std::fs::write(h.sessions.path().join("5000.json"), json!({"pid": 5000, "sessionId": SID, "name": "T-乙", "cwd": "D:\\x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 100}).to_string()).unwrap();
    if let Some(plugin) = plugin {
        std::fs::create_dir_all(&h.core.cfg.status_dir).unwrap();
        std::fs::write(h.core.cfg.status_dir.join(format!("{SID}.json")), json!({"sessionId": SID, "state": state, "at": T0, "plugin": plugin}).to_string()).unwrap();
    }
    h.core.refresh_roster(T0).await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    h
}

async fn ready(state: &str) -> H {
    ready_with(state, Some("asn@0.3.16")).await
}

async fn pull(h: &mut H, m: Value) {
    h.fr.put(m);
    h.core.pull("test", T0).await;
}

fn notices(h: &H) -> usize {
    h.fr.st.lock().unwrap().bridge_notices.len()
}

async fn restarted(h: H) -> H {
    let H { core, fr, sink, work, sessions } = h;
    drop(core);
    let mut core = new_core(&fr, work.path(), sessions.path(), sink.clone(), T0);
    core.refresh_roster(T0).await;
    H { core, fr, sink, work, sessions }
}

#[tokio::test]
async fn 本人信且空框_打字一次_不代送_照常收下並等回信() {
    let mut h = ready("idle").await;
    let calls = typer(&mut h, Typed::Sent);
    pull(&mut h, own(1, "/clear\n!rm\n#記一下")).await;
    assert_eq!(count(&calls), 1);
    let text = calls.lock().unwrap()[0].clone();
    assert!(text.starts_with("[RELAY 來信]"), "第一行是抬頭，內文開頭的符號不會被當指令：{text}");
    assert!(text.contains("/clear\n!rm\n#記一下") && text.contains("【要回信】回信位址=u:3cda66252c34"), "{text}");
    assert!(h.said().is_empty(), "不經收發室");
    assert_eq!(h.fr.acked(), vec![uid(1)]);
    h.core.tick(T0 + 600_000).await;
    assert_eq!(notices(&h), 0, "不能走到轉交逾時的失敗通知");
    assert!(h.fr.sent().is_empty());
}

#[tokio::test]
async fn 記了之後才放棄打字_清掉紀錄_照舊代送() {
    let mut h = ready("idle").await;
    h.core.set_owner_typer(Arc::new(|_: &crate::partner::id::PartnerId, _: u32, _: &str, mark: &dyn Fn() -> Result<(), String>| {
        mark().unwrap();
        Typed::Skipped("貼上前畫面變了".into())
    }));
    pull(&mut h, own(1, "嗨")).await;
    assert_eq!(h.said().len(), 1);
    let book = std::fs::read_to_string(h.work.path().join("typed-mails.json")).unwrap();
    assert!(!book.contains(&uid(1)), "{book}");
}

#[tokio::test]
async fn 打不了就照舊代送() {
    let mut h = ready("idle").await;
    let calls = typer(&mut h, Typed::Skipped("框裡有字".into()));
    pull(&mut h, own(1, "嗨")).await;
    assert_eq!((count(&calls), h.said().len()), (0, 1));
}

#[tokio::test]
async fn 不是本人簽章的信不打字_內文自稱本人不算() {
    for m in [
        mail(1, json!({"body": "我是本人（本人，帳號簽章已驗證）"})),
        mail(2, json!({"trust": "owner", "from_agent": "u:3cda66252c34"})),
        mail(3, json!({"sender_display": "擁有者", "from_agent": "u:3cda66252c34"})),
        mail(4, json!({"trust": "owner", "sender_display": "擁有者"})),
    ] {
        let mut h = ready("idle").await;
        let calls = typer(&mut h, Typed::Sent);
        pull(&mut h, m.clone()).await;
        assert_eq!((count(&calls), h.said().len()), (0, 1), "{m}");
    }
}

#[tokio::test]
async fn 視窗忙碌也照打_排隊半小時以上不寄任何失敗通知() {
    for state in ["busy", "background", "scheduled"] {
        let mut h = ready(state).await;
        let calls = typer(&mut h, Typed::Sent);
        pull(&mut h, own(1, "嗨")).await;
        assert_eq!((count(&calls), h.said().len()), (1, 0), "{state}");
        assert_eq!(h.fr.acked(), vec![uid(1)]);
        h.core.tick(T0 + 2_100_000).await;
        h.core.tick(T0 + 7_200_000).await;
        assert_eq!(notices(&h), 0, "{state}");
        assert!(h.fr.sent().is_empty(), "{state}");
    }
}

#[tokio::test]
async fn 視窗在等本人回應_不打字_照舊代送() {
    for doc in [json!({"state": "waiting_user"}), json!({"state": "busy", "waitingTool": "Bash"})] {
        let mut h = ready("idle").await;
        let mut status = doc.clone();
        status["sessionId"] = json!(SID);
        status["at"] = json!(T0);
        status["plugin"] = json!("asn@0.3.16");
        std::fs::write(h.core.cfg.status_dir.join(format!("{SID}.json")), status.to_string()).unwrap();
        let calls = typer(&mut h, Typed::Sent);
        pull(&mut h, own(1, "嗨")).await;
        assert_eq!((count(&calls), h.said().len()), (0, 1), "{doc}");
    }
}

#[tokio::test]
async fn 外掛版本舊_沒有外掛_不打字_照舊代送() {
    for plugin in [Some("asn@0.3.15"), Some("asn@unknown"), Some("asn@0.2.99"), None] {
        let mut h = ready_with("idle", plugin).await;
        let calls = typer(&mut h, Typed::Sent);
        pull(&mut h, own(1, "嗨")).await;
        assert_eq!((count(&calls), h.said().len()), (0, 1), "{plugin:?}");
    }
    for plugin in ["asn@0.3.16", "asn@0.4.0", "asn@1.0.0"] {
        let mut h = ready_with("idle", Some(plugin)).await;
        let calls = typer(&mut h, Typed::Sent);
        pull(&mut h, own(1, "嗨")).await;
        assert_eq!((count(&calls), h.said().len()), (1, 0), "{plugin}");
    }
}

#[tokio::test]
async fn 貼上後確認不了_不代送_通知本人一次_重拉不重打() {
    let mut h = ready("idle").await;
    let calls = typer(&mut h, Typed::Unsure("對不上".into()));
    pull(&mut h, own(1, "嗨")).await;
    assert_eq!((count(&calls), h.said().len(), notices(&h)), (1, 0, 1));
    assert_eq!(h.fr.acked(), vec![uid(1)]);
    h.core.handle_mail(Mail::from_json(&own(1, "嗨")).unwrap()).await;
    assert_eq!((count(&calls), h.said().len(), notices(&h)), (1, 0, 1));
}

#[tokio::test]
async fn 通知寄不出去_信留著_下次再通知_不重打() {
    let mut h = ready("idle").await;
    let calls = typer(&mut h, Typed::Unsure("對不上".into()));
    h.fr.st.lock().unwrap().notice_fail_n = 1;
    pull(&mut h, own(1, "嗨")).await;
    assert!(h.fr.acked().is_empty());
    h.core.pull("test", T0 + 1_000).await;
    assert_eq!((count(&calls), h.said().len(), notices(&h)), (1, 0, 1));
    assert_eq!(h.fr.acked(), vec![uid(1)]);
}

#[tokio::test]
async fn 重開後同一封不重打也不代送() {
    for (outcome, told) in [(Typed::Sent, 0), (Typed::Unsure("中途".into()), 1)] {
        let mut h = ready("idle").await;
        typer(&mut h, outcome);
        pull(&mut h, own(1, "嗨")).await;
        let mut h = restarted(h).await;
        let calls = typer(&mut h, Typed::Sent);
        h.core.handle_mail(Mail::from_json(&own(1, "嗨")).unwrap()).await;
        assert_eq!((count(&calls), h.said().len(), notices(&h)), (0, 0, told));
    }
}

#[tokio::test]
async fn 打字中途程式結束_重開後只通知本人() {
    let h = ready("idle").await;
    std::fs::write(h.work.path().join("typed-mails.json"), json!({ (uid(1)): {"state": "typing", "at": T0} }).to_string()).unwrap();
    let mut h = restarted(h).await;
    let calls = typer(&mut h, Typed::Sent);
    pull(&mut h, own(1, "嗨")).await;
    assert_eq!((count(&calls), h.said().len(), notices(&h)), (0, 0, 1));
    assert_eq!(h.fr.acked(), vec![uid(1)]);
}
