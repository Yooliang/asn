use super::super::owner_submit_it::{book as typed_book, count, notices, own, pending as not_back_yet, plugin_says, put_status, ready_with, submitter, Calls, A, MIN, SID};
use super::*;
use crate::bridge::partner_ops::SubmitOutcome;

pub(super) const NEW: &str = "asn@0.3.26";
const GONE: u64 = 15_000;

pub(super) async fn window(state: &str) -> H {
    let h = ready_with(state, NEW).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h
}

pub(super) fn turn(h: &H, state: &str, id: &str, at: u64) {
    put_status(h, json!({ "state": state, "plugin": NEW, "turnId": id, "at": at }));
}

pub(super) fn answers(h: &H, calls: &Calls, state: &str, at: u64, ok: bool, detail: &str) {
    let ask = calls.lock().unwrap().last().unwrap().1.clone();
    put_status(h, json!({ "state": state, "plugin": NEW, "turnId": "t9", "at": at, "control": { "id": ask, "ok": ok, "detail": detail } }));
}

pub(super) async fn typed_one(state: &str, outcome: SubmitOutcome) -> (H, Calls) {
    let mut h = window(state).await;
    let calls = submitter(&mut h, vec![outcome]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, own_letter(1));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    (h, calls)
}

pub(super) fn own_letter(n: u32) -> Value {
    let mut l = letter(n, json!({}));
    for (k, v) in own(n, A, true).as_object().unwrap() {
        l[k] = v.clone();
    }
    l
}

pub(super) fn steps(h: &H) -> Vec<String> {
    h.events().into_iter().map(|(e, _)| e).collect()
}

pub(super) fn acked(h: &H) -> Value {
    h.state()["seats"][HER]["cursor"]["acked_seq"].clone()
}

#[tokio::test]
async fn _5162_直接打進視窗_送進對話只推已讀_那一輪做完處理書籤才前進() {
    let (mut h, calls) = typed_one("idle", SubmitOutcome::Resolved).await;
    assert_eq!((count(&calls), h.said().len()), (1, 0));
    assert_eq!(steps(&h), ["claimed", "injected"]);
    assert_eq!((h.fr.seat(HER).read, h.fr.seat(HER).done.len(), acked(&h)), (1, 0, json!(0)), "交給外掛不算做完");
    h.core.tick(T0 + 5_000).await;
    turn(&h, "busy", "t2", T0 + 6_000);
    h.core.tick(T0 + 3 * MIN).await;
    h.core.pull("poll", T0 + 3 * MIN + 1).await;
    turn(&h, "idle", "t2", T0 + 4 * MIN);
    h.core.tick(T0 + 4 * MIN + 1_000).await;
    assert_eq!((acked(&h), h.fr.acked().len()), (json!(0), 0), "剛停下來先不算");
    h.core.tick(T0 + 4 * MIN + 6_000).await;
    assert_eq!(steps(&h), ["claimed", "injected", "done"]);
    assert_eq!((acked(&h), h.fr.seat(HER).done), (json!(1), vec![1]));
    h.core.pull("poll", T0 + 5 * MIN).await;
    assert_eq!((count(&calls), h.said().len(), h.fr.st.lock().unwrap().ack_calls), (1, 0, 0), "只送一次，也不走舊的確認");
}

#[tokio::test]
async fn _5162_忙碌時打進去_同一輪做完才算_做很久也不會被當成逾時() {
    let (mut h, calls) = typed_one("busy", SubmitOutcome::Resolved).await;
    for i in 1..=10 {
        turn(&h, "busy", "t1", T0 + i * 5 * MIN);
        h.core.tick(T0 + i * 5 * MIN).await;
        h.core.pull("poll", T0 + i * 5 * MIN + 1).await;
    }
    assert_eq!((count(&calls), acked(&h)), (1, json!(0)));
    let ledger = crate::ledger_files::Ledger::at(&h.work.path().join("ledger-home"));
    let other = crate::ledger_hand::ledger_take(&ledger, &json!({ "room": ROOM }), HER, 1, "someone", (T0 + 51 * MIN) as i64);
    assert_eq!(other["error"], "taken", "一直續期");
    turn(&h, "idle", "t1", T0 + 52 * MIN);
    h.core.tick(T0 + 53 * MIN).await;
    assert_eq!(acked(&h), 1);
}

