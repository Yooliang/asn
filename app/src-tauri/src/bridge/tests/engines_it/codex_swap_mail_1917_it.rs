use super::*;
use crate::bridge::engines::codex::mail_hold;
use crate::bridge::tests::ledger_it::{letter, steps_in};

#[tokio::test]
async fn _1917_codex_換班中進來的信先留著_換好後送到新的那段對話_不送進舊的() {
    let d = tempfile::tempdir().unwrap();
    let (old, new) = ("00000000-0000-7000-8000-00000000aa01", "00000000-0000-7000-8000-00000000aa02");
    let seats = vec![json!({"id": old, "name": "換班的", "updatedAt": 3000})];
    let cx = codex_fx(d.path(), seats, &[old], true, false, &[("FAKE_CODEX_REPLY", "接手的回")]);
    let mut h = codex_eh(&cx, &[]).await;
    mail_hold::set(old, true);
    h.put_pull(to_agent(1, "換班的", "等一下再看")).await;
    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    assert!(cx.queues().is_empty() && h.fr.acked().is_empty(), "換班中不送、也不算收下");

    let home = d.path().join("codex-home");
    let locks = home.join("thread-writer-locks");
    std::fs::remove_file(locks.join(format!("{old}.lock"))).unwrap();
    std::fs::write(locks.join(format!("{new}.lock")), "").unwrap();
    let row = json!({"id": new, "thread_name": "換班的", "updated_at": "x"}).to_string() + "\n";
    let index = home.join("session_index.jsonl");
    std::fs::write(&index, std::fs::read_to_string(&index).unwrap() + &row).unwrap();
    let path = d.path().join(format!("rollout-{old}.jsonl")).display().to_string();
    cx.set_state(|s| s["threads"].as_array_mut().unwrap().push(json!({"id": new, "name": "換班的", "cwd": "C:\\proj\\demo", "path": path, "updatedAt": 4000, "turns": []})));
    mail_hold::set(old, false);
    h.wait("新的那段回覆", |h| !h.fr.sent().is_empty()).await;
    let q = cx.queues();
    assert_eq!((q.len(), q[0]["argv"][2].as_str()), (1, Some(new)));
    assert_eq!(h.fr.acked(), vec![uid(1)]);
}

#[tokio::test]
async fn _1917_codex_叫停後補的那一句和它的回答不寄給任何人_排著的信只寄自己那一輪的回覆() {
    let d = tempfile::tempdir().unwrap();
    let seat = json!({"id": CA, "name": "視窗甲", "cwdName": "proj-a", "updatedAt": 3000, "turns": [{"id": "esc", "status": "interrupted", "startedAt": 5, "completedAt": 9, "items": []}]});
    let cx = codex_fx(d.path(), vec![seat], &[CA], true, false, &[("FAKE_CODEX_HOLD", "1")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "視窗甲", "幫我看一下")).await;
    h.wait("排進佇列", |_| !cx.queues().is_empty()).await;
    let turn = |id: &str, at: u64, said: &str, answer: &str| json!({"id": id, "status": "completed", "startedAt": at, "completedAt": at + 1, "items": [{"type": "userMessage", "content": [{"type": "text", "text": said}]}, {"type": "agentMessage", "text": answer, "phase": "final_answer"}]});
    let add = |t: Value| cx.set_state(|s| s["threads"][0]["turns"].as_array_mut().unwrap().push(t));
    add(turn("go", 20, crate::launch::codex_open::stop::go_on_text(), "好"));
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    while let Ok(ev) = h.rx.try_recv() {
        h.core.on_engine_event(ev, now()).await;
    }
    let mailed = |h: &EH| -> Vec<String> { h.fr.sent().iter().map(|m| m["body"].as_str().unwrap().to_string()).filter(|b| !b.contains("它的視窗被按過中斷")).collect() };
    assert!(mailed(&h).is_empty(), "{:?}", h.fr.sent());
    add(turn("mail", 30, &Cx::message(&cx.queues()[0]), "看完了"));
    h.wait("信的回覆", |h| !mailed(h).is_empty()).await;
    assert_eq!(mailed(&h), ["看完了"]);
}

