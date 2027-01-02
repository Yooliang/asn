use super::host_state::{hands_mail_over, trouble, HostState, HOST_FILE};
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
fn _8211_帳號停用時說停用_不叫人重新登入_恢復後就不說() {
    let home = tempfile::tempdir().unwrap();
    let dir = inbox_dir(home.path());
    let mut h = HostState::begin(&dir);
    h.note(&dir, 1_000, &Ok::<usize, String>(0));
    h.note(&dir, 61_000, &Err::<usize, String>("inbox HTTP 401 tenant_inactive".into()));
    let t = trouble(home.path(), 61_000, true).unwrap();
    assert!(t.contains("這個帳號目前停用中") && t.contains("最後一次收信成功是 1 分鐘前") && !t.contains("asn-bridge login") && !t.contains("失效"), "{t}");
    h.note(&dir, 62_000, &Ok::<usize, String>(1));
    assert_eq!(trouble(home.path(), 62_000, true), None);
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

#[cfg(unix)]
fn lock_up(dir: &std::path::Path, mode: u32) -> bool {
    use std::os::unix::fs::PermissionsExt;
    let set = |p: std::path::PathBuf, m: u32| std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
    set(dir.join(super::INBOX_FILE), if mode == 0o700 { 0o600 } else { 0o400 });
    set(dir.to_path_buf(), mode);
    let probe = dir.join("權限試寫");
    let held = std::fs::write(&probe, b"x").is_err();
    let _ = std::fs::remove_file(probe);
    held
}

fn leftovers(dir: &std::path::Path) -> Vec<String> {
    std::fs::read_dir(dir).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.starts_with(".write-check")).collect()
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn _8598_整個信箱資料夾不能寫_狀況檔停在_ok_查信箱時照樣說寫不進去() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let home = tempfile::tempdir().unwrap();
    let dir = inbox_dir(home.path());
    let deliver = Arc::new(AtomicBool::new(false));
    let d2 = deliver.clone();
    let fake = Fake::start(move |req: &Req, _| match req.action().as_str() {
        "inbox" if d2.load(Ordering::SeqCst) => Resp::ok(json!({"messages": [{"id": "aaaaaaaa-0000-0000-0000-000000000001", "from_node": "W", "body": "x"}]})),
        "inbox" => Resp::ok(json!({"messages": []})),
        _ => Resp::ok(json!({"ok": true})),
    });
    let mut store = InboxStore::open(&dir).unwrap();
    store.append("bbbbbbbb-0000-0000-0000-000000000002", &json!({"id": "bbbbbbbb-0000-0000-0000-000000000002", "body": "舊信"})).unwrap();
    let (wake, shutdown) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let h = tokio::spawn(run_loop(super::tests::relay(&fake.url()), store, cfg_for(&dir, "T"), Arc::new(BridgeLog::new(None)), wake.clone(), shutdown.clone()));
    for _ in 0..200 {
        if dir.join(HOST_FILE).exists() && file(&dir)[0] != "0" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(file(&dir)[1], "ok");
    if !lock_up(&dir, 0o500) {
        lock_up(&dir, 0o700);
        shutdown.notify_one();
        h.await.unwrap();
        eprintln!("略過：這個帳號不受資料夾權限限制（root），在 CI 的一般帳號下會跑");
        return;
    }
    let before = fake.of("inbox").len();
    deliver.store(true, Ordering::SeqCst);
    wake.notify_one();
    for _ in 0..200 {
        if fake.of("inbox").len() >= before + 2 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let pulled = fake.of("inbox").len() - before;
    let state = file(&dir);
    let warned = trouble(home.path(), crate::heartbeat::now_ms(), true);
    let left = leftovers(&dir);
    shutdown.notify_one();
    h.await.unwrap();
    lock_up(&dir, 0o700);
    assert!(pulled >= 2, "{pulled}");
    assert!(fake.of("ack").is_empty());
    assert_eq!(state[1], "ok", "資料夾不能寫時狀況檔也寫不進去，停在上一次的 ok");
    let t = warned.expect("狀況檔停在 ok 也要說寫不進去");
    assert!(t.contains("寫不進這台的信箱") && t.contains("磁碟空間") && t.contains("最後一次收信成功是"), "{t}");
    assert!(left.is_empty(), "{left:?}");
    assert_eq!(trouble(home.path(), crate::heartbeat::now_ms(), true), None);
}

#[cfg(target_os = "linux")]
#[test]
fn _8598_磁碟沒有空間_狀況檔停在_ok_查信箱時照樣說寫不進去_不留試寫檔() {
    let home = tempfile::tempdir().unwrap();
    let dir = inbox_dir(home.path());
    let mut store = InboxStore::open(&dir).unwrap();
    store.append("bbbbbbbb-0000-0000-0000-000000000002", &json!({"id": "bbbbbbbb-0000-0000-0000-000000000002", "body": "舊信"})).unwrap();
    let mut h = HostState::begin(&dir);
    h.note(&dir, 1_000, &Ok::<usize, String>(0));
    let full = |_: &std::path::Path| std::fs::OpenOptions::new().write(true).open("/dev/full");
    let err = super::host_state::writable(&dir, &full).unwrap_err();
    assert_eq!(err.raw_os_error(), Some(libc::ENOSPC), "{err}");
    let t = super::host_state::trouble_with(home.path(), 61_000, true, &full).expect("沒有空間要說");
    assert!(t.contains("寫不進這台的信箱") && t.contains("磁碟空間") && t.contains("最後一次收信成功是 1 分鐘前"), "{t}");
    assert_eq!(file(&dir)[1], "ok");
    assert_eq!(trouble(home.path(), 61_000, true), None);
    assert!(leftovers(&dir).is_empty());
    let names: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(names.len(), 2, "{names:?}");
}

#[test]
fn _9500_收件匣的主機記下自己是哪一個程序_舊格式照樣讀得懂() {
    let d = tempfile::tempdir().unwrap();
    let dir = inbox_dir(d.path());
    super::ensure_dir(&dir).unwrap();
    for once in [false, true] {
        HostState::begin_as(&dir, once);
        let me = Some(std::process::id());
        assert_eq!((hands_mail_over(d.path(), || me), hands_mail_over(d.path(), || Some(1)), hands_mail_over(d.path(), || None)), (true, false, once));
    }
    std::fs::write(dir.join(HOST_FILE), "5 login 3 once").unwrap();
    assert_eq!((hands_mail_over(d.path(), || Some(std::process::id())), hands_mail_over(d.path(), || None)), (false, true));
    assert!(trouble(d.path(), 10, false).unwrap().contains("登入已經失效"));
    std::fs::remove_file(dir.join(HOST_FILE)).unwrap();
    assert!(!hands_mail_over(d.path(), || unreachable!("沒有收件匣就不用去找誰在收信")));
}

#[cfg(target_os = "linux")]
#[test]
fn _9500_容器重開後編號一樣的別的程序_不當成收件匣的主機() {
    let d = tempfile::tempdir().unwrap();
    let dir = inbox_dir(d.path());
    super::ensure_dir(&dir).unwrap();
    let me = std::process::id();
    let started = crate::heartbeat::process_started_ms(me).unwrap();
    HostState::begin_as(&dir, false);
    assert!(std::fs::read_to_string(dir.join(HOST_FILE)).unwrap().ends_with(&format!("pid={me} started={started}")));
    for (at, same) in [(started, true), (started - 60_000, false)] {
        std::fs::write(dir.join(HOST_FILE), format!("5 ok 0 pid={me} started={at}")).unwrap();
        assert_eq!(hands_mail_over(d.path(), || Some(me)), same);
    }
}
