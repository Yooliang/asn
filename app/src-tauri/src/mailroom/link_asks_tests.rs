use crate::bell::{BellKind, Ring};
use crate::link_asks::{Ask, Asks};
use crate::link_run::Rings;
use crate::poll_pace::{Health, Poll, WAITING_GOOD_FOR};
use serde_json::{json, Value};
use std::time::Duration;
use tokio::time::Instant;

const PLAIN: Duration = Duration::from_secs(120);
const KINDS: [&str; 6] = ["view_req", "acct_switch", "secret_req", "term_req", "launch", "partner_op"];

pub(crate) fn none_waiting() -> Value {
    json!({ "pending": { "view_req": false, "acct_switch": false, "secret_req": false, "term_req": false, "launch": false, "partner_op": false, "perm_req": false } })
}

pub(crate) fn settle(rings: &Rings) {
    rings.polls.note_push_cmds(Asks::listed(&json!(KINDS)));
    rings.polls.set(Health::Well, || true);
    rings.polls.bell(true);
}

pub(crate) fn waits(rings: &Rings) -> Vec<&'static str> {
    let from = Instant::now();
    Ask::ALL.into_iter().filter(|a| rings.polls.watch().next(&[*a], PLAIN, from) > from + PLAIN).map(Ask::kind).collect()
}

#[test]
fn _8860_六種的種類_開新夥伴與夥伴管理叫得醒橋() {
    assert_eq!(Ask::ALL.map(Ask::kind), KINDS);
    for kind in ["launch", "partner_op"] {
        assert_eq!(crate::bell::bridge_pull(&Ring::Bell(BellKind::Scoped(kind.into()))), crate::bell::BridgePull::Full, "{kind}");
    }
    assert_eq!((Ask::Term.after(true), Ask::Term.after(false)), (Poll::Asked(Ask::Term), Poll::Command));
}

#[test]
fn _8860_三件事都成立才等通知_少一件就照原節奏() {
    let but = |change: fn(&mut Value)| {
        let mut body = none_waiting();
        change(&mut body);
        body
    };
    let without = |gone: &str| KINDS.into_iter().filter(|k| *k != gone).collect::<Vec<_>>();
    for (why, pushed, slow, body, want) in [
        ("都成立", json!(KINDS), true, none_waiting(), KINDS.to_vec()),
        ("還沒放慢", json!(KINDS), false, none_waiting(), vec![]),
        ("舊後台沒說會推哪幾種", Value::Null, true, none_waiting(), vec![]),
        ("後台不推開新夥伴", json!(without("launch")), true, none_waiting(), without("launch")),
        ("舊後台的補漏沒有待辦", json!(KINDS), true, json!({ "mail": [], "rooms": [] }), vec![]),
        ("待辦整份讀不到", json!(KINDS), true, json!({ "changed": {}, "unsure": ["pending"] }), vec![]),
        ("只有密碼沒回", json!(KINDS), true, but(|b| drop(b["pending"].as_object_mut().unwrap().remove("secret_req"))), without("secret_req")),
        ("終端核准不確定", json!(KINDS), true, but(|b| b["unsure"] = json!(["accounts", "term_req"])), without("term_req")),
        ("不是真假值不算回答", json!(KINDS), true, but(|b| b["pending"]["view_req"] = json!("no")), without("view_req")),
        ("回來的不是物件", json!(KINDS), true, json!([]), vec![]),
        ("空的", json!(KINDS), true, Value::Null, vec![]),
    ] {
        let rings = Rings::default();
        let _ear = rings.subscribe();
        rings.polls.note_push_cmds(Asks::listed(&pushed));
        rings.polls.set(if slow { Health::Well } else { Health::Lost }, || true);
        rings.polls.bell(true);
        rings.waiting_heard(&body);
        assert_eq!(waits(&rings), want, "{why}");
    }
    let rings = Rings::default();
    settle(&rings);
    rings.waiting_heard(&none_waiting());
    assert!(waits(&rings).is_empty(), "沒有人在聽通知");
}

