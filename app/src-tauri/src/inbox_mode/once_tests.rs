use super::book::{finish, shelved};
use super::host_state::{trouble, HostState, HOST_FILE};
use super::once::{receive, run_once, say_here, turn};
use super::tests::{cfg_for, relay};
use super::*;
use crate::bridge::tests::ledger_it::world::{letter_id, said, World, PAIR};
use crate::cli::testsupport::{Fake, Req, Resp};
use crate::nowin::NoWindow;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

const ROLE: &str = "INBOX_ONCE_9240_URL";
const HERE: &str = "inbox_mode::once_tests::子程序入口_叫一次收一次";
const ME: &str = "n:T/T-收件匣";

struct Box_ {
    fake: Fake,
    mails: Arc<Mutex<Vec<Value>>>,
}

fn letters(n: std::ops::Range<usize>) -> Vec<Value> {
    n.map(|i| said(i as u64, "T")).collect()
}

fn mailbox(mails: Vec<Value>, other: impl Fn(&Req) -> Option<Resp> + Send + Sync + 'static) -> Box_ {
    let mails = Arc::new(Mutex::new(mails));
    let held = mails.clone();
    let fake = Fake::start(move |req: &Req, _| {
        if let Some(answer) = other(req) {
            return answer;
        }
        match req.action().as_str() {
            "inbox" => Resp::ok(json!({ "messages": held.lock().unwrap().iter().take(INBOX_FULL).cloned().collect::<Vec<_>>() })),
            "ack" => {
                let body = req.json();
                held.lock().unwrap().retain(|m| !body["ids"].as_array().unwrap().contains(&m["id"]));
                Resp::ok(json!({ "ok": true }))
            }
            "room_list" => Resp::ok(json!({ "rooms": [] })),
            _ => Resp::ok(json!({ "ok": true })),
        }
    });
    Box_ { fake, mails }
}

async fn once(b: &Fake, home: &Path) -> once::Got {
    let mut cfg = cfg_for(&inbox_dir(home), "T-收件匣");
    cfg.ledger_home = home.to_path_buf();
    run_once(&*relay(&b.url()), InboxStore::open(&cfg.dir).unwrap(), &cfg, &|_| {}).await
}

async fn received(b: &Fake, home: &Path) -> (i32, Vec<String>) {
    let cfg = cfg_for(&inbox_dir(home), "T");
    let install = crate::self_update::Install::at(home.join("bin/asn-bridge"), "0.5.5");
    let heard = Mutex::new(vec![]);
    let hear = |l: &str| heard.lock().unwrap().push(l.to_string());
    let code = receive(relay(&b.url()), InboxStore::open(&cfg.dir).unwrap(), cfg, Arc::new(BridgeLog::new(None)), install, home.join("work"), &hear).await;
    (code, heard.into_inner().unwrap())
}

fn state(home: &Path) -> String {
    std::fs::read_to_string(inbox_dir(home).join(HOST_FILE)).unwrap()
}

#[tokio::test]
async fn _9240_叫一次就把積著的信全部收完_名單回報一次_再叫一次不重收() {
    let d = tempfile::tempdir().unwrap();
    let b = mailbox(letters(1..121), |_| None);
    let got = once(&b.fake, d.path()).await;
    assert_eq!(got, once::Got { mail: Ok(()), rooms: Ok(()), listed: true });
    assert_eq!(all_mails(&inbox_dir(d.path())).len(), 120);
    assert!(b.mails.lock().unwrap().is_empty());
    let asked = b.fake.actions();
    assert_eq!(asked.iter().filter(|a| *a == "roster").count(), 1);
    assert!(asked.iter().position(|a| a == "roster") < asked.iter().position(|a| a == "inbox"), "{asked:?}");
    b.mails.lock().unwrap().extend(letters(120..122));
    once(&b.fake, d.path()).await;
    assert_eq!(all_mails(&inbox_dir(d.path())).len(), 121);
    assert_eq!(read_jsonl(&inbox_dir(d.path()).join(INBOX_FILE)).len(), 121);
}

#[tokio::test]
async fn _9240_額度用完_叫一次也會告訴等回信的人_下一次不再說() {
    let d = tempfile::tempdir().unwrap();
    let mut letter = said(1, "T");
    (letter["expects_reply"], letter["created_at"]) = (json!(true), json!(crate::cli::iso(now_ms())));
    let id = letter["id"].clone();
    let b = mailbox(vec![letter], |_| None);
    once(&b.fake, d.path()).await;
    assert!(b.fake.of("bridge_notice").is_empty());
    report::change(&inbox_dir(d.path()), |r| r.limited(false, None, now_ms())).unwrap();
    for _ in 0..2 {
        once(&b.fake, d.path()).await;
    }
    let told = b.fake.of("bridge_notice");
    assert_eq!((told.len(), &told[0].json()["reply_to"]), (1, &id));
}

