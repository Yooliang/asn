use super::*;

const NEVER: [(&str, &str); 1] = [("FAKE_CODEX_TURN", "never")];

pub(super) fn two() -> Vec<Value> {
    vec![json!({"id": CA, "name": "視窗甲", "updatedAt": 3000}), json!({"id": CB, "name": "視窗乙", "updatedAt": 2000})]
}

pub(super) async fn rename(h: &mut EH, cx: &Cx, names: &[(&str, &str)]) {
    let rows: String = names.iter().map(|(id, name)| json!({"id": id, "thread_name": name, "updated_at": "y"}).to_string() + "\n").collect();
    let index = cx.dir.join("codex-home").join("session_index.jsonl");
    let old = std::fs::read_to_string(&index).unwrap();
    std::fs::write(&index, old + &rows).unwrap();
    h.set.refresh_all().await;
    h.core.on_engine_event(EngineEvent::RosterRefreshed, now()).await;
}

fn finish(cx: &Cx, thread: &str, answer: &str) {
    cx.set_state(|s| {
        let th = s["threads"].as_array_mut().unwrap().iter_mut().find(|t| t["id"] == thread).unwrap();
        let t = th["turns"].as_array_mut().unwrap().last_mut().unwrap();
        (t["status"], t["completedAt"]) = (json!("completed"), json!(9));
        t["items"].as_array_mut().unwrap().push(json!({"type": "agentMessage", "text": answer, "phase": "final_answer"}));
    });
}

fn sent(h: &EH) -> Vec<(String, String, String)> {
    let s = |m: &Value, k: &str| m[k].as_str().unwrap_or("").to_string();
    h.fr.sent().iter().map(|m| (s(m, "reply_to"), s(m, "from_agent"), s(m, "body"))).collect()
}

fn answer(n: u32, from: &str, body: &str) -> (String, String, String) {
    (uid(n), from.to_string(), body.to_string())
}

#[tokio::test]
async fn _8733_做到一半改名_答案照樣回到原本問的人() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), two(), &[CA, CB], true, false, &NEVER);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "請算報價")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    rename(&mut h, &cx, &[(CA, "報價")]).await;
    finish(&cx, CA, "三萬");
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    assert_eq!(sent(&h), [answer(1, "報價", "三萬")]);
}

#[tokio::test]
async fn _8733_舊名字被另一個有信在等的視窗用走_各回各的信() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), two(), &[CA, CB], true, false, &NEVER);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "請算報價")).await;
    h.put_pull(to_agent(2, "視窗乙", "請寫合約")).await;
    h.wait("都轉交", |h| h.fr.acked().len() == 2).await;
    rename(&mut h, &cx, &[(CA, "視窗乙"), (CB, "視窗甲")]).await;
    finish(&cx, CA, "三萬");
    h.wait("第一封回覆", |h| !h.fr.sent().is_empty()).await;
    finish(&cx, CB, "合約好了");
    h.wait("第二封回覆", |h| h.fr.sent().len() == 2).await;
    assert_eq!(sent(&h), [answer(1, "視窗乙", "三萬"), answer(2, "視窗甲", "合約好了")]);
}

#[tokio::test]
async fn _8733_改成跟別的視窗同名_照樣回到原本問的人() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), two(), &[CA, CB], true, false, &NEVER);
    let mut h = codex_eh(&cx, &[("T-乙", "idle")]).await;
    h.put_pull(to_agent(1, "視窗甲", "請算報價")).await;
    h.wait("已轉交", |h| h.fr.acked() == vec![uid(1)]).await;
    rename(&mut h, &cx, &[(CA, "T-乙"), (CB, "視窗甲")]).await;
    finish(&cx, CA, "三萬");
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    assert_eq!((sent(&h).len(), sent(&h)[0].0.as_str(), sent(&h)[0].2.as_str()), (1, uid(1).as_str(), "三萬"));
}

#[tokio::test]
async fn _8733_不用回覆的告知信_改名後做完的答案不寄給別封信的人() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), two(), &[CA, CB], true, false, &NEVER);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(mail(1, json!({"to_agent": "視窗甲", "from_agent": "W-會計", "body": "通知", "expects_reply": false}))).await;
    h.put_pull(mail(2, json!({"to_agent": "視窗乙", "from_agent": "W-業務", "body": "請寫合約"}))).await;
    h.wait("都轉交", |h| h.fr.acked().len() == 2).await;
    rename(&mut h, &cx, &[(CA, "視窗乙"), (CB, "視窗甲")]).await;
    finish(&cx, CA, "知道了");
    h.wait("做完", |h| h.core.log.has("nobody asked for this answer")).await;
    finish(&cx, CB, "合約好了");
    h.wait("合約回覆", |h| !h.fr.sent().is_empty()).await;
    assert_eq!(sent(&h), [answer(2, "視窗甲", "合約好了")]);
}

#[tokio::test]
async fn _8733_信還排著就改名又開新對話_跟著搬到自己的新對話_不送給用走舊名字的() {
    let _on = codex_swap_mail_1917_it::ManageOn::set(true);
    let d = tempfile::tempdir().unwrap();
    let new = "00000000-0000-7000-8000-00000000be02";
    let cx = codex_fx(d.path(), two(), &[CA, CB], true, false, &[("FAKE_CODEX_HOLD", "1")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "請算報價")).await;
    h.wait("排進去", |_| cx.queues().len() == 1).await;
    rename(&mut h, &cx, &[(CA, "報價"), (CB, "視窗甲")]).await;
    codex_swap_mail_1917_it::swap_window(&cx, "報價", CA, new);
    h.set.refresh_all().await;
    h.wait("搬到新的那段", |_| cx.queues().len() == 2).await;
    assert_eq!(cx.queues()[1]["argv"][2].as_str(), Some(new));
}