#[test]
fn _8860_補漏失敗_斷線_關掉放慢_都馬上回原節奏_重新接上要再補漏一次才算() {
    let after = |turn: &dyn Fn(&Rings)| {
        let rings = Rings::default();
        let _ear = rings.subscribe();
        settle(&rings);
        rings.waiting_heard(&none_waiting());
        assert_eq!(waits(&rings), KINDS);
        turn(&rings);
        waits(&rings)
    };
    assert!(after(&|r| r.waiting_unheard()).is_empty(), "補漏失敗");
    assert!(after(&|r| r.waiting_heard(&json!({ "error": "internal" }))).is_empty(), "補漏回錯");
    assert!(after(&|r| drop(r.polls.set(Health::Lost, || true))).is_empty(), "斷線");
    assert_eq!(after(&|r| r.polls.note_push_cmds(Asks::listed(&json!(["term_req"])))), ["term_req"], "續期時後台少推幾種");
    assert!(after(&|r| drop(r.polls.set(Health::Well, || false))).is_empty(), "關掉放慢");
    let back = |r: &Rings| {
        r.polls.set(Health::Lost, || true);
        r.polls.set(Health::Well, || true);
    };
    assert!(after(&back).is_empty(), "重新接上，斷線那段可能漏了通知");
    assert_eq!(after(&|r| { back(r); r.waiting_heard(&none_waiting()) }), KINDS);
}

#[test]
fn _8903_補漏一直接住就一直等通知_不再一小時自己問_太久沒有新的補漏就回原節奏_不會比原節奏快() {
    let rings = Rings::default();
    let _ear = rings.subscribe();
    settle(&rings);
    let polls = rings.polls.watch();
    let heard = Instant::now();
    rings.waiting_heard(&none_waiting());
    let near = |at: Instant, want: Instant| at.max(want) - at.min(want) < Duration::from_secs(1);
    assert!(near(polls.next(&Ask::ALL, PLAIN, heard), heard + WAITING_GOOD_FOR), "二十五分鐘沒有新的補漏就回原節奏");
    if let Some(long_ago) = heard.checked_sub(Duration::from_secs(3000)) {
        assert!(near(polls.next(&Ask::ALL, PLAIN, long_ago), heard + WAITING_GOOD_FOR), "上次問過已經一小時，補漏剛接住就照樣等，保底交給補漏");
    }
    let slower = WAITING_GOOD_FOR * 2;
    assert_eq!(polls.next(&Ask::ALL, slower, heard), heard + slower);
    assert!(WAITING_GOOD_FOR > Duration::from_secs(600) * 2, "十分鐘補漏一次，漏一次還撐得住");
    assert_eq!(Poll::Asked(Ask::View).every(PLAIN, true), Poll::Command.every(PLAIN, true));
}

#[test]
fn _8860_補漏說在等的_走門鈴那條路叫醒_沒在等的和別人的不叫() {
    for slow in [true, false] {
        let rings = Rings::default();
        let mut ear = rings.subscribe();
        settle(&rings);
        if !slow {
            rings.polls.set(Health::Lost, || true);
        }
        let mut body = none_waiting();
        for kind in ["view_req", "launch", "perm_req"] {
            body["pending"][kind] = json!(true);
        }
        body["pending"]["term_req"] = json!("true");
        rings.waiting_heard(&body);
        let mut rung = vec![];
        while let Ok(ring) = ear.try_recv() {
            rung.push(ring);
        }
        assert_eq!(rung, ["view_req", "launch"].map(|k| Ring::Bell(BellKind::Scoped(k.into()))), "放慢={slow}");
    }
}