pub(super) fn swap_window(cx: &Cx, label: &str, old: &str, new: &str) {
    let home = cx.dir.join("codex-home");
    std::fs::remove_file(home.join(format!("thread-writer-locks/{old}.lock"))).unwrap();
    std::fs::write(home.join(format!("thread-writer-locks/{new}.lock")), "").unwrap();
    let index = home.join("session_index.jsonl");
    let row = json!({"id": new, "thread_name": label, "updated_at": "x"}).to_string() + "\n";
    std::fs::write(&index, std::fs::read_to_string(&index).unwrap() + &row).unwrap();
    let path = cx.dir.join(format!("rollout-{old}.jsonl")).display().to_string();
    cx.set_state(|s| s["threads"].as_array_mut().unwrap().push(json!({"id": new, "name": label, "cwd": "C:\\proj\\demo", "path": path, "updatedAt": 4000, "turns": []})));
}

#[tokio::test]
async fn _1917_codex_剛換好班_名單還沒重讀就來信_送到新的那段_不退信() {
    let d = tempfile::tempdir().unwrap();
    let (old, new) = ("00000000-0000-7000-8000-00000000ab01", "00000000-0000-7000-8000-00000000ab02");
    let cx = codex_fx(d.path(), vec![json!({"id": old, "name": "剛換的", "updatedAt": 3000})], &[old], true, false, &[("FAKE_CODEX_REPLY", "接手的回")]);
    let mut h = codex_eh(&cx, &[]).await;
    swap_window(&cx, "剛換的", old, new);
    h.put_pull(to_agent(1, "剛換的", "在嗎")).await;
    h.wait("新的那段回覆", |h| !h.fr.sent().is_empty()).await;
    assert_eq!(h.fr.sent()[0]["body"], "接手的回");
    assert_eq!(cx.queues()[0]["argv"][2].as_str(), Some(new));
}

#[tokio::test]
async fn _1917_codex_舊視窗關了新的還沒好_名單重讀過_信照樣留著_不退給寄件人() {
    let d = tempfile::tempdir().unwrap();
    let (old, new) = ("00000000-0000-7000-8000-00000000ba01", "00000000-0000-7000-8000-00000000ba02");
    let cx = codex_fx(d.path(), vec![json!({"id": old, "name": "換班的", "updatedAt": 3000})], &[old], true, false, &[("FAKE_CODEX_REPLY", "接手的回")]);
    let mut h = codex_eh(&cx, &[]).await;
    mail_hold::set(old, true);
    let lock = d.path().join(format!("codex-home/thread-writer-locks/{old}.lock"));
    std::fs::remove_file(&lock).unwrap();
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    h.put_pull(to_agent(1, "換班的", "空檔寄的")).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(h.fr.sent().is_empty() && h.fr.acked().is_empty(), "不退信也不算收下：{:?}", h.fr.sent());

    std::fs::write(&lock, "").unwrap();
    swap_window(&cx, "換班的", old, new);
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    h.put_pull(to_agent(2, "換班的", "新的剛出現時寄的")).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(cx.queues().is_empty(), "還沒換好，不搶在交代前面送");
    mail_hold::set(old, false);
    h.wait("新的那段回覆", |h| h.fr.sent().len() == 2).await;
    assert!(cx.queues().iter().all(|q| q["argv"][2].as_str() == Some(new)));
    assert_eq!(h.fr.sent()[0]["body"], "接手的回");
}

pub(super) struct ManageOn;

impl ManageOn {
    pub(super) fn set(on: bool) -> ManageOn {
        crate::launch::codex_open::desk::TEST_MANAGE.set(Some(on));
        ManageOn
    }
}

impl Drop for ManageOn {
    fn drop(&mut self) {
        crate::launch::codex_open::desk::TEST_MANAGE.set(None);
    }
}

