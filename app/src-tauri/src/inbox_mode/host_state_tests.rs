use super::host_state::{trouble, HostState, HOST_FILE};
use super::{inbox_dir, run_loop, tests::cfg_for, InboxStore};
use crate::bridge::core::BridgeLog;
use crate::cli::testsupport::{Fake, Req, Resp};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::Notify;

fn file(dir: &std::path::Path) -> Value {
    serde_json::from_slice(&std::fs::read(dir.join(HOST_FILE)).unwrap()).unwrap()
}

#[test]
fn _7975_連不上從第一次失敗算起_通了就清掉_重開後記得上次成功的時間() {
    let home = tempfile::tempdir().unwrap();
    let dir = inbox_dir(home.path());
    let down = |now| trouble(home.path(), now, |p, s| (p, s) == (7, Some(1)));
    let (good, net): (Result<usize, String>, Result<usize, String>) = (Ok(0), Err("inbox HTTP 502".into()));
    let mut h = HostState::begin(&dir, 7, Some(1));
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
    HostState::begin(&dir, 8, None);
    let t = down(302_000).unwrap();
    assert!(t.contains("沒有在跑") && t.contains("最後一次收信成功是 1 分鐘前"), "{t}");
}

#[test]
fn _7975_一直正常時最多三十秒寫一次檔() {
    let home = tempfile::tempdir().unwrap();
    let mut h = HostState::begin(home.path(), 7, None);
    let good: Result<usize, String> = Ok(0);
    let at = |h: &mut HostState, now| {
        h.note(home.path(), now, &good);
        file(home.path())["ok_at"].as_u64()
    };
    assert_eq!([at(&mut h, 1_000), at(&mut h, 30_999), at(&mut h, 31_000)], [Some(1_000), Some(1_000), Some(31_000)]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn _7975_主機收信被拒就記成登入失效_帶自己的程序編號() {
    let d = tempfile::tempdir().unwrap();
    let fake = Fake::start(|req: &Req, _| if req.action() == "inbox" { Resp::json(401, json!({"error": "unauthorized"})) } else { Resp::ok(json!({"ok": true})) });
    let (wake, shutdown) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let h = tokio::spawn(run_loop(super::tests::relay(&fake.url()), InboxStore::open(d.path()).unwrap(), cfg_for(d.path(), "T"), Arc::new(BridgeLog::new(None)), wake, shutdown.clone()));
    for _ in 0..200 {
        if d.path().join(HOST_FILE).exists() && file(d.path())["bad"] == "login" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let got = file(d.path());
    shutdown.notify_one();
    h.await.unwrap();
    assert_eq!((got["bad"].clone(), got["pid"].as_u64()), (json!("login"), Some(u64::from(std::process::id()))));
}