#[tokio::test]
async fn _9240_帳本裡的信也收_做完的下一次叫起來才說() {
    let (d, w) = (tempfile::tempdir().unwrap(), World::start().on(&[(ME, "T-收件匣")]));
    once(&w.fake, d.path()).await;
    w.say(ME, 1);
    assert_eq!(once(&w.fake, d.path()).await.mail, Ok(()));
    let dir = inbox_dir(d.path());
    let open = |now| shelved(d.path(), &dir, now, false).letters;
    assert_eq!(open(now_ms()).len(), 1);
    assert!(all_mails(&dir).is_empty() && w.seat(ME).done.is_empty());
    finish(d.path(), &open(now_ms())[0], now_ms()).unwrap();
    once(&w.fake, d.path()).await;
    assert_eq!(w.seat(ME).done, [1]);
}

#[tokio::test]
async fn _9240_交出去四次沒做完的_叫一次也會跟寄件人說() {
    let (d, w) = (tempfile::tempdir().unwrap(), World::start().on(&[(ME, "T-收件匣")]));
    once(&w.fake, d.path()).await;
    w.say(ME, 1);
    once(&w.fake, d.path()).await;
    let ledger = crate::ledger_files::Ledger::at(d.path());
    let hour = 3_600_000;
    for ago in [5, 4, 3, 2] {
        assert_eq!(crate::ledger_hand::ledger_take(&ledger, &json!({ "room": PAIR }), ME, 1, "cli-1", now_ms() as i64 - ago * hour)["ok"], true);
    }
    once(&w.fake, d.path()).await;
    let told = w.bodies("bridge_notice");
    assert_eq!(told.len(), 1);
    assert_eq!(told[0]["reply_to"], letter_id(1));
}

#[tokio::test]
async fn _9240_沒做完的信擋住後面的_說先處理幾封_不說收完了() {
    let (d, w) = (tempfile::tempdir().unwrap(), World::start().on(&[(ME, "T-收件匣")]));
    once(&w.fake, d.path()).await;
    (1..=50).for_each(|n| w.say(ME, n));
    let got = once(&w.fake, d.path()).await;
    assert!(got.rooms.is_ok() && got.mail.is_err(), "{got:?}");
    assert!(got.lines()[0].contains("擋住"), "{:?}", got.lines());
}

#[tokio::test]
async fn _9240_群組積了兩千多則_一次收到底() {
    let d = tempfile::tempdir().unwrap();
    const LAST: u64 = 2_150;
    let b = mailbox(vec![], |r| match r.action().as_str() {
        "room_list" => Some(Resp::ok(json!({ "rooms": [{ "id": "g1", "name": "專案群", "created_at": "2026-12-24T00:00:00Z", "last_seq": LAST, "mine": [{ "member": "T~T", "read_seq": 1 }] }] }))),
        "room_read" => {
            let since: u64 = r.param("since").unwrap().parse().unwrap();
            let page: Vec<Value> = (since + 1..=LAST).take(100).map(|n| json!({ "seq": n, "from": "W~W", "from_name": "W", "body": "x", "at": "2026-12-24T00:00:00Z", "for_me": n == LAST })).collect();
            Some(Resp::ok(json!({ "messages": page, "last_seq": LAST })))
        }
        _ => None,
    });
    assert_eq!(once(&b.fake, d.path()).await.rooms, Ok(()));
    assert_eq!(all_mails(&inbox_dir(d.path())).len(), 1);
}

#[test]
fn _9240_上一次還沒做完_這次讓開_常駐的不受影響() {
    let d = tempfile::tempdir().unwrap();
    let heard = Mutex::new(vec![]);
    let hear = |l: &str| heard.lock().unwrap().push(l.to_string());
    let first = turn(true, d.path(), &hear);
    assert!(matches!(first, Some(Some(_))));
    assert!(turn(true, d.path(), &hear).is_none());
    assert!(heard.lock().unwrap()[0].contains("上一次收信還沒做完"));
    assert!(matches!(turn(false, d.path(), &hear), Some(None)));
    drop(first);
    assert!(matches!(turn(true, d.path(), &hear), Some(Some(_))));
}

