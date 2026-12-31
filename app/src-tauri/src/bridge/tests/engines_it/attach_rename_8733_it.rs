use super::attach_ready_7795_it::{use_files, with_file};
use super::codex_rename_8733_it::{rename, two};
use super::*;
use crate::bridge::engines::codex::mail_hold;
use tokio::sync::Semaphore;

const OLD_NAME_TAKEN: &str = "下載要等，這段時間名字被別位用走";

struct Download {
    asked: Arc<Semaphore>,
    done: Arc<Semaphore>,
}

impl Download {
    fn slow(h: &EH) -> Download {
        let (asked, done) = (Arc::new(Semaphore::new(0)), Arc::new(Semaphore::new(0)));
        let (a, d) = (asked.clone(), done.clone());
        use_files(h, Arc::new(move |_| {
            let (a, d) = (a.clone(), d.clone());
            Box::pin(async move {
                a.add_permits(1);
                d.acquire().await.unwrap().forget();
                Ok("/w/attachments/貓.webp".into())
            })
        }));
        Download { asked, done }
    }

    async fn started(&self) {
        tokio::time::timeout(std::time::Duration::from_secs(20), self.asked.acquire()).await.expect("沒有開始下載").unwrap().forget();
    }

    fn finish(&self) {
        self.done.add_permits(1);
    }
}

fn threads_of(cx: &Cx) -> Vec<String> {
    cx.queues().iter().map(|q| q["argv"][2].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn _8733_下載附件時改名_舊名字被別的視窗用走_信照樣進原本那個視窗() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), two(), &[CA, CB], true, false, &[("FAKE_CODEX_REPLY", "看到貓了")]);
    let mut h = codex_eh(&cx, &[]).await;
    let slow = Download::slow(&h);
    h.put_pull(with_file(1, "視窗甲", "這是什麼")).await;
    slow.started().await;
    h.put_pull(to_agent(2, "視窗甲", "排在照片後面的一句")).await;
    rename(&mut h, &cx, &[(CA, "視窗乙"), (CB, "視窗甲")]).await;
    slow.finish();
    h.wait("兩封都回", |h| h.fr.sent().len() == 2).await;
    assert_eq!(threads_of(&cx), [CA, CA], "{OLD_NAME_TAKEN}");
    let sent = h.fr.sent();
    assert_eq!((&sent[0]["reply_to"], &sent[0]["from_agent"], &sent[0]["body"]), (&json!(uid(1)), &json!("視窗乙"), &json!("看到貓了")));
}

#[tokio::test]
async fn _8733_下載附件時改名_沒人用走舊名字_信不會被退() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), two(), &[CA, CB], true, false, &[("FAKE_CODEX_REPLY", "看到貓了")]);
    let mut h = codex_eh(&cx, &[]).await;
    let slow = Download::slow(&h);
    h.put_pull(with_file(1, "視窗甲", "這是什麼")).await;
    slow.started().await;
    rename(&mut h, &cx, &[(CA, "報價")]).await;
    slow.finish();
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    assert_eq!(threads_of(&cx), [CA]);
    assert_eq!(h.fr.sent()[0]["body"], json!("看到貓了"), "{:?}", h.fr.sent());
}

#[tokio::test]
async fn _8733_下載附件時跟別位同名了_分不出來就退回說原因_不交給別位() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), two(), &[CA, CB], true, false, &[("FAKE_CODEX_REPLY", "好")]);
    let mut h = codex_eh(&cx, &[]).await;
    let slow = Download::slow(&h);
    h.put_pull(with_file(1, "視窗乙", "給乙的")).await;
    slow.started().await;
    rename(&mut h, &cx, &[(CB, "視窗甲")]).await;
    slow.finish();
    h.wait("退回", |h| !h.fr.sent().is_empty()).await;
    assert!(threads_of(&cx).is_empty(), "交給了別位：{:?}", threads_of(&cx));
    let body = h.fr.sent()[0]["body"].as_str().unwrap().to_string();
    assert!(body.contains("找不到這位夥伴了"), "{body}");
}

