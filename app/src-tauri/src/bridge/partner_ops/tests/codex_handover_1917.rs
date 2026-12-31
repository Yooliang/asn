use super::codex_manage_1917::{opened, Case, Started, NEW, T};
use super::*;
use crate::launch::codex_open::stop::{Stopped, not_working_text};
use crate::launch::codex_open::succeed::Answer;

fn ready(answers: Vec<Answer>) -> Case {
    let c = opened();
    c.set_look("idle");
    *c.desk.answers.lock().unwrap() = answers;
    c
}

fn handoff_files(c: &Case) -> Vec<PathBuf> {
    let root = c.r.handoff.join(HANDOFF_SUBDIR);
    std::fs::read_dir(root).into_iter().flatten().flatten().flat_map(|d| std::fs::read_dir(d.path()).into_iter().flatten().flatten()).map(|f| f.path()).collect()
}

#[test]
fn _1917_codex_換班_用回覆交出交接_存檔_新對話沿用型號和強度_第一句帶著交接() {
    let c = ready(vec![Answer::Waiting, Answer::Done("做到第三步，下一步跑測試".into())]);
    let r = c.run("handover", json!({ "note": "先看單子" }));
    assert_eq!(r.status, "ok", "{}", r.detail);
    let v = r.result.unwrap();
    assert_eq!((&v["session_id"], &v["pid"], &v["model"], &v["handoff_done"]), (&json!(NEW), &json!(4322), &json!("gpt-6-sol"), &json!(true)));

    let asked = c.desk.asked.lock().unwrap().clone();
    assert_eq!(asked, [crate::bridge::partner_ops::handoff_ask::ask_handoff_reply_text(crate::bridge::partner_ops::handoff_ask::Notifier::User, None, None)]);
    let started = c.desk.started.lock().unwrap().clone();
    let Started { name, cwd, model, effort, words } = started[0].clone();
    assert_eq!((started.len(), name.as_str(), model.as_deref(), effort.as_deref()), (1, "小寇", Some("gpt-6-sol"), Some("high")));
    assert_eq!(cwd, c.r.work.to_string_lossy());
    assert!(words.contains("你是『小寇』的下一任") && words.contains("先看單子") && words.contains("做到第三步，下一步跑測試"), "{words}");
    let files = handoff_files(&c);
    assert_eq!(files.len(), 1);
    assert_eq!(std::fs::read_to_string(&files[0]).unwrap(), "做到第三步，下一步跑測試");
    assert_eq!(v["handoff_path"], json!(files[0].to_string_lossy()));

    assert!(c.r.os().terminated.lock().unwrap().contains(&610), "舊的收掉了");
    assert_eq!(*c.desk.held.lock().unwrap(), [true, false], "等交接時的信先留著，換好就放");
    let said = c.desk.said.lock().unwrap().clone();
    assert!(said.len() == 1 && said[0].0 == NEW, "請新的那一位開始");
    assert_eq!(c.ops.take_inherits(), vec![(NEW.parse().unwrap(), c.who.clone())], "新對話還是同一位夥伴");
}

#[test]
fn _1917_codex_換班_這一輪壞了或沒寫東西_舊的留著_並指出可以開新對話() {
    for (answer, want) in [(Answer::Broke("Codex 額度用完了".into()), "Codex 額度用完了。換班沒做成"), (Answer::Done("  ".into()), "沒有交接的內容")] {
        let c = ready(vec![answer]);
        let r = c.run("handover", json!({}));
        assert!(r.status == "failed" && r.detail.contains(want), "{}", r.detail);
        assert!(r.detail.contains("或從選單按「開新對話」"), "{}", r.detail);
        assert_eq!(r.result.unwrap()["next"], "new_chat");
        assert!(c.r.os().terminated.lock().unwrap().is_empty() && c.desk.started.lock().unwrap().is_empty() && handoff_files(&c).is_empty());
        assert_eq!(*c.desk.held.lock().unwrap(), [true, false], "沒換成，信也要放開");
    }
}

#[test]
fn _1917_codex_換班_被按過中斷_視窗被關_等太久_都不關舊的_各講各的原因() {
    let paused = ready(vec![Answer::Paused]).run("handover", json!({}));
    assert!(paused.status == "failed" && paused.detail.contains("被按過中斷") && paused.result.is_none(), "{}", paused.detail);

    let c = ready(vec![]);
    c.desk.closes_while_asked.store(true, Ordering::SeqCst);
    let gone = c.run("handover", json!({}));
    assert!(gone.detail.contains("被關掉了") && gone.detail.contains("先喚醒它"), "{}", gone.detail);

    let c = ready(vec![]);
    let late = c.run("handover", json!({}));
    assert!(late.status == "failed" && late.detail.contains("交接還沒寫完"), "{}", late.detail);
    assert!(c.r.os().terminated.lock().unwrap().is_empty() && c.desk.started.lock().unwrap().is_empty());
}

#[test]
fn _1917_codex_換班_寫交接的時候視窗換成別的程序或被關掉_不關也不換() {
    let moved = ready(vec![Answer::Waiting, Answer::Done("寫好了".into())]);
    let os = moved.r.env.os.clone();
    *moved.r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let mut cmd = os.cmd.lock().unwrap();
        cmd.remove(&610);
        cmd.remove(&611);
        cmd.insert(620, format!(r"C:\npm\codex.exe resume {T}"));
    }));
    let closed = ready(vec![Answer::Done("寫好了".into())]);
    closed.desk.closes_while_asked.store(true, Ordering::SeqCst);
    for c in [moved, closed] {
        let r = c.run("handover", json!({}));
        assert!(r.status == "failed" && r.detail.contains("這個視窗在等待交接期間換了"), "{}", r.detail);
        assert!(c.r.os().terminated.lock().unwrap().is_empty() && c.desk.started.lock().unwrap().is_empty());
        assert_eq!(*c.desk.held.lock().unwrap(), [true, false]);
    }
}