#[tokio::test]
async fn _5162_做到一半收發室重開_不再打一次_那一輪做完才算() {
    let (h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    turn(&h, "busy", "t2", T0 + 6_000);
    std::fs::remove_file(h.work.path().join("pending.json")).unwrap();
    let mut h = h.reopened(T0 + MIN).await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", T0 + MIN).await;
    h.core.tick(T0 + MIN + 5_000).await;
    assert_eq!((count(&calls), h.said().len(), acked(&h)), (0, 0, json!(0)), "重開不當成做完，也不再送一次");
    turn(&h, "idle", "t2", T0 + 2 * MIN);
    let mut h = h.reopened(T0 + 3 * MIN).await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", T0 + 3 * MIN).await;
    h.core.tick(T0 + 3 * MIN + 1).await;
    assert_eq!((count(&calls), h.said().len(), acked(&h)), (0, 0, json!(1)), "沒開著的時候做完的，補記");
}

#[tokio::test]
async fn _5162_視窗做到一半當掉_接回來後重給一次_重給的做完只記一次() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    turn(&h, "busy", "t2", T0 + 6_000);
    h.core.tick(T0 + 7_000).await;
    std::fs::write(h.sessions.path().join("5000.json"), json!({"pid": 5001, "sessionId": SID, "name": "T-乙", "cwd": "D:\\x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 100}).to_string()).unwrap();
    std::fs::rename(h.sessions.path().join("5000.json"), h.sessions.path().join("5001.json")).unwrap();
    turn(&h, "idle", "", T0 + MIN);
    h.core.refresh_roster(T0 + MIN).await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.tick(T0 + MIN).await;
    assert_eq!(steps(&h), ["claimed", "injected", "failed"]);
    assert!(h.core.retry_due(T0 + MIN), "馬上再拉一次");
    h.core.pull("retry", T0 + MIN + 1).await;
    assert_eq!((count(&calls), acked(&h)), (1, json!(0)));
    turn(&h, "idle", "t9", T0 + 2 * MIN);
    h.core.tick(T0 + 3 * MIN).await;
    assert_eq!(steps(&h), ["claimed", "injected", "failed", "claimed", "injected", "done"]);
    assert_eq!((count(&calls), h.fr.seat(HER).done), (1, vec![1]));
    assert!(notices(&h).is_empty());
}

#[tokio::test]
async fn _5162_視窗做到一半當掉_還沒接回來時信先留著_跟寄件人說一次_不說找不到_一直沒回來才照舊說沒送到() {
    for back in [true, false] {
        let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
        turn(&h, "busy", "t2", T0 + 6_000);
        h.core.tick(T0 + 7_000).await;
        std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
        put_session(h.sessions.path(), 5002, "T-丙", "idle", 100);
        h.core.refresh_roster(T0 + MIN).await;
        h.core.tick(T0 + MIN).await;
        h.core.tick(T0 + MIN + GONE).await;
        for i in 1..=20 {
            h.core.pull("poll", T0 + MIN + GONE + i * 15_000).await;
        }
        let said = notices(&h);
        assert_eq!((said.len(), acked(&h)), (1, json!(0)), "{said:?}");
        assert!(said[0].contains("處理到一半視窗關了；這封先留著") && !said[0].contains("找不到"), "{said:?}");
        if back {
            std::fs::write(h.sessions.path().join("5001.json"), json!({"pid": 5001, "sessionId": SID, "name": "T-乙", "cwd": "D:\\x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 100}).to_string()).unwrap();
            turn(&h, "idle", "", T0 + 10 * MIN);
            h.core.refresh_roster(T0 + 10 * MIN).await;
            let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
            h.core.pull("poll", T0 + 10 * MIN + 1).await;
            assert_eq!((count(&calls), notices(&h).len(), steps(&h).last().unwrap().as_str()), (1, 1, "injected"));
        } else {
            h.core.pull("poll", T0 + 13 * 60 * MIN).await;
            let said = notices(&h);
            assert!(said.len() == 2 && said[1].contains("「T-乙」12 小時都沒有開，先留著的這一則沒有送到"), "{said:?}");
            assert_eq!(acked(&h), 1);
        }
    }
}

#[tokio::test]
async fn _5162_外掛事後說沒送進去_改由收發室轉交_不叫他重寄() {
    let (mut h, calls) = typed_one("busy", not_back_yet()).await;
    assert_eq!(steps(&h), ["claimed"], "還沒回報就只記領走");
    answers(&h, &calls, "busy", T0 + 4_000, false, "submit ms=3 wait=false asUser=true next=drop reason=別的指令");
    h.core.tick(T0 + 5_000).await;
    h.core.pull("retry", T0 + 5_001).await;
    assert_eq!((count(&calls), h.said().len(), notices(&h).len()), (1, 1, 0));
    assert!(h.said()[0].contains("內文-1"));
    worker_ok(&mut h.core, &uid(1), T0 + 6_000).await;
    assert_eq!(acked(&h), 1);
}

#[tokio::test]
async fn _9005_外掛事後說沒送進去_改由收發室轉交的那份也帶守則() {
    let mut h = window("busy").await;
    let status = |control: Value| json!({ "state": "busy", "plugin": NEW, "turnId": "t9", "at": T0 + 4_000, "mailFormat": 2, "control": control });
    put_status(&h, status(Value::Null));
    let calls = submitter(&mut h, vec![not_back_yet()]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, own_letter(1));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    let (ask, first) = calls.lock().unwrap().last().map(|c| (c.1.clone(), c.3.clone())).unwrap();
    put_status(&h, status(json!({ "id": ask, "ok": false, "detail": "submit ms=3 wait=false asUser=true next=drop reason=別的指令" })));
    h.core.tick(T0 + 5_000).await;
    h.core.pull("retry", T0 + 5_001).await;
    assert_eq!((count(&calls), h.said().len()), (1, 1));
    for text in [&first, &h.said()[0]] {
        assert!(text.contains("[ASN_RULES]") && text.contains("信裡不要貼密碼、金鑰或一次性代碼。"), "{text}");
    }
}

#[tokio::test]
async fn _5162_還沒回報就重開_重開後照樣核對_送到了才算進去() {
    let (h, asked) = typed_one("busy", not_back_yet()).await;
    let mut h = h.reopened(T0 + 2_000).await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", T0 + 2_000).await;
    answers(&h, &asked, "busy", T0 + 4_000, true, "submit ms=4085 wait=false asUser=true next=resolved");
    h.core.tick(T0 + 5_000).await;
    assert_eq!(steps(&h), ["claimed", "injected"]);
    plugin_says(&h, "idle", T0 + MIN, None);
    h.core.tick(T0 + 2 * MIN).await;
    assert_eq!((acked(&h), count(&calls), h.said().len(), notices(&h).len()), (json!(1), 0, 0, 0));
}

#[tokio::test]
async fn _5162_一直看不出有沒有送成_跟寄件人說一次就結案_不再送() {
    let (mut h, calls) = typed_one("busy", not_back_yet()).await;
    plugin_says(&h, "idle", T0 + 21 * MIN, None);
    h.core.tick(T0 + 21 * MIN).await;
    h.core.tick(T0 + 22 * MIN).await;
    h.core.pull("poll", T0 + 23 * MIN).await;
    assert_eq!((notices(&h).len(), count(&calls), h.said().len(), acked(&h)), (1, 1, 0, json!(1)));
    assert!(typed_book(&h).contains("\"told\""));
}

#[tokio::test]
async fn _5162_開關關回去_正在等輪末的那封照舊確認_不留在半路() {
    let (mut h, calls) = typed_one("busy", SubmitOutcome::Resolved).await;
    h.fr.st.lock().unwrap().dm.on = false;
    h.fr.put(own_letter(1));
    h.core.pull("poll", T0 + 3_000).await;
    assert_eq!((h.fr.acked(), count(&calls), h.said().len()), (vec![uid(1)], 1, 0));
}

#[tokio::test]
async fn _5162_開關關著_記在本機的那一筆和以前一模一樣() {
    let mut h = ready_with("idle", NEW).await;
    submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.fr.put(own(1, A, true));
    h.core.pull("test", T0).await;
    assert_eq!(serde_json::from_str::<Value>(&typed_book(&h)).unwrap(), json!({ (uid(1)): { "state": "sent", "at": T0 } }));
    assert_eq!(h.fr.acked(), [uid(1)]);
    let waiting = std::fs::read_to_string(h.work.path().join("pending.json")).unwrap();
    assert!(!waiting.contains("letter") && !waiting.contains("chased"));
}

#[tokio::test]
async fn _5162_做到一半當掉_可是已經回過那封了_不再給一次() {
    for (replied, want) in [(true, vec!["claimed", "injected", "replied", "done"]), (false, vec!["claimed", "injected", "failed"])] {
        let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
        turn(&h, "busy", "t2", T0 + 6_000);
        if replied {
            h.answered_directly(1);
        }
        std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
        put_session(h.sessions.path(), 5001, "T-丙", "idle", 100);
        h.core.refresh_roster(T0 + MIN).await;
        h.core.tick(T0 + MIN).await;
        assert_eq!(steps(&h)[..], want[..2], "{replied}：剛不見先不算");
        h.core.tick(T0 + MIN + GONE).await;
        assert_eq!(steps(&h), want, "{replied}");
    }
}

async fn closes_halfway(h: &mut H, now: u64) {
    std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
    put_session(h.sessions.path(), 5002, "T-丙", "idle", 100);
    h.core.refresh_roster(now).await;
    h.core.tick(now).await;
    h.core.tick(now + GONE).await;
    h.core.pull("poll", now + GONE + 1).await;
}

#[tokio::test]
async fn _5162_名單少讀到一輪又回來_不當成當掉_不再打一次() {
    let (mut h, calls) = typed_one("idle", SubmitOutcome::Resolved).await;
    turn(&h, "busy", "t2", T0 + 6_000);
    let file = h.sessions.path().join("5000.json");
    let whole = std::fs::read_to_string(&file).unwrap();
    for round in 1..=3 {
        let at = T0 + round * MIN;
        std::fs::write(&file, &whole[..20]).unwrap();
        h.core.refresh_roster(at).await;
        h.core.tick(at).await;
        h.core.tick(at + GONE - 1).await;
        std::fs::write(&file, &whole).unwrap();
        h.core.refresh_roster(at + GONE).await;
        h.core.tick(at + GONE).await;
        h.core.pull("poll", at + GONE + 1).await;
    }
    assert_eq!(steps(&h), ["claimed", "injected"]);
    assert_eq!((count(&calls), h.said().len(), notices(&h).len()), (1, 0, 0));
}

#[tokio::test]
async fn _5162_沒開收發室時做完又關窗_隔很久才開_算做完不重給() {
    let (h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    put_status(&h, json!({ "state": "idle", "plugin": NEW, "turnId": "t2", "detail": "已結束", "at": T0 + MIN }));
    std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
    put_session(h.sessions.path(), 5002, "T-丙", "idle", 100);
    let mut h = h.reopened(T0 + 60 * MIN).await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", T0 + 60 * MIN).await;
    for at in [1, 5_000, 20_000, 40_000] {
        h.core.tick(T0 + 60 * MIN + at).await;
    }
    assert!(!steps(&h).contains(&"failed".to_string()) && steps(&h).last().unwrap() == "done", "{:?}", steps(&h));
    assert_eq!((acked(&h), count(&calls), h.said().len()), (json!(1), 0, 0));
    h.core.refresh_roster(T0 + 61 * MIN).await;
    assert!(!h.core.cfg.status_dir.join(format!("{SID}.json")).exists(), "結案後照舊清掉");
}

#[tokio::test]
async fn _5162_做完了可是本機帳本寫不進去_舊的確認只送一次_寫得進去再補記() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    turn(&h, "idle", "t2", T0 + 6_000);
    let file = h.ledger().join("rooms").join(format!("{ROOM}.state.json"));
    let whole = std::fs::read(&file).unwrap();
    std::fs::write(&file, "{").unwrap();
    for i in 0..10 {
        h.core.tick(T0 + 12_000 + i * 5_000).await;
    }
    assert_eq!(h.fr.st.lock().unwrap().ack_calls, 1);
    std::fs::write(&file, whole).unwrap();
    h.core.tick(T0 + 70_000).await;
    assert_eq!((steps(&h).last().unwrap().as_str(), h.fr.st.lock().unwrap().ack_calls), ("done", 1));
}

#[tokio::test]
async fn _5162_做了十三小時才當掉_從當掉那時起再等_不說它沒開() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    turn(&h, "busy", "t2", T0 + 6_000);
    for i in 1..=13 * 12 {
        h.core.tick(T0 + i * 5 * MIN).await;
    }
    closes_halfway(&mut h, T0 + 13 * 60 * MIN + MIN).await;
    let said = notices(&h);
    assert!(said.len() == 1 && said[0].contains("處理到一半視窗關了；這封先留著"), "{said:?}");
    assert_eq!(acked(&h), 0);
}

#[tokio::test]
async fn _5162_做到一半被封存的不說會等它回來() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    turn(&h, "busy", "t2", T0 + 6_000);
    let id = h.core.directory_handle().list().into_iter().find(|p| p.display.to_string() == "T-乙").unwrap().id;
    h.core.test_set_known_archived(&[id]);
    closes_halfway(&mut h, T0 + MIN).await;
    let said = notices(&h);
    assert!(said.len() == 1 && !said[0].contains("先留著"), "{said:?}");
    assert_eq!(acked(&h), 1);
}

#[tokio::test]
async fn _5162_同一輪做很久_中間關了好幾次收發室_一直算同一次領取() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    turn(&h, "busy", "t2", T0 + 6_000);
    for i in 1..=5 {
        h = h.reopened(T0 + i * 60 * MIN).await;
        h.core.pull("startup", T0 + i * 60 * MIN).await;
        h.core.tick(T0 + i * 60 * MIN + 1).await;
    }
    assert!(steps(&h).iter().all(|e| e == "claimed" || e == "injected"), "{:?}", steps(&h));
    turn(&h, "idle", "t2", T0 + 301 * MIN);
    h.core.tick(T0 + 302 * MIN).await;
    assert_eq!((acked(&h), notices(&h).len(), h.said().len()), (json!(1), 0, 0));
}

fn stops(h: &H, id: &str, detail: &str, at: u64) {
    put_status(h, json!({ "state": "idle", "plugin": NEW, "turnId": id, "detail": detail, "at": at }));
}

#[tokio::test]
async fn _5162_那一輪出錯_信不算做完_隔一分鐘再給一次_重給的做完才算() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    turn(&h, "busy", "t2", T0 + 6_000);
    stops(&h, "t2", "出錯", T0 + MIN);
    h.core.tick(T0 + MIN + 6_000).await;
    assert_eq!((steps(&h), acked(&h)), (vec!["claimed".into(), "injected".into(), "failed".into()], json!(0)));
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("retry", T0 + MIN + 7_000).await;
    assert_eq!(count(&calls), 0, "剛出錯就馬上再給，多半又是同一個錯");
    h.core.pull("poll", T0 + 2 * MIN + 7_000).await;
    assert_eq!(count(&calls), 1);
    stops(&h, "t3", "", T0 + 3 * MIN);
    h.core.tick(T0 + 3 * MIN + 6_000).await;
    assert_eq!((acked(&h), h.fr.seat(HER).done), (json!(1), vec![1]));
    assert!(notices(&h).is_empty(), "{:?}", notices(&h));
}

#[tokio::test]
async fn _5162_出錯再給同一個視窗_是新的一次交辦_不把上一次的回報當成這一次的() {
    let (mut h, first) = typed_one("idle", SubmitOutcome::Resolved).await;
    let ask = |calls: &Calls| calls.lock().unwrap()[0].1.clone();
    let errs = |h: &H, id: &str, at: u64| put_status(h, json!({ "state": "idle", "plugin": NEW, "turnId": id, "at": at, "detail": "出錯", "control": { "id": ask(&first), "ok": true, "detail": "" } }));
    errs(&h, "t2", T0 + MIN);
    h.core.tick(T0 + MIN + 6_000).await;
    let again = submitter(&mut h, vec![not_back_yet()]);
    h.core.pull("poll", T0 + 2 * MIN + 7_000).await;
    assert_ne!(ask(&first), ask(&again), "外掛看過的交辦編號不會再做一次");
    assert!(ask(&again).starts_with(&uid(1)));
    h.core.tick(T0 + 2 * MIN + 8_000).await;
    assert_eq!(steps(&h), ["claimed", "injected", "failed", "claimed"], "狀態檔上留著的是上一次的回報");
    answers(&h, &again, "busy", T0 + 2 * MIN + 9_000, true, "");
    h.core.tick(T0 + 2 * MIN + 10_000).await;
    assert_eq!(steps(&h).last().unwrap(), "injected");
}

#[tokio::test]
async fn _5162_四次都出錯_跟寄件人說一次_不再給() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    let calls = submitter(&mut h, (0..5).map(|_| SubmitOutcome::Resolved).collect());
    for i in 1..=8 {
        let at = T0 + i * 20 * MIN;
        stops(&h, &format!("e{i}"), "出錯", at);
        h.core.tick(at + 6_000).await;
        h.core.pull("poll", at + 10 * MIN).await;
    }
    assert_eq!((count(&calls), steps(&h).iter().filter(|e| *e == "failed").count()), (3, 4));
    assert_eq!((notices(&h).len(), acked(&h)), (1, json!(1)), "{:?}", notices(&h));
}

#[tokio::test]
async fn _5162_本人按停的算做完_出錯以前已經回過的也算() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    stops(&h, "t2", "中斷", T0 + MIN);
    h.core.tick(T0 + MIN + 6_000).await;
    assert_eq!(acked(&h), 1);

    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    h.answered_directly(1);
    stops(&h, "t2", "出錯", T0 + MIN);
    h.core.tick(T0 + MIN + 6_000).await;
    assert_eq!(acked(&h), 1);
}