#[tokio::test]
async fn _9240_群組收不到_信照收_說沒有收完() {
    let d = tempfile::tempdir().unwrap();
    let b = mailbox(letters(1..3), |r| (r.action() == "room_list").then(|| Resp::json(500, json!({ "error": "internal" }))));
    let (code, said) = received(&b.fake, d.path()).await;
    assert_eq!((code, all_mails(&inbox_dir(d.path())).len()), (1, 2));
    assert!(said.len() == 2 && said[0].contains("沒有收完：連不上 ASN") && said[1].contains("--once"), "{said:?}");
    assert!(trouble(d.path(), now_ms(), false).unwrap().contains("連不上 ASN"));
}

#[tokio::test]
async fn _9240_登入失效_停用_各說各的_信箱一直收不完也會停() {
    let d = tempfile::tempdir().unwrap();
    for (error, words) in [(json!({ "error": "unauthorized" }), "asn-bridge login"), (json!({ "error": "unauthorized", "code": "tenant_inactive" }), "停用")] {
        let b = mailbox(vec![], move |_| Some(Resp::json(401, error.clone())));
        let (code, said) = received(&b.fake, d.path()).await;
        assert!(code == 1 && said.len() == 2 && said[0].contains(words), "{said:?}");
    }
    let n = AtomicUsize::new(1);
    let b = mailbox(vec![], move |r| (r.action() == "inbox").then(|| Resp::ok(json!({ "messages": [said(n.fetch_add(1, Ordering::SeqCst) as u64, "T")] }))));
    let (code, said) = received(&b.fake, d.path()).await;
    assert!(code == 1 && said[0].contains("一次收不完"), "{said:?}");
    assert_eq!(b.fake.of("inbox").len(), 100);
}

#[tokio::test]
async fn _9240_名單被拒_信收完就算成功_但要說() {
    let d = tempfile::tempdir().unwrap();
    let b = mailbox(letters(1..2), |r| (r.action() == "roster").then(|| Resp::json(403, json!({ "error": "forbidden" }))));
    let (code, said) = received(&b.fake, d.path()).await;
    assert!(code == 0 && said.len() == 2 && said[0].contains("asn-cli inbox") && said[1].contains("名單"), "{said:?}");
}

