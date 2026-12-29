use super::super::owner_submit_it::{count, notices, pending as not_back_yet, plugin_says, put_status, submitter, uid_step, MIN};
use super::typed::{acked, answers, own_letter, steps, turn, typed_one, window, NEW};
use super::*;
use crate::bridge::partner_ops::SubmitOutcome;

fn says(h: &H, state: &str, id: &str, at: u64, step: &str) {
    put_status(h, json!({ "state": state, "plugin": NEW, "turnId": id, "at": at, "letters": uid_step(1, step) }));
}

#[tokio::test]
async fn _5162_外掛說還沒做完_畫面停下來也不算_說做完馬上算() {
    let (mut h, calls) = typed_one("idle", SubmitOutcome::Resolved).await;
    says(&h, "idle", "t2", T0 + MIN, "in");
    h.core.tick(T0 + 2 * MIN).await;
    h.core.tick(T0 + 5 * MIN).await;
    assert_eq!(acked(&h), json!(0), "等他把信回掉的那一輪");
    says(&h, "idle", "t3", T0 + 5 * MIN, "over");
    h.core.tick(T0 + 5 * MIN + 1).await;
    assert_eq!((acked(&h), count(&calls)), (json!(1), 1));
}

#[tokio::test]
async fn _5162_外掛一直沒說做完_閒下來滿五分鐘還是結案_中間又忙就重算() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    says(&h, "idle", "t2", T0 + MIN, "in");
    h.core.tick(T0 + 2 * MIN).await;
    says(&h, "busy", "t3", T0 + 4 * MIN, "in");
    h.core.tick(T0 + 4 * MIN).await;
    says(&h, "idle", "t3", T0 + 5 * MIN, "in");
    h.core.tick(T0 + 6 * MIN).await;
    h.core.tick(T0 + 10 * MIN).await;
    assert_eq!(acked(&h), json!(0));
    h.core.tick(T0 + 11 * MIN).await;
    assert_eq!(acked(&h), json!(1));
}

#[tokio::test]
async fn _5162_送出的回報被下一筆蓋掉_看逐封那一欄就知道進去了_不跟本人說不確定() {
    let (mut h, calls) = typed_one("busy", not_back_yet()).await;
    says(&h, "busy", "t2", T0 + 4_000, "in");
    h.core.tick(T0 + 5_000).await;
    assert_eq!(steps(&h), ["claimed", "injected"]);
    says(&h, "idle", "t2", T0 + 40 * MIN, "over");
    h.core.tick(T0 + 40 * MIN).await;
    assert_eq!((acked(&h), count(&calls), notices(&h).len()), (json!(1), 1, 0));
}

#[tokio::test]
async fn _5162_交給外掛那一刻收發室當掉_重開看到外掛說進去了_不說不確定_等它做完() {
    let mut h = window("idle").await;
    h.core.pull("startup", T0).await;
    std::fs::write(h.work.path().join("typed-mails.json"), json!({ (uid(1)): { "state": "typing", "at": T0 } }).to_string()).unwrap();
    says(&h, "busy", "t2", T0, "in");
    h.fr.say(1, own_letter(1));
    let mut h = h.reopened(T0 + 1).await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", T0 + 1).await;
    h.core.tick(T0 + 5_000).await;
    assert_eq!((count(&calls), h.said().len(), notices(&h).len(), acked(&h)), (0, 0, 0, json!(0)));
    assert_eq!(steps(&h), ["claimed", "injected"]);
    says(&h, "idle", "t2", T0 + MIN, "over");
    h.core.tick(T0 + MIN).await;
    assert_eq!((acked(&h), count(&calls)), (json!(1), 0));
}

#[tokio::test]
async fn _5162_收發室沒開著時做完_視窗又重開過_照外掛留下來的算_不重給() {
    let (h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    says(&h, "idle", "", T0 + MIN, "over");
    let mut h = h.reopened(T0 + 2 * MIN).await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", T0 + 2 * MIN).await;
    h.core.tick(T0 + 2 * MIN + 1).await;
    assert_eq!((acked(&h), count(&calls), h.said().len()), (json!(1), 0, 0));
}

#[tokio::test]
async fn _5162_外掛自己重新載入過_同一個視窗還在_不當成被切斷() {
    let (mut h, calls) = typed_one("busy", SubmitOutcome::Resolved).await;
    says(&h, "idle", "", T0 + MIN, "lost");
    h.core.tick(T0 + 2 * MIN).await;
    h.core.pull("poll", T0 + 2 * MIN + 1).await;
    assert_eq!((acked(&h), count(&calls)), (json!(1), 1));
}

fn errs(h: &H, id: &str, at: u64, fail_at: u64) {
    put_status(h, json!({ "state": "idle", "plugin": NEW, "turnId": id, "at": at, "detail": "出錯", "letters": [{ "id": uid(1), "step": "fail", "at": fail_at }] }));
}

#[tokio::test]
async fn _5162_外掛說那一輪出錯_隔一分鐘再給_舊的那筆不算第二次_再出錯才又算一次() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    errs(&h, "t2", T0 + MIN, T0 + MIN);
    h.core.tick(T0 + MIN + 1).await;
    assert_eq!((steps(&h), acked(&h)), (vec!["claimed".into(), "injected".into(), "failed".into()], json!(0)));
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("poll", T0 + 2 * MIN + 1_000).await;
    h.core.tick(T0 + 2 * MIN + 3_000).await;
    let failed = |h: &H| steps(h).iter().filter(|e| *e == "failed").count();
    assert_eq!((count(&calls), failed(&h)), (1, 1), "狀態檔還留著上一次出錯的那一筆");
    let mut h = h.reopened(T0 + 2 * MIN + 4_000).await;
    h.core.pull("startup", T0 + 2 * MIN + 4_000).await;
    h.core.tick(T0 + 2 * MIN + 5_000).await;
    assert_eq!(failed(&h), 1, "收發室重開過也認得是舊的那一筆");
    errs(&h, "t3", T0 + 3 * MIN, T0 + 3 * MIN);
    h.core.tick(T0 + 3 * MIN + 1).await;
    assert_eq!((failed(&h), acked(&h)), (2, json!(0)));
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("poll", T0 + 6 * MIN).await;
    says(&h, "idle", "t4", T0 + 7 * MIN, "over");
    h.core.tick(T0 + 7 * MIN).await;
    assert_eq!((count(&calls), acked(&h), notices(&h).len()), (1, json!(1), 0));
}