#[tokio::test]
async fn _5162_回信寄出後那一輪馬上出錯_只有帳本記了回過_不再給一次() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    h.answered_in_ledger(HER, 1, T0 + MIN - 1);
    stops(&h, "t2", "出錯", T0 + MIN);
    h.core.tick(T0 + MIN + 6_000).await;
    assert_eq!(acked(&h), 1);
    assert!(!steps(&h).contains(&"failed".to_string()), "{:?}", steps(&h));
}

#[tokio::test]
async fn _8809_時間往回調_做到一半視窗關了的信照樣十二小時退回() {
    const H8: u64 = 8 * 60 * MIN;
    let mut h = window("idle").await;
    let _calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", T0 + 1).await;
    let mut sent = own_letter(1);
    sent["created_at"] = json!(crate::quota_core::iso_secs((T0 - H8) as i64));
    h.fr.say(1, sent);
    h.core.pull_mail("bell-mail", T0 + 2).await;
    turn(&h, "busy", "t2", T0 + 6_000);
    h.core.tick(T0 + 7_000).await;
    std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
    put_session(h.sessions.path(), 5002, "T-丙", "idle", 100);
    h.core.refresh_roster(T0 + MIN).await;
    h.core.tick(T0 + MIN).await;
    h.core.tick(T0 + MIN + GONE).await;
    h.core.pull("poll", T0 + 2 * MIN).await;
    assert_eq!(acked(&h), json!(0));
    h.core.clock_back(H8, T0 - H8 + 3 * MIN);
    h.core.pull("poll", T0 - H8 + 11 * 60 * MIN).await;
    assert_eq!(acked(&h), json!(0));
    h.core.pull("poll", T0 - H8 + 13 * 60 * MIN).await;
    assert_eq!(acked(&h), json!(1));
}
