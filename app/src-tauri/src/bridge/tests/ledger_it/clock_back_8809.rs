use super::super::owner_submit_it::{count, notices, put_status, submitter, uid_step, MIN};
use super::typed::{acked, own_letter, steps, turn, window, NEW};
use super::undone::told;
use super::*;
use crate::bridge::partner_ops::SubmitOutcome;

const H8: u64 = 8 * 60 * MIN;
const FAST: u64 = T0 + H8;

async fn typed_while_fast() -> H {
    let mut h = window("idle").await;
    turn(&h, "idle", "t1", FAST);
    submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", FAST + 1).await;
    h.fr.say(1, own_letter(1));
    h.core.pull_mail("bell-mail", FAST + 2).await;
    assert_eq!(steps(&h), ["claimed", "injected"]);
    h
}

#[tokio::test]
async fn _8809_時間往回調_沒領的信照樣滿三十分鐘提醒() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", T0).await;
    h.core.cfg.one_per_turn = true;
    for seq in 1..=2 {
        h.fr.say(seq, letter(seq as u32, json!({})));
    }
    h.core.pull("poll", FAST).await;
    let before = h.said().len();
    h.core.clock_back(H8, T0 + 5 * MIN);
    h.core.nudge_for_test(T0 + 29 * MIN).await;
    assert_eq!(h.said().len(), before);
    h.core.nudge_for_test(T0 + 31 * MIN).await;
    assert_eq!(h.said().len(), before + 1);
}

#[tokio::test]
async fn _8809_時間往回調_打進去卻沒開始跑的信照樣五分鐘結案_重開也一樣() {
    for (step, reopen) in [(true, false), (true, true), (false, true)] {
        let mut h = typed_while_fast().await;
        if step {
            h.core.clock_back(H8, T0 + MIN);
        }
        if reopen {
            h = h.reopened(T0 + MIN).await;
            submitter(&mut h, vec![SubmitOutcome::Resolved]);
            h.core.pull("startup", T0 + MIN).await;
        }
        h.core.tick(T0 + 4 * MIN).await;
        assert_eq!(acked(&h), json!(0), "{step} {reopen}");
        h.core.tick(T0 + 6 * MIN).await;
        assert_eq!(acked(&h), json!(1), "{step} {reopen}");
    }
}

#[tokio::test]
async fn _8809_時間往回調_外掛一直沒說做完_閒下來照樣五分鐘結案() {
    let mut h = typed_while_fast().await;
    put_status(&h, json!({ "state": "idle", "plugin": NEW, "turnId": "t2", "at": FAST + MIN, "letters": uid_step(1, "in") }));
    h.core.tick(FAST + 2 * MIN).await;
    h.core.clock_back(H8, T0 + 3 * MIN);
    h.core.tick(T0 + 6 * MIN).await;
    assert_eq!(acked(&h), json!(0));
    h.core.tick(T0 + 8 * MIN).await;
    assert_eq!(acked(&h), json!(1));
}

#[tokio::test]
async fn _8809_時間往回調_停下來以後才調的_那一輪照樣算做完() {
    let mut h = typed_while_fast().await;
    turn(&h, "idle", "t2", FAST + MIN);
    h.core.clock_back(H8, T0 + MIN + 1_000);
    h.core.tick(T0 + MIN + 2_000).await;
    assert_eq!(acked(&h), json!(0));
    h.core.tick(T0 + MIN + 8_000).await;
    assert_eq!(acked(&h), json!(1));
}

#[tokio::test]
async fn _8809_收發室那一輪慢了幾秒_剛停下來的照樣先等一下() {
    let mut h = window("busy").await;
    submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, own_letter(1));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    turn(&h, "idle", "t1", T0 + MIN + 9_000);
    h.core.tick(T0 + MIN).await;
    h.core.tick(T0 + MIN + 10_000).await;
    assert_eq!(acked(&h), json!(0));
    h.core.tick(T0 + MIN + 15_000).await;
    assert_eq!(acked(&h), json!(1));
}

#[tokio::test]
async fn _8809_收發室關著時時間往回調_不知道送進去沒有的_照樣不用等時鐘追上() {
    let mut h = window("busy").await;
    submitter(&mut h, vec![SubmitOutcome::Pending("還沒回報".into())]);
    turn(&h, "busy", "t1", FAST);
    h.core.pull("startup", FAST + 1).await;
    h.fr.say(1, own_letter(1));
    h.core.pull_mail("bell-mail", FAST + 2).await;
    let mut h = h.reopened(T0 + MIN).await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", T0 + MIN).await;
    turn(&h, "idle", "t1", T0 + 2 * MIN);
    h.core.tick(T0 + 2 * MIN).await;
    assert_eq!(notices(&h).len(), 0);
    h.core.tick(T0 + 7 * MIN).await;
    assert_eq!((notices(&h).len(), count(&calls)), (1, 0));
}

fn errs(h: &H, at: u64, fail_at: u64) {
    put_status(h, json!({ "state": "idle", "plugin": NEW, "turnId": "t2", "at": at, "detail": "出錯", "letters": [{ "id": uid(1), "step": "fail", "at": fail_at }] }));
}

fn failed(h: &H) -> usize {
    steps(h).iter().filter(|e| *e == "failed").count()
}