#[tokio::test]
async fn _9240_遠端要求更新或安裝_當場回不能_帳號也回報一次() {
    let d = tempfile::tempdir().unwrap();
    let b = mailbox(vec![], |r| (r.action() == "asn_presence").then(|| Resp::ok(json!({ "ok": true, "update_requested": true, "setup_requested": true, "setup_requested_by": "u1" }))));
    let install = crate::self_update::Install::at(d.path().join("bin/asn-bridge"), "0.5.5");
    say_here(&relay(&b.fake.url()), &install, &BridgeLog::new(None), d.path()).await;
    let only = |action: &str| {
        let sent = b.fake.of(action);
        assert_eq!(sent.len(), 1, "{action}");
        sent[0].json()
    };
    assert_eq!(only("asn_presence")["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(only("asn_update_result"), json!({ "ok": false, "detail": "這台叫一次才收一次信，不能從遠端更新，請在這台重新安裝新版" }));
    assert_eq!(only("asn_setup_result")["ok"], false);
    assert!(only("acct_report")["accounts"].is_array());
}

#[test]
fn _9240_沒有一直開著是正常的_剛收過不多說_久了提醒先收_出過錯馬上說() {
    let d = tempfile::tempdir().unwrap();
    let dir = inbox_dir(d.path());
    let good: Result<usize, String> = Ok(0);
    HostState::begin_as(&dir, true).note(&dir, 1_000_000, &good);
    assert_eq!(trouble(d.path(), 1_060_000, false), None);
    let old = trouble(d.path(), 1_000_000 + 7_200_000, false).unwrap();
    assert!(old.contains("最後一次收信成功是 2 小時前") && old.contains("asn-bridge run --inbox --once") && !old.contains("沒有在跑"), "{old}");
    let mut h = HostState::begin_as(&dir, true);
    h.note(&dir, 8_200_000, &Err::<usize, _>("inbox HTTP 502".into()));
    let down = trouble(d.path(), 8_200_000, false).unwrap();
    assert!(down.contains("連不上 ASN") && down.contains("--once"), "{down}");
    h.note(&dir, 8_300_000, &Err::<usize, _>("inbox HTTP 401 unauthorized".into()));
    assert!(trouble(d.path(), 8_300_000, false).unwrap().contains("登入已經失效"));
    HostState::begin(&dir).note(&dir, 9_000_000, &good);
    assert!(!state(d.path()).contains("once"));
    assert!(trouble(d.path(), 9_000_000, false).unwrap().contains("沒有在跑"));
}

#[test]
fn 子程序入口_叫一次收一次() {
    if std::env::var(ROLE).is_err() {
        return;
    }
    let args = ["run", "--inbox", "--once"].map(String::from);
    let code = crate::headless::main_with(&args);
    println!("結束碼={code}");
}

#[test]
fn _9240_整支跑一次_真的會自己結束_收信鎖放開_常駐的在跑就讓開() {
    let d = tempfile::tempdir().unwrap();
    let home = d.path();
    let b = mailbox(letters(1..3), |_| None);
    crate::private_fs::create_dir_all(&home.join(".asn")).unwrap();
    std::fs::write(home.join(".asn/T.key"), "fake-key").unwrap();
    let run = || {
        let mut c = std::process::Command::new(std::env::current_exe().unwrap());
        c.no_window().args(["--exact", HERE, "--nocapture"]).env(ROLE, "1").env("HOME", home).env("USERPROFILE", home).env("ASN_HOME", home.join(".asn")).env("ASN_RELAY_URL", b.fake.url()).env("ASN_RELAY_ID", "T");
        for k in ["CLAUDE_CONFIG_DIR", "ASN_CLAUDE_HOME", "CODEX_HOME", "GROK_HOME", "ASN_RELAY_KEY", "ASN_INBOX_NAME", "ASN_BRIDGE_INBOX", "ASN_BRIDGE_ENGINE_ONLY", "ASN_RESPOND"] {
            c.env_remove(k);
        }
        let mut child = c.stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).spawn().unwrap();
        let ended = (0..600).any(|_| child.try_wait().unwrap().is_some() || { std::thread::sleep(Duration::from_millis(100)); false });
        if !ended {
            child.kill().unwrap();
        }
        let out = child.wait_with_output().unwrap();
        assert!(ended, "一分鐘還沒自己結束");
        format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr))
    };
    let said = run();
    assert!(said.contains("結束碼=0") && said.contains("信收完了"), "{said}");
    let work = crate::identity::work_dir(&home.join(".asn"), "T");
    let pid = crate::bridge::lock::pid_file(&work);
    assert!(!pid.exists(), "{said}");
    let person = crate::person::Person::of(&home.join(".asn"), "T");
    assert_eq!(all_mails(&inbox_dir(&person.home_of("inbox"))).len(), 2);
    assert!(!b.fake.of("asn_presence").is_empty() && !b.fake.of("acct_report").is_empty());
    assert!(b.fake.of("asn_presence")[0].json()["caps"].get("residency").is_none());
    std::fs::write(work.join(crate::cloud_node::FILE), r#"{"account":{"vendor":"grok","email":"me@x.test"}}"#).unwrap();
    run();
    let caps = b.fake.of("asn_presence").last().unwrap().json()["caps"].clone();
    assert_eq!(caps, json!({ "cloud_presence": 1, "residency": 2 }));
    assert!(b.fake.of("acct_report").last().unwrap().json()["accounts"].to_string().contains("me@x.test"));
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        let exe = home.join("asn-bridge");
        std::os::unix::fs::symlink("/bin/sleep", &exe).unwrap();
        let mut child = std::process::Command::new(&exe).arg0("sleep").arg("60").no_window().spawn().unwrap();
        std::fs::write(&pid, child.id().to_string()).unwrap();
        let asked = b.fake.of("inbox").len();
        let said = run();
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(said.contains("結束碼=3") && said.contains("已在跑"), "{said}");
        assert_eq!(b.fake.of("inbox").len(), asked);
    }
}

#[tokio::test]
async fn _9240_登入失效_雲端代理叫他用雲端那種登入_一般主機照舊() {
    let d = tempfile::tempdir().unwrap();
    for cloud in [false, true] {
        if cloud {
            crate::cloud_node::joined(&d.path().join("work"), "t1-cloud", None);
        }
        let b = mailbox(vec![], |_| Some(Resp::json(401, json!({ "error": "unauthorized" }))));
        let (_, said) = received(&b.fake, d.path()).await;
        assert!(said[0].contains("asn-bridge login") && said[0].contains("asn-bridge login --cloud") == cloud, "{cloud} {said:?}");
    }
}
