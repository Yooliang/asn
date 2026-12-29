use crate::poll_pace::*;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::time::Instant;

const SECS: fn(u64) -> Duration = Duration::from_secs;
const MS: fn(u64) -> Duration = Duration::from_millis;

fn yes() -> bool {
    true
}

async fn within(ms: u64, f: impl std::future::Future<Output = ()>) -> bool {
    tokio::time::timeout(MS(ms), f).await.is_ok()
}

#[test]
fn _6208_倍數只在一處定_收信十分鐘_指令兩倍_沒放慢時原樣() {
    for base in [SECS(10), SECS(30), SECS(60), SECS(120)] {
        assert_eq!((Poll::Mail.every(base, false), Poll::Command.every(base, false)), (base, base));
        assert_eq!((Poll::Mail.every(base, true), Poll::Command.every(base, true)), (SECS(600), base * 2));
    }
    assert_eq!(Poll::Mail.every(SECS(900), true), SECS(900), "本來就比十分鐘慢的不會反而變快");
}

#[cfg(term_host)]
#[test]
fn _6208_放慢後的指令保底_在後台的有效期內至少還領得到一次() {
    let slow = |s| Poll::Command.every(SECS(s), true);
    assert!(Poll::Command.every(crate::acct_remote::INCOMING_EVERY, true) < SECS(180), "帳號切換三分鐘沒人取就作廢");
    assert!(slow(crate::perm_remote::TAKE_FALLBACK_SECS) * 6 <= SECS(120), "權限回答有效期兩分鐘");
    assert!(slow(60) < SECS(crate::secret_remote::wire::TTL_DEFAULT), "遠端密碼預設三分鐘");
    assert!(slow(crate::term_remote::POLL_INTERVAL_SECS) * 6 <= SECS(120), "終端核准有效期兩分鐘");
    assert!(slow(crate::view_wake::POLL_INTERVAL_SECS) * 10 <= SECS(600), "看畫面請求有效期十分鐘");
}

#[tokio::test]
async fn _6208_放慢與回復各給一句固定的話_沒變就不重複_旗標關著永遠不放慢() {
    let pace = PollPace::default();
    assert_eq!(pace.set(Health::Lost, yes), None);
    assert_eq!(pace.set(Health::Well, || false), None);
    assert_eq!(pace.set(Health::Well, yes), Some(SLOWED));
    assert_eq!(pace.set(Health::Well, yes), None);
    assert_eq!(pace.set(Health::Well, || false), Some(RESTORED), "用到一半關掉旗標也回原節奏");
    assert_eq!(pace.set(Health::Well, yes), Some(SLOWED));
    assert_eq!(pace.set(Health::Lost, yes), Some(RESTORED));
    assert_eq!(pace.set(Health::Lost, yes), None);
}

#[tokio::test]
async fn _6208_沒放慢時照原間隔_放慢後照長間隔_都從上一次收完起算() {
    let pace = PollPace::default();
    let mut polls = pace.watch();
    let from = Instant::now();
    assert!(within(1000, polls.due(Poll::Command, MS(150), from)).await);
    let early = from.elapsed();
    assert!(early >= MS(150) && early < MS(300), "{early:?}");
    pace.set(Health::Well, yes);
    let from = Instant::now();
    tokio::time::sleep(MS(100)).await;
    assert!(within(1000, polls.due(Poll::Command, MS(200), from)).await);
    let late = from.elapsed();
    assert!(late >= MS(400) && late < MS(490), "忙掉的時間算在內：{late:?}");
    assert!(!within(200, polls.due(Poll::Mail, MS(50), Instant::now())).await, "收信要等到十分鐘");
}

#[tokio::test]
async fn _6208_等到一半才放慢就改等長間隔_恢復時立刻補拉一次而且只補一次() {
    let pace = Arc::new(PollPace::default());
    let mut polls = pace.watch();
    let turn = pace.clone();
    let slowing = tokio::spawn(async move {
        tokio::time::sleep(MS(30)).await;
        turn.set(Health::Well, yes);
    });
    let from = Instant::now();
    assert!(!within(400, polls.due(Poll::Mail, MS(150), from)).await, "等到一半放慢，原本的時點不該再拉");
    slowing.await.unwrap();
    pace.set(Health::Lost, yes);
    assert!(within(100, polls.due(Poll::Mail, SECS(120), Instant::now())).await, "恢復要立刻補拉");
    assert!(!within(100, polls.due(Poll::Mail, SECS(120), Instant::now())).await, "只補一次");
}

#[tokio::test]
async fn _6208_正在忙的迴圈錯過恢復那一刻_忙完照樣補拉_很快又放慢也不吃掉() {
    let pace = PollPace::default();
    let mut polls = pace.watch();
    pace.set(Health::Well, yes);
    pace.set(Health::Lost, yes);
    pace.set(Health::Well, yes);
    assert!(within(100, polls.due(Poll::Command, SECS(60), Instant::now())).await);
    assert!(!within(50, polls.refill()).await);
}