#[tokio::test]
async fn _1917_codex_入口沒開_舊視窗關了又開一個同名的_還沒輪到的信不搬() {
    let _off = ManageOn::set(false);
    let d = tempfile::tempdir().unwrap();
    let (old, new) = ("00000000-0000-7000-8000-00000000bd01", "00000000-0000-7000-8000-00000000bd02");
    let cx = codex_fx(d.path(), vec![json!({"id": old, "name": "換新的", "updatedAt": 3000})], &[old], true, false, &[("FAKE_CODEX_HOLD", "1")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "換新的", "還沒輪到的")).await;
    h.wait("排進去", |_| cx.queues().len() == 1).await;
    swap_window(&cx, "換新的", old, new);
    h.set.refresh_all().await;
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    assert_eq!(cx.queues().len(), 1);
}

#[tokio::test]
async fn _1917_codex_開新對話時_排在舊那段還沒輪到的信跟著搬_只回一次_已經在做的不搬() {
    let _on = ManageOn::set(true);
    let d = tempfile::tempdir().unwrap();
    let (old, new) = ("00000000-0000-7000-8000-00000000bb01", "00000000-0000-7000-8000-00000000bb02");
    let cx = codex_fx(d.path(), vec![json!({"id": old, "name": "換新的", "updatedAt": 3000})], &[old], true, false, &[("FAKE_CODEX_HOLD", "1")]);
    let mut h = codex_eh(&cx, &[]).await;
    h.put_pull(to_agent(1, "換新的", "正在做的")).await;
    h.wait("第一封排進去", |_| cx.queues().len() == 1).await;
    let turn = |id: &str, status: &str, said: &str, answer: &str| json!({"id": id, "status": status, "startedAt": 5, "completedAt": if status == "completed" { json!(9) } else { Value::Null }, "items": [{"type": "userMessage", "content": [{"type": "text", "text": said}]}, {"type": "agentMessage", "text": answer, "phase": "final_answer"}]});
    let doing = Cx::message(&cx.queues()[0]);
    cx.set_state(|s| s["threads"][0]["turns"] = json!([turn("one", "inProgress", &doing, "")]));
    h.put_pull(to_agent(2, "換新的", "還沒輪到的")).await;
    h.wait("第二封排進去", |_| cx.queues().len() == 2).await;

    mail_hold::set(old, true);
    swap_window(&cx, "換新的", old, new);
    h.set.refresh_all().await;
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    assert_eq!(cx.queues().len(), 2, "還在換，先不搬");
    mail_hold::set(old, false);
    h.set.refresh_all().await;
    h.wait("搬到新的那段", |_| cx.queues().len() == 3).await;
    let moved = cx.queues()[2].clone();
    assert!(moved["argv"][2].as_str() == Some(new) && Cx::message(&moved).contains("還沒輪到的"));
    cx.set_state(|s| s["threads"][1]["turns"] = json!([turn("two", "completed", &Cx::message(&moved), "新的做完了")]));
    let answers = |h: &EH| h.fr.sent().iter().filter(|m| m["body"] == "新的做完了").count();
    h.wait("新的那段回覆", |h| answers(h) == 1).await;
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    while let Ok(ev) = h.rx.try_recv() {
        h.core.on_engine_event(ev, now()).await;
    }
    assert_eq!((answers(&h), cx.queues().len()), (1, 3), "不重送、不重回");
}

#[tokio::test]
async fn _1917_codex_兩位同時換班_先好的那位信先送_不用等另一位() {
    let d = tempfile::tempdir().unwrap();
    let (a, b) = ("00000000-0000-7000-8000-00000000ac01", "00000000-0000-7000-8000-00000000ac02");
    let seats = vec![json!({"id": a, "name": "先好的", "updatedAt": 3000}), json!({"id": b, "name": "還在換的", "updatedAt": 2000})];
    let cx = codex_fx(d.path(), seats, &[a, b], true, false, &[("FAKE_CODEX_REPLY", "收到")]);
    let mut h = codex_eh(&cx, &[]).await;
    mail_hold::set(a, true);
    mail_hold::set(b, true);
    h.put_pull(to_agent(1, "先好的", "一")).await;
    h.put_pull(to_agent(2, "還在換的", "二")).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(cx.queues().is_empty());
    mail_hold::set(a, false);
    h.wait("先好的回覆", |h| !h.fr.sent().is_empty()).await;
    assert_eq!(cx.queues().iter().map(|q| q["argv"][2].as_str().unwrap().to_string()).collect::<Vec<_>>(), [a]);
    mail_hold::set(b, false);
    h.wait("另一位回覆", |h| h.fr.sent().len() == 2).await;
}