#[tokio::test]
async fn _8809_時間往回調_之後才出錯的照樣再給_之前那筆出錯不算第二次() {
    let mut h = typed_while_fast().await;
    h.core.clock_back(H8, T0 + MIN);
    errs(&h, T0 + 2 * MIN, T0 + 2 * MIN);
    h.core.tick(T0 + 2 * MIN + 1).await;
    assert_eq!(failed(&h), 1);

    let mut h = typed_while_fast().await;
    errs(&h, T0 + 2 * MIN, FAST + 30_000);
    h.core.clock_back(H8, T0 + 2 * MIN);
    h.core.tick(T0 + 2 * MIN).await;
    assert_eq!(failed(&h), 1);

    let mut h = typed_while_fast().await;
    errs(&h, FAST + MIN, FAST + MIN);
    h.core.tick(FAST + MIN + 1).await;
    assert_eq!(failed(&h), 1);
    submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.clock_back(H8, T0 + 2 * MIN);
    errs(&h, T0 + 2 * MIN, FAST + MIN);
    h.core.pull("poll", T0 + 3 * MIN).await;
    h.core.tick(T0 + 3 * MIN + 1_000).await;
    assert_eq!((steps(&h).last().map(String::as_str), failed(&h)), (Some("injected"), 1), "{:?}", steps(&h));
}

#[tokio::test]
async fn _8809_收發室那一輪慢了幾秒_出錯又關掉的照樣再給() {
    let mut h = window("idle").await;
    submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, own_letter(1));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    put_status(&h, json!({ "state": "ended", "plugin": NEW, "turnId": "t2", "at": T0 + MIN + 9_000, "detail": "出錯", "letters": [{ "id": uid(1), "step": "fail", "at": T0 + MIN + 8_000 }] }));
    h.core.tick(T0 + MIN).await;
    assert_eq!((failed(&h), acked(&h)), (1, json!(0)));
}

#[tokio::test]
async fn _8809_收發室那一輪卡了一分多鐘_出錯又關掉的照樣再給() {
    let mut h = window("idle").await;
    submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", T0 + 1).await;
    h.fr.say(1, own_letter(1));
    h.core.pull_mail("bell-mail", T0 + 2).await;
    errs(&h, T0 + 3 * MIN, T0 + 3 * MIN);
    h.core.stall_for_test(2 * MIN + 5_000);
    h.core.ledger_tick_for_test(T0 + MIN).await;
    assert_eq!((failed(&h), acked(&h)), (1, json!(0)));
}

fn her_takes(h: &H, now: u64) -> Value {
    let ledger = crate::ledger_files::Ledger::at(&h.work.path().join("ledger-home"));
    crate::ledger_hand::ledger_take(&ledger, &json!({ "room": ROOM }), HER, 1, "her", now as i64)
}

#[tokio::test]
async fn _8809_時間往回調_正在做的那封馬上重新押著_別人領不走() {
    let mut h = typed_while_fast().await;
    turn(&h, "busy", "t2", T0 + MIN);
    h.core.clock_back(H8, T0 + MIN);
    h.core.tick(T0 + MIN).await;
    assert_eq!(steps(&h), ["claimed", "injected", "claimed", "injected"]);
    assert_eq!(her_takes(&h, T0 + 2 * MIN)["error"], "taken");
    h.core.tick(T0 + 2 * MIN).await;
    assert_eq!(steps(&h).len(), 4);
}

#[tokio::test]
async fn _8809_時間往回調_不能馬上重新押的那封_別人照樣領不走() {
    let mut h = typed_while_fast().await;
    errs(&h, FAST + MIN, FAST + MIN);
    h.core.tick(FAST + MIN).await;
    submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("poll", FAST + 2 * MIN + 1_000).await;
    assert_eq!(steps(&h), ["claimed", "injected", "failed", "claimed", "injected"]);
    turn(&h, "busy", "t3", FAST + MIN);
    h.core.clock_back(2 * MIN, FAST + 30_000);
    for now in [FAST + 30_000, FAST + 90_000, FAST + 3 * MIN, FAST + 9 * MIN, FAST + 18 * MIN] {
        h.core.tick(now).await;
        assert_eq!(her_takes(&h, now)["error"], "taken", "{now}");
    }
}

#[tokio::test]
async fn _8809_時間往回調_四次都沒做完的照樣十五分鐘內通知擁有者() {
    let mut h = harness(&TWO).await;
    h.fr.pair(&[(HER, "T-乙")]);
    h.core.pull("startup", FAST).await;
    h.fr.say(1, letter(1, json!({})));
    h.core.pull("poll", FAST + 1).await;
    h.core.ledger_tick_for_test(FAST + 16 * MIN).await;
    let ledger = crate::ledger_files::Ledger::at(&h.work.path().join("ledger-home"));
    let failed = crate::ledger_desk::ledger_mark(&ledger, &json!({ "room": ROOM }), HER, &json!({ "step": "failed", "by": "bridge", "seqs": [1], "final": true }), FAST as i64);
    assert_eq!(failed["gave_up"], json!([1]));
    h.core.clock_back(H8, T0 + 17 * MIN);
    h.core.ledger_tick_for_test(T0 + 33 * MIN).await;
    assert_eq!(told(&h), [json!({ "kind": "gave_up", "count": 1 })]);
}

#[tokio::test]
async fn _8809_時間往回調_做到一半視窗不見了_照樣很快就收回來再給() {
    let mut h = typed_while_fast().await;
    turn(&h, "busy", "t2", FAST + 6_000);
    h.core.tick(FAST + 7_000).await;
    std::fs::remove_file(h.sessions.path().join("5000.json")).unwrap();
    put_session(h.sessions.path(), 5002, "T-丙", "idle", 100);
    h.core.refresh_roster(FAST + MIN).await;
    h.core.tick(FAST + MIN).await;
    h.core.clock_back(H8, T0 + MIN + 1_000);
    h.core.tick(T0 + MIN + 20_000).await;
    assert_eq!(steps(&h).last().unwrap(), "failed", "{:?}", steps(&h));
}
