use super::host_state::{trouble, HostState, HOST_FILE};
use super::{inbox_dir, run_loop, tests::cfg_for, InboxStore};
use crate::bridge::core::BridgeLog;
use crate::cli::testsupport::{Fake, Req, Resp};
use serde_json::json;
use std::sync::Arc;
use tokio::sync::Notify;

fn file(dir: &std::path::Path) -> Vec<String> {
    std::fs::read_to_string(dir.join(HOST_FILE)).unwrap().split(' ').map(String::from).collect()
}

#[test]
fn _7975_連不上從第一次失敗算起_通了就清掉_重開後記得上次成功的時間() {
    let home = tempfile::tempdir().unwrap();
    let dir = inbox_dir(home.path());
    let down = |now| trouble(home.path(), now, true);
    let (good, net): (Result<usize, String>, Result<usize, String>) = (Ok(0), Err("inbox HTTP 502".into()));
    let mut h = HostState::begin(&dir);
    assert_eq!(down(1_000), None);
    h.note(&dir, 1_000, &good);
    h.note(&dir, 60_000, &net);
    h.note(&dir, 200_000, &net);
    assert_eq!(down(239_000), None);
    let t = down(240_000).unwrap();
    assert!(t.contains("已經 3 分鐘連不上 ASN") && t.contains("最後一次收信成功是 3 分鐘前"), "{t}");
    h.note(&dir, 241_000, &Err::<usize, _>("inbox HTTP 401 unauthorized".into()));
    assert!(down(241_000).unwrap().contains("登入已經失效"));
    h.note(&dir, 242_000, &good);
    assert_eq!(down(9_999_000), None);
    HostState::begin(&dir);
    assert_eq!(down(302_000), None);
    let t = trouble(home.path(), 302_000, false).unwrap();
    assert!(t.contains("沒有在跑") && t.contains("最後一次收信成功是 1 分鐘前"), "{t}");
}

#[test]
fn _7975_一直正常時最多三十秒寫一次檔() {
    let home = tempfile::tempdir().unwrap();
    let mut h = HostState::begin(home.path());
    let good: Result<usize, String> = Ok(0);
    let at = |h: &mut HostState, now| {
        h.note(home.path(), now, &good);
        file(home.path())[0].clone()
    };
    assert_eq!([at(&mut h, 1_000), at(&mut h, 30_999), at(&mut h, 31_000)], ["1000", "1000", "31000"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn _7975_主機收信被拒就記成登入失效() {
    let d = tempfile::tempdir().unwrap();
    let fake = Fake::start(|req: &Req, _| if req.action() == "inbox" { Resp::json(401, json!({"error": "unauthorized"})) } else { Resp::ok(json!({"ok": true})) });
    let (wake, shutdown) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let h = tokio::spawn(run_loop(super::tests::relay(&fake.url()), InboxStore::open(d.path()).unwrap(), cfg_for(d.path(), "T"), Arc::new(BridgeLog::new(None)), wake, shutdown.clone()));
    for _ in 0..200 {
        if d.path().join(HOST_FILE).exists() && file(d.path())[1] == "login" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let got = file(d.path());
    shutdown.notify_one();
    h.await.unwrap();
    assert_eq!(got[1], "login");
}

#[test]
fn 收到的信寫不進信箱檔_查信箱時馬上說_寫得進去就不說() {
    let home = tempfile::tempdir().unwrap();
    let dir = inbox_dir(home.path());
    let mut h = HostState::begin(&dir);
    h.note(&dir, 1_000, &Ok::<usize, String>(0));
    h.note(&dir, 61_000, &Err::<usize, String>(format!("{}: 1 封", super::WRITE_FAILED)));
    let t = trouble(home.path(), 61_000, true).unwrap();
    assert!(t.contains("寫不進這台的信箱") && t.contains("磁碟空間") && t.contains("最後一次收信成功是 1 分鐘前") && !t.contains("連不上"), "{t}");
    assert_eq!(file(&dir)[1], "write");
    h.note(&dir, 62_000, &Ok::<usize, String>(1));
    assert_eq!(trouble(home.path(), 62_000, true), None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn 主機收到信卻寫不進信箱檔_記成寫不進去() {
    let d = tempfile::tempdir().unwrap();
    std::fs::create_dir(d.path().join(super::INBOX_FILE)).unwrap();
    let fake = Fake::start(|req: &Req, _| match req.action().as_str() {
        "inbox" => Resp::ok(json!({"messages": [{"id": "aaaaaaaa-0000-0000-0000-000000000001", "from_node": "W", "body": "x"}]})),
        _ => Resp::ok(json!({"ok": true})),
    });
    let (wake, shutdown) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let store = InboxStore::open(d.path()).unwrap();
    let h = tokio::spawn(run_loop(super::tests::relay(&fake.url()), store, cfg_for(d.path(), "T"), Arc::new(BridgeLog::new(None)), wake, shutdown.clone()));
    for _ in 0..200 {
        if d.path().join(HOST_FILE).exists() && file(d.path())[1] == "write" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let got = file(d.path());
    shutdown.notify_one();
    h.await.unwrap();
    assert_eq!(got[1], "write");
    assert!(fake.of("ack").is_empty());
}