#[tokio::test]
async fn _8860_等到一半補漏失敗_迴圈馬上照原節奏_沒收尾的本來就照原節奏() {
    let rings = std::sync::Arc::new(Rings::default());
    let _ear = rings.subscribe();
    settle(&rings);
    rings.waiting_heard(&none_waiting());
    let mut polls = rings.polls.watch();
    let short = Duration::from_millis(50);
    let from = Instant::now();
    let wait = tokio::time::timeout(Duration::from_millis(400), polls.due(Poll::Asked(Ask::View), short, from)).await;
    assert!(wait.is_err(), "等通知時不照原節奏問");
    let wait = tokio::time::timeout(Duration::from_millis(400), polls.due(Poll::Command, short, Instant::now())).await;
    assert!(wait.is_ok(), "上一次還沒收尾的照原節奏問");
    let to = rings.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        to.waiting_unheard();
    });
    let wait = tokio::time::timeout(Duration::from_secs(5), polls.due(Poll::Asked(Ask::View), short, Instant::now())).await;
    assert!(wait.is_ok(), "補漏失敗，早就過了原節奏的時間，馬上問");
}

#[tokio::test]
async fn _8860_接真的十分鐘補漏_補漏成功就等通知_失敗就回原節奏_問群組清單不算補漏() {
    let rings = std::sync::Arc::new(Rings::default());
    let _ear = rings.subscribe();
    settle(&rings);
    let down = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (to, off) = (rings.clone(), down.clone());
    let call = move |action: &'static str, _body: Option<Value>| {
        let mut body = none_waiting();
        (body["v"], body["cursor"], body["changed"], body["rooms"]) = (json!(1), json!({}), json!({}), json!([]));
        body["known"] = json!(crate::catch_up::CAUGHT_KINDS);
        let got = if off.load(std::sync::atomic::Ordering::SeqCst) { Err("resume HTTP 500".to_string()) } else { Ok(body) };
        let before = waits(&to).len();
        to.waiting_from(action, &got);
        assert!(action == "resume" || waits(&to).len() == before, "群組清單的回應不是補漏");
        std::future::ready(got)
    };
    let of = rings.clone();
    let task = tokio::spawn(async move { crate::catch_up::run_every(&of.polls, call, |_| {}, Duration::from_millis(50)).await });
    let until = |want: usize| {
        let rings = rings.clone();
        async move {
            let t0 = Instant::now();
            while waits(&rings).len() != want {
                assert!(t0.elapsed() < Duration::from_secs(5), "等不到 {want} 種在等通知");
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }
    };
    until(6).await;
    down.store(true, std::sync::atomic::Ordering::SeqCst);
    until(0).await;
    down.store(false, std::sync::atomic::Ordering::SeqCst);
    until(6).await;
    task.abort();
    let setup = include_str!("../lib/setup.rs");
    assert!(setup.contains("r.link.waiting_from(action, &got);"), "電腦版的補漏要把結果交過來");
}

#[tokio::test(start_paused = true)]
async fn _8903_補漏每十分鐘接住_三小時六種都不自己問_補漏停了二十五分鐘內回原節奏() {
    let rings = std::sync::Arc::new(Rings::default());
    let _ear = rings.subscribe();
    settle(&rings);
    let keep = rings.clone();
    let resumes = tokio::spawn(async move {
        loop {
            keep.waiting_heard(&none_waiting());
            tokio::time::sleep(crate::poll_pace::RESUME_EVERY).await;
        }
    });
    tokio::time::sleep(Duration::from_secs(1)).await;
    let from = Instant::now();
    let mut polls = rings.polls.watch();
    let asked = tokio::time::timeout(Duration::from_secs(3 * 3600), polls.due(Poll::Asked(Ask::View), PLAIN, from)).await;
    assert!(asked.is_err(), "補漏一直接住，三小時都不用自己問");
    resumes.abort();
    let stopped = Instant::now();
    polls.due(Poll::Asked(Ask::View), PLAIN, stopped).await;
    assert!(stopped.elapsed() <= WAITING_GOOD_FOR, "補漏停了，最晚二十五分鐘回原節奏：{:?}", stopped.elapsed());
}