#[tokio::test]
async fn _1917_codex_信走帳本_換班中扣著的只記領走_這時重開也會再來_送到新的那段才記做完() {
    let d = tempfile::tempdir().unwrap();
    let (old, new) = ("00000000-0000-7000-8000-00000000ad01", "00000000-0000-7000-8000-00000000ad02");
    let cx = codex_fx(d.path(), vec![json!({"id": old, "name": "換班的", "updatedAt": 3000})], &[old], true, false, &[("FAKE_CODEX_REPLY", "接手的回")]);
    let mut h = codex_eh(&cx, &[]).await;
    let seat = "n:T/換班的";
    h.fr.pair(&[(seat, "換班的")]);
    h.core.pull("startup", now()).await;
    mail_hold::set(old, true);
    h.fr.say_to(seat, 1, letter(1, json!({"to_agent": "換班的", "body": "等一下再看"})));
    h.core.pull_mail("bell-mail", now()).await;
    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    while let Ok(ev) = h.rx.try_recv() {
        h.core.on_engine_event(ev, now()).await;
    }
    let claimed = ("claimed".to_string(), 1);
    assert_eq!(steps_in(h.work.path()), [claimed.clone()], "扣著的信不能記成做完");
    assert!(cx.queues().is_empty());

    h.restart().await;
    swap_window(&cx, "換班的", old, new);
    mail_hold::set(old, false);
    h.core.pull("startup", now()).await;
    h.wait("新的那段回覆", |h| !h.fr.sent().is_empty()).await;
    h.core.pull("poll", now()).await;
    assert_eq!(cx.queues().iter().map(|q| q["argv"][2].as_str().unwrap().to_string()).collect::<Vec<_>>(), [new], "只送一次，送進新的那段");
    let steps = steps_in(h.work.path());
    assert_eq!(steps.iter().filter(|s| **s == ("done".to_string(), 1)).count(), 1, "{steps:?}");
}

#[tokio::test]
async fn _1917_codex_換班超過轉交時限_扣著的信不先回逾時_換好才送_只送一次() {
    for (tail, ledger) in [("ae", false), ("af", true)] {
        let d = tempfile::tempdir().unwrap();
        let (old, new) = (format!("00000000-0000-7000-8000-00000000{tail}01"), format!("00000000-0000-7000-8000-00000000{tail}02"));
        let cx = codex_fx(d.path(), vec![json!({"id": old, "name": "換班的", "updatedAt": 3000})], &[old.as_str()], true, false, &[("FAKE_CODEX_REPLY", "接手的回")]);
        let mut h = codex_eh(&cx, &[]).await;
        mail_hold::set(&old, true);
        if ledger {
            h.fr.pair(&[("n:T/換班的", "換班的")]);
            h.core.pull("startup", now()).await;
            h.fr.say_to("n:T/換班的", 1, letter(1, json!({"to_agent": "換班的", "body": "等一下再看"})));
            h.core.pull_mail("bell-mail", now()).await;
        } else {
            h.put_pull(to_agent(1, "換班的", "等一下再看")).await;
        }
        h.wait("信扣著", |h| h.log_text().contains("mail held")).await;
        for minute in 1..=16u64 {
            h.core.tick(now() + minute * 60_000).await;
            h.core.pull("poll", now() + minute * 60_000).await;
        }
        assert!(h.fr.sent().is_empty() && h.fr.acked().is_empty(), "還扣著就先回了：{:?}", h.fr.sent());
        swap_window(&cx, "換班的", &old, &new);
        mail_hold::set(&old, false);
        h.wait("新的那段回覆", |h| !h.fr.sent().is_empty()).await;
        assert_eq!(h.fr.sent().len(), 1);
        assert_eq!(cx.queues().iter().map(|q| q["argv"][2].as_str().unwrap().to_string()).collect::<Vec<_>>(), [new]);
    }
}
