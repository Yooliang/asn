use super::super::owner_submit_it::{count, notices, pending as not_back_yet, plugin_says, put_status, submitter, uid_step, MIN};
use super::typed::{acked, own_letter, steps, turn, typed_one, window, NEW};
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
    let mut h = h.rebooted(T0 + 1).await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", T0 + 1).await;
    h.core.tick(T0 + 5_000).await;
    assert_eq!((count(&calls), h.said().len(), notices(&h).len(), acked(&h)), (0, 0, 0, json!(0)));
    says(&h, "idle", "t2", T0 + MIN, "over");
    h.core.tick(T0 + MIN).await;
    assert_eq!((acked(&h), count(&calls)), (json!(1), 0));
}

#[tokio::test]
async fn _5162_收發室沒開著時做完_視窗又重開過_照外掛留下來的算_不重給() {
    let (h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    says(&h, "idle", "", T0 + MIN, "over");
    let mut h = h.rebooted(T0 + 2 * MIN).await;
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
        assert_eq!(steps(&h), want, "{replied}");
    }
}

#[tokio::test]
async fn _5162_舊外掛沒有逐封回報_照畫面停下來判斷() {
    let (mut h, _) = typed_one("idle", SubmitOutcome::Resolved).await;
    plugin_says(&h, "idle", T0 + MIN, None);
    h.core.tick(T0 + 2 * MIN).await;
    assert_eq!(acked(&h), json!(1));
}