#[tokio::test]
async fn _5162_交給外掛那一刻收發室當掉_重開看到外掛說出錯_不說不確定_照樣再給() {
    let mut h = window("idle").await;
    h.core.pull("startup", T0).await;
    std::fs::write(h.work.path().join("typed-mails.json"), json!({ (uid(1)): { "state": "typing", "at": T0 } }).to_string()).unwrap();
    errs(&h, "t2", T0 + 500, T0 + 500);
    h.fr.say(1, own_letter(1));
    let mut h = h.reopened(T0 + 1_000).await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", T0 + 1_000).await;
    h.core.tick(T0 + 5_000).await;
    assert_eq!((notices(&h).len(), steps(&h).last().cloned()), (0, Some("failed".into())));
    h.core.pull("poll", T0 + 2 * MIN).await;
    assert_eq!((count(&calls), acked(&h)), (1, json!(0)));
}

#[tokio::test]
async fn _5162_送出的回報被蓋掉_那一輪又出錯_再給的那次照等_不跟本人說不確定() {
    let (mut h, _) = typed_one("busy", not_back_yet()).await;
    says(&h, "busy", "t2", T0 + 4_000, "in");
    h.core.pull("poll", T0 + 4_500).await;
    errs(&h, "t2", T0 + 5_000, T0 + 5_000);
    h.core.tick(T0 + 5_001).await;
    let again = submitter(&mut h, vec![not_back_yet()]);
    h.core.pull("poll", T0 + 2 * MIN).await;
    assert_eq!(count(&again), 1);
    errs(&h, "t2", T0 + 2 * MIN + 1, T0 + 5_000);
    h.core.tick(T0 + 6 * MIN).await;
    assert_eq!((notices(&h).len(), steps(&h).iter().filter(|e| *e == "failed").count()), (0, 1));
    answers(&h, &again, "busy", T0 + 6 * MIN + 1, true, "");
    h.core.tick(T0 + 6 * MIN + 2).await;
    assert_eq!(steps(&h).last().unwrap(), "injected");
}

#[tokio::test]
async fn _5162_別的輪出錯_這封還在等他回_先等五分鐘才交回去() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    put_status(&h, json!({ "state": "idle", "plugin": NEW, "turnId": "t2", "at": T0 + MIN, "detail": "出錯", "letters": uid_step(1, "in") }));
    h.core.tick(T0 + 2 * MIN).await;
    assert_eq!(steps(&h), ["claimed", "injected"]);
    h.core.tick(T0 + 7 * MIN).await;
    assert_eq!((steps(&h).last().cloned(), acked(&h)), (Some("failed".into()), json!(0)));
}

#[tokio::test]
async fn _5162_外掛說出錯_已經回過的照樣算做完() {
    for replied in [false, true] {
        let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
        if replied {
            h.answered_directly(1);
        }
        errs(&h, "t2", T0 + MIN, T0 + MIN);
        h.core.tick(T0 + MIN + 1).await;
        assert_eq!(acked(&h), json!(u8::from(replied)), "{replied}");
    }
}

#[tokio::test]
async fn _5162_舊外掛沒有逐封回報_照畫面停下來判斷() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    plugin_says(&h, "idle", T0 + MIN, None);
    h.core.tick(T0 + 2 * MIN).await;
    assert_eq!(acked(&h), json!(1));
}

#[tokio::test]
async fn _5162_上一次當掉留下的_不知道做完沒_不當成這一次已經送進去() {
    let mut h = window("idle").await;
    h.core.pull("startup", T0).await;
    says(&h, "idle", "", T0, "lost");
    let calls = submitter(&mut h, vec![not_back_yet()]);
    h.fr.say(1, own_letter(1));
    h.core.pull_mail("bell-mail", T0 + 1).await;
    h.core.tick(T0 + 5_000).await;
    assert_eq!((steps(&h), count(&calls)), (vec!["claimed".to_string()], 1), "外掛還沒說送進去");
    let ask = calls.lock().unwrap()[0].1.clone();
    put_status(&h, json!({ "state": "idle", "plugin": NEW, "at": T0 + 6_000, "letters": uid_step(1, "lost"), "control": { "id": ask, "ok": false, "detail": "submit ms=3 wait=false asUser=true next=drop reason=別的指令", "at": T0 + 6_000 } }));
    h.core.tick(T0 + 10_000).await;
    h.core.pull("retry", T0 + 10_001).await;
    assert_eq!((h.said().len(), acked(&h)), (1, json!(0)), "改由收發室轉交，沒有漏掉");
}