#[tokio::test]
async fn _6208_手機進背景只回原節奏_不多拉一次() {
    let pace = PollPace::default();
    let mut polls = pace.watch();
    pace.set(Health::Well, yes);
    assert_eq!(pace.set(Health::Away, yes), Some(RESTORED));
    assert_eq!(pace.set(Health::Lost, yes), None);
    assert!(!within(100, polls.due(Poll::Mail, SECS(120), Instant::now())).await);
    assert!(within(500, polls.due(Poll::Mail, MS(100), Instant::now())).await);
}

#[tokio::test]
async fn _6208_沒有接連線的迴圈永遠照原間隔() {
    let mut polls = PollWatch::still();
    assert!(!within(100, polls.due(Poll::Mail, SECS(120), Instant::now())).await);
    assert!(within(200, polls.due(Poll::Mail, MS(50), Instant::now())).await);
}

#[tokio::test]
async fn _6208_告訴畫面_放慢才開口_恢復說一次要不要補拉_沒放慢過就不出聲() {
    let pace = PollPace::default();
    let said = Arc::new(Mutex::new(vec![]));
    let to = said.clone();
    let task = tokio::spawn(pace.watch().tell(move |v| to.lock().unwrap().push(v)));
    let mut turns = vec![];
    for health in [Health::Lost, Health::Well, Health::Lost, Health::Well, Health::Away] {
        pace.set(health, yes);
        tokio::time::sleep(MS(50)).await;
        turns.append(&mut said.lock().unwrap());
    }
    task.abort();
    let slow = serde_json::json!({"mail_ms": 600_000, "for_ms": 150_000, "pull": false});
    let back = |pull: bool| serde_json::json!({"mail_ms": null, "for_ms": 0, "pull": pull});
    assert_eq!(turns, vec![slow.clone(), back(true), slow, back(false)]);
    assert!(TELL_EVERY * 2 < TELL_GOOD_FOR, "漏一次通知不會讓畫面先跳回原節奏");
}

#[tokio::test]
async fn _8011_門鈴接著才多帶名單那一格_斷了立刻再送一次不帶的_沒放慢時門鈴怎麼變都不出聲() {
    let pace = PollPace::default();
    let said = Arc::new(Mutex::new(vec![]));
    let to = said.clone();
    let task = tokio::spawn(pace.watch().tell(move |v| to.lock().unwrap().push(v)));
    let mut turns = vec![];
    let steps: [&dyn Fn(); 9] = [
        &|| pace.bell(true),
        &|| pace.bell(false),
        &|| drop(pace.set(Health::Well, yes)),
        &|| pace.bell(true),
        &|| pace.bell(true),
        &|| pace.bell(false),
        &|| pace.bell(true),
        &|| drop(pace.set(Health::Away, yes)),
        &|| pace.bell(false),
    ];
    for step in steps {
        step();
        tokio::time::sleep(MS(50)).await;
        turns.push(std::mem::take(&mut *said.lock().unwrap()));
    }
    task.abort();
    let mail = serde_json::json!({"mail_ms": 600_000, "for_ms": 150_000, "pull": false});
    let list = serde_json::json!({"mail_ms": 600_000, "list_ms": 300_000, "for_ms": 150_000, "pull": false});
    let away = serde_json::json!({"mail_ms": null, "for_ms": 0, "pull": false});
    assert_eq!(turns, [vec![], vec![], vec![mail.clone()], vec![list.clone()], vec![], vec![mail], vec![list], vec![away], vec![]]);
}

#[tokio::test]
async fn _8011_門鈴接上或斷掉不會讓其他迴圈提早到期或補拉() {
    let pace = PollPace::default();
    let mut polls = pace.watch();
    pace.set(Health::Well, yes);
    pace.bell(true);
    pace.bell(false);
    assert!(!within(150, polls.due(Poll::Command, SECS(60), Instant::now())).await);
    assert!(!within(50, polls.refill()).await);
    assert!(polls.is_slow());
}

#[test]
fn _6208_畫面放慢收信時_代收的門檻跟著放寬_不會誤以為畫面當掉() {
    let pace = PollPace::default();
    let base = MS(crate::relay::UI_STALE_MS);
    assert_eq!(pace.screen_stale(base), base);
    pace.set(Health::Well, yes);
    let now = 10_000_000;
    let due = |since: Duration| crate::relay::fallback_due(now, now - since.as_millis() as u64, 0, pace.screen_stale(base).as_millis() as u64);
    assert!(!due(MAIL_SLOW + SECS(10)));
    assert!(due(MAIL_SLOW + base));
}