#[test]
fn _1917_codex_換班_動手前就看得出不能換的_什麼都不送() {
    let c = ready(vec![]);
    c.r.env.cfg.lock().unwrap().as_mut().unwrap().profiles.remove("codex");
    assert_eq!(c.run("handover", json!({})).detail, "這台電腦的啟動設定裡沒有可用的 Codex");
    let c = ready(vec![]);
    c.desk.names.lock().unwrap().push(("01a2b5d4-2222-7192-893f-f8e5443265ff".into(), "小寇".into()));
    c.desk.open.lock().unwrap().push("01a2b5d4-2222-7192-893f-f8e5443265ff".into());
    assert_eq!(c.run("handover", json!({})).detail, HANDOVER_SAME_NAME);
    let c = ready(vec![]);
    for pid in [610, 611] {
        c.r.os().cmd.lock().unwrap().remove(&pid);
    }
    assert!(c.run("handover", json!({})).detail.contains("找不到這個 Codex 視窗"));
    assert!(c.desk.asked.lock().unwrap().is_empty());
}

#[test]
fn _1917_codex_換班_舊的關掉了但新的開不起來_照實講() {
    let c = ready(vec![Answer::Done("交接".into())]);
    *c.desk.fails.lock().unwrap() = Some("終端開不起來".into());
    let r = c.run("handover", json!({}));
    assert!(r.status == "failed" && r.detail.contains("原視窗已關閉，但新的開不起來：終端開不起來"), "{}", r.detail);

    let c = ready(vec![Answer::Done("交接".into())]);
    c.desk.never_shows.store(true, Ordering::SeqCst);
    let r = c.run("handover", json!({}));
    assert!(r.status == "unconfirmed" && r.detail.contains("一直沒看到它接上"), "{}", r.detail);
    assert!(c.desk.said.lock().unwrap().is_empty());
}

#[test]
fn _1917_codex_開新對話_不問交接_直接換一段() {
    let c = ready(vec![]);
    let op = mk_op("new_chat", json!({ "name": "小寇", "partner_id": c.who.to_string(), "note": "從頭來" }));
    let partner = c.ops.directory_entry(&c.who.to_string()).unwrap().0;
    let r = c.ops.execute_codex_partner(&Op { session_id: T.into(), ..op }, &partner);
    assert_eq!(r.status, "ok", "{}", r.detail);
    assert!(c.desk.asked.lock().unwrap().is_empty() && handoff_files(&c).is_empty());
    let words = c.desk.started.lock().unwrap()[0].words.clone();
    assert!(words.contains("沒有留下交接") && !words.contains("從頭來"), "{words}");
    assert_eq!(*c.desk.said.lock().unwrap(), [(NEW.to_string(), "使用者交代：從頭來".to_string())], "開頭只講使用者交代的，不叫它接著做舊的");
    assert_eq!(*c.desk.held.lock().unwrap(), [true, false]);
}

#[test]
fn _1917_codex_開新對話沒有交代_不催它接著做舊的() {
    let c = ready(vec![]);
    let op = mk_op("new_chat", json!({ "name": "小寇", "partner_id": c.who.to_string() }));
    let partner = c.ops.directory_entry(&c.who.to_string()).unwrap().0;
    let r = c.ops.execute_codex_partner(&Op { session_id: T.into(), ..op }, &partner);
    assert_eq!(r.status, "ok", "{}", r.detail);
    assert!(c.desk.said.lock().unwrap().is_empty() && c.desk.started.lock().unwrap().len() == 1);
}

#[test]
fn _1917_codex_叫停_三種結果_把視窗的程序交給停的那一步() {
    let c = opened();
    let stop = |got: Result<Stopped, String>| {
        *c.desk.stop.lock().unwrap() = Some(got);
        let partner = c.ops.directory_entry(&c.who.to_string()).unwrap().0;
        c.ops.execute_codex_partner(&Op { session_id: T.into(), ..mk_op("interrupt", json!({ "name": "小寇", "partner_id": c.who.to_string() })) }, &partner)
    };
    let ok = stop(Ok(Stopped::MailGoesOn));
    assert_eq!((ok.status, ok.detail.as_str()), ("ok", "停下來了，對話還在"));
    let waits = stop(Ok(Stopped::MailWaits));
    assert!(waits.status == "ok" && waits.detail.contains("要等有人在它的視窗送出一句話"), "{}", waits.detail);
    let idle = stop(Err(not_working_text().into()));
    assert_eq!((idle.status, idle.detail.as_str()), ("failed", not_working_text()));
    assert_eq!(*c.desk.stops.lock().unwrap(), [Some(610), Some(610), Some(610)]);
    assert!(c.r.os().terminated.lock().unwrap().is_empty(), "視窗和對話都留著");
}

#[test]
fn _1917_codex_開新對話做到一半壞掉_先留著的信照樣放開() {
    let c = ready(vec![]);
    c.desk.blows_up.store(true, Ordering::SeqCst);
    let op = mk_op("new_chat", json!({ "name": "小寇", "partner_id": c.who.to_string() }));
    let partner = c.ops.directory_entry(&c.who.to_string()).unwrap().0;
    let op = Op { session_id: T.into(), ..op };
    assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| c.ops.execute_codex_partner(&op, &partner))).is_err());
    assert_eq!(*c.desk.held.lock().unwrap(), [true, false]);
}
