use super::super::owner_submit_it::{put_status, submitter, uid_step, MIN};
use super::typed::{acked, own_letter, steps, turn, window, NEW};
use super::*;
use crate::bridge::partner_ops::SubmitOutcome;

const H8: u64 = 8 * 60 * MIN;
const FAST: u64 = T0 + H8;

async fn typed_while_fast() -> H {
    let mut h = window("idle").await;
    submitter(&mut h, vec![SubmitOutcome::Resolved]);
    h.core.pull("startup", FAST + 1).await;
    h.fr.say(1, own_letter(1));
    h.core.pull_mail("bell-mail", FAST + 2).await;
    assert_eq!(steps(&h), ["claimed", "injected"]);
    h
}

#[tokio::test]
async fn _8809_時間往回調_沒領的信照樣滿三十分鐘提醒() {
    let mut h = paired().await;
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
    for reopen in [false, true] {
        let mut h = typed_while_fast().await;
        h.core.clock_back(H8, T0 + MIN);
        if reopen {
            h = h.reopened(T0 + MIN).await;
            submitter(&mut h, vec![SubmitOutcome::Resolved]);
            h.core.pull("startup", T0 + MIN).await;
        }
        h.core.tick(T0 + 4 * MIN).await;
        assert_eq!(acked(&h), json!(0), "{reopen}");
        h.core.tick(T0 + 6 * MIN).await;
        assert_eq!(acked(&h), json!(1), "{reopen}");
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
    h.core.tick(T0 + MIN + 10_000).await;
    assert_eq!(acked(&h), json!(1));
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