#[test]
fn _6208_守門_每個有後援輪詢的迴圈都問同一份節奏_名單回報不問_在線只在後台給了有效期才放慢() {
    let read = |p: &str| std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(p)).unwrap();
    for (file, fragment) in [
        ("bridge/mod/start_run.rs", "polls.due(crate::poll_pace::Poll::Mail, poll_dur, pulled)"),
        ("bridge/mod/start_run.rs", "if slow => { core.pull_unpushed(now()).await;"),
        ("bridge/mod/start_run.rs", "core.unpushed_at(&polls, poll_dur, asked, pulled)"),
        ("secret_remote/desktop.rs", "poll = Ask::Secret.after(r.none);"),
        ("lib/term_cmds.rs", "let none = app.state::<auth::AuthState>().status().signed_in && term_remote::poll_once(relay.as_ref(), terms.as_ref(), &data_dir).await;\n            let poll = link_asks::Ask::Term.after(none);"),
        ("inbox_mode.rs", "polls.due(Poll::Mail, poll_dur, pulled)"),
        ("accounts/acct_remote/incoming.rs", "report_loop_paced(&INCOMING_WAKE, Duration::from_secs(5), INCOMING_EVERY, polls,"),
        ("lib/setup.rs", "acct_remote::report_loop(r.link.polls.watch(), std::time::Duration::from_secs(5), every, move || login_turned("),
        ("accounts/headless_acct.rs", "acct_remote::report_loop(polls, Duration::from_secs(5), Duration::from_secs(300),"),
        ("accounts/headless_acct.rs", "let polls = relay.link.polls.watch();"),
        ("secret_remote/desktop.rs", "polls.due(poll, Duration::from_secs(60), tokio::time::Instant::now())"),
        ("lib/term_cmds.rs", "polls.due(poll, gap, tokio::time::Instant::now())"),
        ("view/perm_remote.rs", "polls.every(crate::poll_pace::Poll::Command, std::time::Duration::from_secs(tracker.take_every_secs()))"),
        ("view/view_poll.rs", "&wake, &mut polls)"),
        ("device/fp_show.rs", "polls.due(Poll::Command, Duration::from_secs(OPEN_POLL_SECS), tokio::time::Instant::now())"),
        ("lib/setup.rs", "r.link.polls.screen_stale(stale)"),
        ("lib/setup.rs", "r.link.polls.watch().tell("),
        ("bridge/mod/start_run.rs", "link_run::hear_with_bell(rings, url, topic, move |up| rooms_bell.store(up,"),
        ("lib/setup.rs", "link_run::hear_with_bell(rings, url, topic, move |up| r.link.polls.bell(up), move |ring| {"),
    ] {
        assert!(read(file).contains(fragment), "{file} 要走共用的節奏：{fragment}");
    }
    for (file, fragment) in [("bridge/mod/start_run.rs", "polls.due(crate::poll_pace::Poll::Mail, roster"), ("bridge/mod/start_run.rs", "polls.bell(")] {
        assert!(!read(file).contains(fragment), "{file} 不能跟著放慢");
    }
    let presence = read("relay/presence_loop.rs");
    let presence = presence.split("#[cfg(test)]").next().unwrap();
    assert!(!presence.contains("poll_pace") && !presence.contains("polls.due") && !presence.contains("polls.every"), "在線回報不能照共用節奏拉長間隔");
    assert_eq!(presence.matches("polls.").count(), 1, "在線回報只看節奏有沒有變，好馬上重報");
    assert!(presence.contains("let mut pace = r.link.polls.watch();") && presence.contains("_ = pace.turned() => if !pace.is_slow() {"));
    assert!(presence.contains("let Some(live) = r.presence_live_wait() else {"), "放慢只照後台接受的有效期");
    assert!(read("bridge/mod/start_run.rs").contains("_ = roster.tick() => core.refresh_roster(now()).await"));
    assert!(read("inbox_mode.rs").contains("_ = roster_t.tick() => roster_once("));
}

#[cfg(desktop)]
#[tokio::test(start_paused = true)]
async fn _8823_時鐘快轉一小時_帳號回報照五分鐘問十三次_用標準時鐘只會問一次() {
    let wake = tokio::sync::Notify::new();
    let asked = Arc::new(Mutex::new(0u32));
    let count = asked.clone();
    let run = crate::acct_remote::report_loop_on(&wake, PollWatch::still(), Duration::ZERO, SECS(300), || async { false }, move || {
        *count.lock().unwrap() += 1;
        async { Ok::<(), String>(()) }
    });
    let _ = tokio::time::timeout(SECS(3600) + MS(1), run).await;
    assert_eq!(*asked.lock().unwrap(), 13);
}

