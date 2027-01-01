use super::*;
use crate::inbox_mode::{host_state::HostState, inbox_dir, report};
#[cfg(unix)]
use crate::nowin::NoWindow;
use std::sync::Mutex;

const READ_MS: i64 = 10 * MINUTE_MS;
const SAID: &str = "You have a free plan and does not have a subscription.\nUsage: 25% of free weekly limit\nresets Jan 5 at 9:00 AM CST\n";

#[cfg(unix)]
fn fake_program(dir: &Path, body: &str) -> PathBuf {
    let path = dir.join(format!("fake-{}.sh", std::fs::read_dir(dir).unwrap().count()));
    let wrote = std::process::Command::new("sh").no_window().args(["-c", "printf '#!/bin/sh\\n%s\\n' \"$1\" > \"$0\" && chmod 755 \"$0\""]).arg(&path).arg(body).status().unwrap();
    assert!(wrote.success());
    path
}

fn ms(iso: &str) -> i64 {
    crate::timeutil::parse_ts_ms(iso).unwrap()
}

#[test]
fn _9240_讀得懂_muse_的每週額度_跨年和看不懂的時間不亂猜() {
    let now = ms("2027-01-01T04:00:00Z");
    let read = |text: &str, now: i64| parse_muse(text, now).map(|l| (l.left_pct, l.resets_at.map(|t| t as i64)));
    assert_eq!(read(SAID, now), Some((75, Some(ms("2027-01-05T01:00:00Z")))));
    let at = |when: &str, now: i64| read(&format!("Usage: 100% of weekly limit\nresets {when}\n"), now).unwrap();
    assert_eq!(at("Jan 2 at 12:30 AM CST", ms("2026-12-30T00:00:00Z")), (0, Some(ms("2027-01-01T16:30:00Z"))), "跨年，半夜十二點半");
    assert_eq!(at("Jan 2 at 12:05 PM UTC", now), (0, Some(ms("2027-01-02T12:05:00Z"))));
    assert_eq!(at("Jan 2 at 8:00 PM UTC-5", now), (0, Some(ms("2027-01-03T01:00:00Z"))));
    assert_eq!(at("Dec 31 at 8:00 PM CST", now), (0, Some(ms("2026-12-31T12:00:00Z"))), "剛過的重置時間留著，畫面才知道這一段結束了");
    assert_eq!(read("Usage: 30% of daily limit\nUsage: 25% of free weekly limit", now), Some((75, None)), "先寫每日的也找得到每週的");
    let both = "Usage: 30% of daily limit\nresets Jan 2 at 9:00 AM CST\nUsage: 25% of free weekly limit\nresets Jan 5 at 9:00 AM CST\n";
    assert_eq!(read(both, now), Some((75, Some(ms("2027-01-05T01:00:00Z")))), "重置時間拿每週那一段的");
    let (day, week) = ("Usage: 30% of daily limit\nresets Jan 2 at 9:00 AM CST\n", "Usage: 25% of free weekly limit\n");
    for text in [format!("{day}{week}"), format!("{week}{day}")] {
        assert_eq!(read(&text, now), Some((75, None)), "每週沒寫重置時間就留空，不借每日的：{text}");
    }
    for odd in ["Feb 30 at 8:00 PM CST", "Jan 2 at 8:00 PM PDT", "Jan 2", "Jan 2 at 13:00 PM CST", "Mar 9 at 8:00 PM CST", "Dec 30 at 8:00 PM CST"] {
        assert_eq!(at(odd, now), (0, None), "{odd}");
    }
    for none in ["", "Usage: unknown", "Usage: 30% of daily limit", "Sign in first"] {
        assert_eq!(read(none, now), None, "{none}");
    }
}

#[test]
fn _9240_只有_muse_的收件匣才讀() {
    let d = tempfile::tempdir().unwrap();
    assert!(Muse::here("claude", d.path(), "N1", |_| None).is_none() && Muse::here("inbox", d.path(), "N1", |_| None).is_none());
    let muse = Muse::here("Muse", d.path(), "N1", |_| None).unwrap();
    assert_eq!((muse.program.to_str(), muse.email, muse.own_email.as_str()), (Some("subscription-status"), None, "muse@n1.asn.local"));
    let set = |key: &str| Some(if key == "ASN_ACCOUNT_EMAIL" { " Me@X.test " } else { "/opt/status" }.to_string());
    let muse = Muse::here("muse", d.path(), "N1", set).unwrap();
    assert_eq!((muse.program.to_str(), muse.email.as_deref()), (Some("/opt/status"), Some("me@x.test")), "換掉外掛的機器，原本設的信箱和路徑照用");
}