#[tokio::test]
async fn _8733_下載附件時跟別位同名_舊名字又被第三位用走_退回_不交給第三位() {
    let d = tempfile::tempdir().unwrap();
    let seats = [two(), vec![json!({"id": CC, "name": "視窗丙", "updatedAt": 1000})]].concat();
    let cx = codex_fx(d.path(), seats, &[CA, CB, CC], true, false, &[("FAKE_CODEX_REPLY", "好")]);
    let mut h = codex_eh(&cx, &[]).await;
    let slow = Download::slow(&h);
    h.put_pull(with_file(1, "視窗乙", "給乙的")).await;
    slow.started().await;
    rename(&mut h, &cx, &[(CB, "視窗甲"), (CC, "視窗乙")]).await;
    slow.finish();
    h.wait("退回", |h| !h.fr.sent().is_empty()).await;
    assert!(threads_of(&cx).is_empty(), "交給了別位：{:?}", threads_of(&cx));
}

#[tokio::test]
async fn _8733_下載附件時換了班_信送到同一位新的那段對話() {
    let d = tempfile::tempdir().unwrap();
    let new = "00000000-0000-7000-8000-00000000ae02";
    let cx = codex_fx(d.path(), two(), &[CA, CB], true, false, &[("FAKE_CODEX_REPLY", "好")]);
    let mut h = codex_eh(&cx, &[]).await;
    let slow = Download::slow(&h);
    h.put_pull(with_file(1, "視窗乙", "給乙的")).await;
    slow.started().await;
    super::codex_swap_mail_1917_it::swap_window(&cx, "視窗乙", CB, new);
    slow.finish();
    h.wait("新的那段回覆", |h| !h.fr.sent().is_empty()).await;
    assert_eq!(threads_of(&cx), [new]);
}