#[tokio::test(start_paused = true)]
async fn _8823_時鐘快轉_節奏的等候跟著快轉時鐘走() {
    let pace = PollPace::default();
    let mut polls = pace.watch();
    let from = Instant::now();
    assert!(!within(59_999, polls.due(Poll::Command, SECS(60), from)).await);
    assert!(within(1, polls.due(Poll::Command, SECS(60), from)).await);
}

#[test]
fn _8823_守門_有後援輪詢的迴圈記時間一律用可快轉的時鐘() {
    let read = |p: &str| std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(p)).unwrap();
    for file in ["view/perm_remote.rs", "accounts/acct_remote/reporting.rs", "secret_remote/desktop.rs", "lib/term_cmds.rs", "device/fp_show.rs", "view/view_wake.rs", "inbox_mode.rs"] {
        let body = read(file);
        let body = body.split("mod tests {").next().unwrap();
        let loose = body.matches("Instant::now()").count();
        let tokio = body.matches("tokio::time::Instant::now()").count();
        let imported = body.contains("use tokio::time::Instant;");
        assert!(!body.contains("std::time::Instant::now()"), "{file} 的迴圈記時間要用 tokio 的時鐘，快轉量請求才準");
        assert!(imported || loose == tokio, "{file} 的迴圈記時間要用 tokio 的時鐘，快轉量請求才準");
    }
    let run = read("bridge/mod/start_run.rs");
    assert!(run.contains("let mut pulled = tokio::time::Instant::now();"));
    assert!(!run.contains("pulled = std::time::Instant::now()") && !run.contains("asked = std::time::Instant::now()"));
}

fn caught_pace() -> PollPace {
    let pace = PollPace::default();
    pace.set(Health::Well, || true);
    pace.caught(true);
    pace
}

#[tokio::test(start_paused = true)]
async fn _8823_指令迴圈_沒接住照原節奏_接住後不照原節奏問() {
    let pace = PollPace::default();
    let mut polls = pace.watch();
    let from = Instant::now();
    assert!(!within(59_999, polls.due_cmd("secret_req", SECS(60), from)).await);
    assert!(within(1, polls.due_cmd("secret_req", SECS(60), from)).await, "沒接住：照原本一分鐘");
    let pace = caught_pace();
    let mut polls = pace.watch();
    let from = Instant::now();
    assert!(!within(3_599_999, polls.due_cmd("secret_req", SECS(60), from)).await, "接住了：原本的節奏和放慢的兩倍都不問");
    assert!(within(1, polls.due_cmd("secret_req", SECS(60), from)).await, "一小時保底問一次");
}

#[tokio::test(start_paused = true)]
async fn _8823_指令迴圈_補漏說有這一樣才去領_同一次回覆只叫一次_別樣的不叫() {
    let pace = caught_pace();
    let mut polls = pace.watch();
    let from = Instant::now();
    pace.waiting(vec!["term_req".into()]);
    assert!(!within(1_000, polls.due_cmd("secret_req", SECS(60), from)).await, "說的是別樣");
    pace.waiting(vec!["secret_req".into(), "term_req".into()]);
    assert!(within(1, polls.due_cmd("secret_req", SECS(60), from)).await, "說有就去領");
    assert!(!within(1_000, polls.due_cmd("secret_req", SECS(60), Instant::now())).await, "同一次回覆不再叫");
    pace.waiting(vec!["secret_req".into()]);
    assert!(within(1, polls.due_cmd("secret_req", SECS(60), Instant::now())).await, "下一次回覆還有就再叫");
}

#[tokio::test(start_paused = true)]
async fn _8823_指令迴圈_補漏接不住或斷線馬上問一次_之後回原節奏() {
    let pace = caught_pace();
    let mut polls = pace.watch();
    let from = Instant::now();
    let unsure = async {
        tokio::time::sleep(SECS(600)).await;
        pace.caught(false);
    };
    let (asked, _) = tokio::join!(within(600_001, polls.due_cmd("launch", SECS(120), from)), unsure);
    assert!(asked, "補漏接不住（舊後台、補漏失敗、讀不確定）那一刻就問");
    let from = Instant::now();
    assert!(!within(119_999, polls.due_cmd("launch", SECS(120), from)).await);
    assert!(within(120_001, polls.due_cmd("launch", SECS(120), from)).await, "回到放慢的兩倍");
    pace.caught(true);
    let mut polls = pace.watch();
    let from = Instant::now();
    let lost = async {
        tokio::time::sleep(SECS(300)).await;
        pace.set(Health::Lost, || true);
    };
    let (asked, _) = tokio::join!(within(300_001, polls.due_cmd("launch", SECS(120), from)), lost);
    assert!(asked, "斷線那一刻就問");
    assert!(!polls.is_caught());
}