#[cfg(unix)]
#[tokio::test]
async fn _9240_橋自己讀_代理沒下指令_帳號回報也有每週額度_讀不到就隔久一點再試() {
    let d = tempfile::tempdir().unwrap();
    let (work, calls, answer) = (d.path().join("work"), d.path().join("calls"), d.path().join("answer"));
    std::fs::write(&answer, SAID).unwrap();
    let program = fake_program(d.path(), &format!("echo \"$1 $JARVIS_USER_TIMEZONE\" >> '{}'\ncat '{}'", calls.display(), answer.display()));
    let muse = Muse { program, ..Muse::here("muse", &inbox_dir(&work), "N1", |_| None).unwrap() };
    let now = crate::heartbeat::now_ms() as i64;
    let mut gate = (Gate::default(), String::new());
    let lines = Mutex::new(vec![]);
    let log = |l: String| lines.lock().unwrap().push(l);
    muse.tick(&mut gate, now, &log).await;
    muse.tick(&mut gate, now + READ_MS - 1, &log).await;
    assert_eq!(std::fs::read_to_string(&calls).unwrap(), "status Asia/Taipei\n", "十分鐘內不重讀");
    let _ = HostState::begin(&inbox_dir(&work));
    let rows = || report::account_rows_at(&work);
    assert_eq!((rows()[0]["vendor"].as_str(), rows()[0]["email"].as_str(), rows()[0]["windows"][0]["left_pct"].as_u64()), (Some("muse"), Some("muse@n1.asn.local"), Some(75)));
    assert_eq!(rows()[0]["plan"], "free");
    std::fs::write(&answer, "Sign in first").unwrap();
    muse.tick(&mut gate, now + READ_MS, &log).await;
    muse.tick(&mut gate, now + 2 * READ_MS, &log).await;
    assert_eq!(lines.lock().unwrap().len(), 1, "同一個原因只記一次");
    assert_eq!(rows()[0]["windows"][0]["left_pct"], 75, "讀不到時不蓋掉上次的數字");
    assert!(!gate.0.due(now + 3 * READ_MS, None) && gate.0.due(now + 4 * READ_MS, None), "越試隔越久");
    let gone = Muse { program: d.path().join("gone"), ..Muse::here("muse", &inbox_dir(&work), "N1", |_| None).unwrap() };
    gone.tick(&mut gate, now + 4 * READ_MS, &log).await;
    assert!(lines.lock().unwrap().get(1).is_some_and(|l| l.contains("gone")), "換了原因要再記一次，寫出是哪支程式");
    std::fs::write(&answer, SAID).unwrap();
    muse.tick(&mut gate, now + 100 * READ_MS, &log).await;
    assert_eq!(lines.lock().unwrap().len(), 3, "讀回來了記一次");
}

#[cfg(unix)]
#[tokio::test]
async fn _9240_程式說失敗就不收它印的數字_設好的信箱會換掉暫時的那個() {
    let d = tempfile::tempdir().unwrap();
    let inbox = inbox_dir(&d.path().join("work"));
    report::change(&inbox, |r| r.owned_by("muse".into(), None, "muse@n1.asn.local".into())).unwrap();
    let here = || Muse::here("muse", &inbox, "N1", |key| (key == "ASN_ACCOUNT_EMAIL").then(|| "me@x.test".into())).unwrap();
    let (lines, mut gate) = (Mutex::new(vec![]), (Gate::default(), String::new()));
    let failing = Muse { program: fake_program(d.path(), "echo 'Usage: 9% of free weekly limit'\nexit 3"), ..here() };
    failing.tick(&mut gate, 0, &|l| lines.lock().unwrap().push(l)).await;
    assert!(lines.lock().unwrap()[0].contains("exit code 3") && report::read(&inbox).unwrap().quota.is_empty());
    let working = Muse { program: fake_program(d.path(), "echo 'Usage: 9% of free weekly limit'"), ..here() };
    working.tick(&mut gate, READ_MS, &|_| {}).await;
    let said = report::read(&inbox).unwrap();
    assert_eq!((said.account.unwrap(), said.quota[0].left_pct), (report::Account { vendor: "muse".into(), email: "me@x.test".into(), plan: "paid".into() }, 91));
}

#[cfg(unix)]
#[tokio::test]
async fn _9240_代理報過帳號信箱就沿用_背景那一圈真的會讀() {
    let d = tempfile::tempdir().unwrap();
    let inbox = inbox_dir(&d.path().join("work"));
    report::change(&inbox, |r| r.owned_by("muse".into(), Some("me@x.test".into()), String::new())).unwrap();
    let program = fake_program(d.path(), "echo 'Usage: 40% of free weekly limit'");
    let muse = Muse { program, ..Muse::here("muse", &inbox, "N1", |_| None).unwrap() };
    let run = tokio::spawn(async move { muse.keep_reading(|_| {}).await });
    for _ in 0..200 {
        if !report::read(&inbox).unwrap().quota.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    run.abort();
    let said = report::read(&inbox).unwrap();
    assert_eq!((said.account.unwrap().email.as_str(), said.quota[0].left_pct), ("me@x.test", 60));
}

#[test]
fn _9240_只收信的橋開著就有這一圈_收尾時一起停() {
    let src = include_str!("../../headless.rs");
    let inbox = src.split("fn run_inbox(").nth(1).unwrap();
    assert!(inbox.contains("muse_quota::start(&cfg.engine, &cfg.dir, ") && inbox.contains("quota.into_iter().for_each(|task| task.abort())"));
}