#[tokio::test]
async fn _8733_背景夥伴下載附件時改名_舊名字給了別位_信照樣進原本那位() {
    let mut h = eh(Some(json!([worker("Gemini", "acp", json!({})), worker("小雙", "acp", json!({}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let first = wait_pid(&admin, "Gemini", |_| true).await;
    h.put_pull(to_agent(8, "Gemini", "先聊一句")).await;
    h.put_pull(to_agent(9, "小雙", "先聊一句")).await;
    h.wait("兩位都開過對話", |h| h.fr.sent().len() == 2).await;
    wait_not_busy(&admin, "Gemini").await;
    wait_not_busy(&admin, "小雙").await;
    let slow = Download::slow(&h);
    h.put_pull(with_file(1, "Gemini", "這是什麼")).await;
    slow.started().await;
    rename_blocking(&admin, "Gemini", "報價").await.unwrap();
    rename_blocking(&admin, "小雙", "Gemini").await.unwrap();
    wait_pid(&admin, "報價", |p| p != first).await;
    h.set.refresh_all().await;
    h.core.on_engine_event(EngineEvent::RosterRefreshed, now()).await;
    slow.finish();
    h.wait("回覆", |h| h.fr.sent().len() == 3).await;
    let last = h.fr.sent().pop().unwrap();
    assert_eq!((&last["reply_to"], &last["from_agent"]), (&json!(uid(1)), &json!("報價")), "{OLD_NAME_TAKEN}：{last:?}");
    assert!(last["body"].as_str().unwrap().contains("〈名=報價〉"), "回信的不是原本那位：{last:?}");
}

#[tokio::test]
async fn _8733_手寫設定裡兩位填了同一個編號_附件信照名字送_不會被退() {
    let same = json!({ "worker_id": "wid-same" });
    let mut h = eh(Some(json!([worker("Gemini", "acp", same.clone()), worker("小雙", "acp", same)])), &[], "acp", &[]).await;
    let slow = Download::slow(&h);
    h.put_pull(with_file(1, "小雙", "@@ECHO_ALL 這是什麼")).await;
    slow.started().await;
    slow.finish();
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    let sent = h.fr.sent();
    assert_eq!(sent[0]["from_agent"], json!("小雙"), "{sent:?}");
    assert!(sent[0]["body"].as_str().unwrap().contains("這是什麼"), "{sent:?}");
}

#[tokio::test]
async fn _8733_前一封還在排進_codex_時改名_後一封照樣進原本那個視窗() {
    let d = tempfile::tempdir().unwrap();
    let gate = d.path().join("放行");
    let cx = codex_fx(d.path(), two(), &[CA, CB], true, false, &[("FAKE_CODEX_REPLY", "好"), ("FAKE_CODEX_QUEUE_GATE", gate.to_str().unwrap())]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "給甲的")).await;
    h.wait("第一封正在排進去", |_| cx.queues().len() == 1).await;
    h.put_pull(to_agent(2, "視窗乙", "給乙的")).await;
    rename(&mut h, &cx, &[(CA, "視窗乙"), (CB, "視窗甲")]).await;
    std::fs::write(&gate, "go").unwrap();
    h.wait("兩封都回", |h| h.fr.sent().len() == 2).await;
    assert_eq!(threads_of(&cx), [CA, CB], "{OLD_NAME_TAKEN}");
}

#[tokio::test]
async fn _8733_背景夥伴下載附件時被移除_退回說原因() {
    let state = tempfile::tempdir().unwrap();
    std::fs::write(state.path().join("sess-grok1.json"), r#"{"turns":2}"#).unwrap();
    let st = state.path().display().to_string();
    let mut h = eh(Some(json!([grok_base()])), &[("FAKE_ACP_STATE", &st), ("FAKE_ACP_LOAD", "1")], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    let cwd = h.work.path().join("專案");
    std::fs::create_dir_all(&cwd).unwrap();
    let name = adopt_blocking(&admin, "sess-grok1", &cwd.display().to_string()).await.unwrap()["name"].as_str().unwrap().to_string();
    wait_pid(&admin, &name, |_| true).await;
    h.set.refresh_all().await;
    h.core.on_engine_event(EngineEvent::RosterRefreshed, now()).await;
    let slow = Download::slow(&h);
    h.put_pull(with_file(1, &name, "這是什麼")).await;
    slow.started().await;
    remove_blocking(&admin, &name).await.unwrap();
    slow.finish();
    h.wait("退回", |h| !h.fr.sent().is_empty()).await;
    assert!(h.bodies()[0].contains("找不到這位夥伴了"), "{:?}", h.bodies());
}

async fn renamed_then_left(new: Option<&str>, listed_again: bool) -> (Vec<String>, Vec<String>) {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), two(), &[CA, CB], true, false, &[("FAKE_CODEX_REPLY", "好")]);
    let mut h = codex_eh(&cx, &[]).await;
    let slow = Download::slow(&h);
    h.put_pull(with_file(1, "視窗甲", "給甲的")).await;
    slow.started().await;
    rename(&mut h, &cx, &[(CA, "報價"), (CB, "視窗甲")]).await;
    match new {
        Some(new) => super::codex_swap_mail_1917_it::swap_window(&cx, "報價", CA, new),
        None => std::fs::remove_file(cx.dir.join("codex-home").join(format!("thread-writer-locks/{CA}.lock"))).unwrap(),
    }
    if listed_again {
        h.set.refresh_all().await;
        h.core.refresh_roster(now()).await;
    }
    slow.finish();
    h.wait("有結果", |h| !h.fr.sent().is_empty()).await;
    (threads_of(&cx), h.bodies())
}

#[tokio::test]
async fn _8733_下載時改了名_舊名字給了別位_接著換班_信送到接手的那段_名單有沒有重讀都一樣() {
    let new = "00000000-0000-7000-8000-00000000ae03";
    for listed_again in [false, true] {
        let (went_to, back) = renamed_then_left(Some(new), listed_again).await;
        assert_eq!(went_to, [new], "重讀={listed_again} {back:?}");
    }
}

#[tokio::test]
async fn _8733_下載時改了名_舊名字給了別位_接著關掉_退回不交給別位_名單有沒有重讀都一樣() {
    for listed_again in [false, true] {
        let (went_to, back) = renamed_then_left(None, listed_again).await;
        assert!(went_to.is_empty(), "重讀={listed_again} 交給了別位：{went_to:?} {back:?}");
    }
}

#[tokio::test]
async fn _8733_下載時改了名_舊名字給了別位_換班中扣著_換好送到接手的那段() {
    let d = tempfile::tempdir().unwrap();
    let new = "00000000-0000-7000-8000-00000000ae04";
    let cx = codex_fx(d.path(), two(), &[CA, CB], true, false, &[("FAKE_CODEX_REPLY", "好")]);
    let mut h = codex_eh(&cx, &[]).await;
    let slow = Download::slow(&h);
    h.put_pull(with_file(1, "視窗甲", "給甲的")).await;
    slow.started().await;
    rename(&mut h, &cx, &[(CA, "報價"), (CB, "視窗甲")]).await;
    mail_hold::set(CA, true);
    slow.finish();
    tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
    super::codex_swap_mail_1917_it::swap_window(&cx, "報價", CA, new);
    mail_hold::set(CA, false);
    h.wait("有結果", |h| !h.fr.sent().is_empty()).await;
    assert_eq!(threads_of(&cx), [new], "{:?}", h.fr.sent());
}
