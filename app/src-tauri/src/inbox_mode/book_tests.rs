use super::book::{finish, shelved, Shelved};
use super::*;
use crate::bridge::tests::ledger_it::fake::DmFake;
use crate::bridge::tests::ledger_it::world::{events, letter_id, mention, said, World, PAIR, TEAM};
use crate::ledger_files::Ledger;
use std::sync::Mutex;

const ME: &str = "n:T/T-收件匣";
const KEY: &str = "T~T-收件匣";
const NOW: u64 = 1_798_100_000_000;

struct Host {
    _d: tempfile::TempDir,
    home: PathBuf,
    dir: PathBuf,
    store: InboxStore,
    read: rooms::Read,
    log: Mutex<Vec<String>>,
}

fn host() -> Host {
    host_in(tempfile::tempdir().unwrap())
}

fn host_in(d: tempfile::TempDir) -> Host {
    let home = d.path().to_path_buf();
    let dir = inbox_dir(&home);
    let mut store = InboxStore::open(&dir).unwrap();
    store.keep_book(&home);
    Host { store, read: rooms::Read::load(&dir, &|_| {}), dir, home, log: Mutex::new(vec![]), _d: d }
}

impl Host {
    async fn round(&mut self, w: &World) -> (Result<usize, String>, Result<usize, String>) {
        self.round_at(w, NOW).await
    }

    async fn round_at(&mut self, w: &World, now: u64) -> (Result<usize, String>, Result<usize, String>) {
        let api = tests::relay(&w.fake.url());
        let Host { store, read, log, .. } = self;
        let lg = |l: &str| log.lock().unwrap().push(l.to_string());
        let iso = || "2026-12-24T01:00:00.000Z".to_string();
        if store.book_expected() {
            let rooms = rooms::pull(&*api, store, read, &|_| None, now, &iso, &lg).await;
            return (pull_once(&*api, store, &iso, &lg).await, rooms);
        }
        let mail = pull_once(&*api, store, &iso, &lg).await;
        (mail, rooms::pull(&*api, store, read, &|_| None, now, &iso, &lg).await)
    }

    async fn opened(w: &World) -> Host {
        let mut h = host();
        let (mail, rooms) = h.round(w).await;
        assert!(mail.is_ok() && rooms.is_ok(), "{mail:?} {rooms:?}");
        h
    }

    fn again(self) -> Host {
        let Host { _d, store, .. } = self;
        drop(store);
        host_in(_d)
    }

    fn letters(&self, all: bool) -> Vec<Shelved> {
        shelved(&self.home, &self.dir, NOW, all).letters
    }

    fn open(&self) -> Vec<String> {
        self.letters(false).iter().map(|l| l.record["body"].as_str().unwrap().to_string()).collect()
    }

    fn filed(&self) -> Vec<String> {
        all_mails(&self.dir).iter().map(|m| m["body"].as_str().unwrap().to_string()).collect()
    }

    fn done(&self, body: &str) {
        let letters = self.letters(false);
        finish(&self.home, letters.iter().find(|l| l.record["body"] == body).unwrap(), NOW).unwrap();
    }
}

fn sorted(mut v: Vec<Value>) -> Vec<Value> {
    v.sort_by_key(|m| m["id"].as_str().map(String::from));
    v
}

#[tokio::test]
async fn _5162_開關關著_問的事和順序照舊_不建帳本資料夾() {
    let w = World::start();
    w.loose.lock().unwrap().push(said(1, "T-收件匣"));
    w.team(json!([{ "member": KEY, "read_seq": 0 }]), vec![mention(1, &["T-收件匣"])]);
    let mut h = host();
    let _ = h.round(&w).await;
    let _ = h.round(&w).await;
    assert_eq!(w.fake.actions(), ["inbox", "ack", "room_list", "room_read", "inbox", "room_list"]);
    assert_eq!(h.filed(), ["第1封", "群組第1則"]);
    assert!(!h.home.join("ledger").exists(), "開關關著不碰帳本");
}

#[tokio::test]
async fn _5162_後台真的回的那一份_從帳本列出來的和舊信箱存下來的欄位相同() {
    let real: Value = serde_json::from_str(include_str!("../../../../shared/test-vectors/node-read.json")).unwrap();
    let old = World::start();
    old.loose.lock().unwrap().extend(real["inbox"].as_array().unwrap().iter().cloned());
    let mut before = host();
    before.round(&old).await.0.unwrap();
    let new = World::start();
    *new.dm.lock().unwrap() = DmFake { on: true, replay: Some(real.clone()), ..Default::default() };
    let mut after = host();
    let _ = after.round(&new).await;
    let stored: Vec<Value> = all_mails(&before.dir).into_iter().map(|mut m| { m.as_object_mut().unwrap().remove("received_at"); m }).collect();
    let listed: Vec<Value> = after.letters(false).into_iter().map(|l| l.record).collect();
    assert_eq!(listed.len(), 5);
    assert_eq!(sorted(listed), sorted(stored));
    assert!(after.filed().is_empty(), "不再另存一份");
}

#[tokio::test]
async fn _5162_先寫進帳本才說送達_做完才說處理好_重開不重收() {
    let w = World::start().on(&[(ME, "T-收件匣")]);
    let mut h = Host::opened(&w).await;
    w.say(ME, 1);
    w.say(ME, 2);
    let _ = h.round(&w).await;
    assert_eq!(h.open(), ["第1封", "第2封"]);
    assert_eq!((w.seat(ME).delivered, w.seat(ME).done), (2, vec![]), "收下只算送達");
    assert!(h.filed().is_empty() && w.fake.of("ack").is_empty());
    h.done("第1封");
    let _ = h.round(&w).await;
    assert_eq!((w.seat(ME).done, w.seat(ME).read), (vec![1], 1), "標完成也算看過");
    let mut h = h.again();
    let _ = h.round(&w).await;
    assert_eq!(h.open(), ["第2封"]);
    assert_eq!(h.letters(true).iter().map(|l| l.over).collect::<Vec<_>>(), [true, false]);
}

#[tokio::test]
async fn _5162_舊信箱檔裡已經有的_帳本不再列一次() {
    let w = World::start().on(&[(ME, "T-收件匣")]);
    w.say(ME, 1);
    w.down.lock().unwrap().push("ack".into());
    let mut h = host();
    assert!(h.round(&w).await.0.is_err(), "確認沒送到，後台還當沒收");
    assert_eq!((h.filed(), h.open()), (vec!["第1封".to_string()], vec![]));
    assert_eq!(events(&h.home, PAIR), [json!(["done", 1, "import"])]);
    let _ = h.round(&w).await;
    assert_eq!(w.seat(ME).done, [1], "照帳本補說一次");
}

#[tokio::test]
async fn _5162_這一輪問不到有哪些對話_帳本裡的信不另存也不確認() {
    let w = World::start().on(&[(ME, "T-收件匣")]);
    let mut h = Host::opened(&w).await;
    w.say(ME, 1);
    let _ = h.round(&w).await;
    w.down.lock().unwrap().push("room_list".into());
    let (mail, rooms) = h.again_round(&w).await;
    assert!(mail.is_ok() && rooms.is_err());
    assert!(h.filed().is_empty() && w.fake.of("ack").is_empty(), "帳本已經有的留著");
    h.done("第1封");
    h.again_round(&w).await.0.unwrap();
    assert_eq!(w.seat(ME).done, [1], "做完了就讓後台知道");
}

impl Host {
    async fn again_round(&mut self, w: &World) -> (Result<usize, String>, Result<usize, String>) {
        self.store.book = None;
        self.store.keep_book(&self.home);
        self.round(w).await
    }
}

#[tokio::test]
async fn _5162_帳本寫不進去_照舊存進信箱檔再確認() {
    let w = World::start().on(&[(ME, "T-收件匣")]);
    let mut h = Host::opened(&w).await;
    let rows = Ledger::at(&h.home).file(PAIR, "jsonl");
    std::fs::create_dir(&rows).unwrap();
    w.say(ME, 1);
    h.round(&w).await.0.unwrap();
    assert_eq!((h.filed(), w.seat(ME).done), (vec!["第1封".to_string()], vec![1]));
    assert!(h.log.lock().unwrap().iter().any(|l| l.contains("not usable, its mail comes from the inbox")));
    assert!(w.fake.of("room_delivered").is_empty(), "沒寫進帳本就不說送達");
    std::fs::remove_dir(&rows).unwrap();
    w.say(ME, 2);
    let _ = h.round(&w).await;
    assert_eq!((h.filed().len(), h.open()), (1, vec!["第2封".to_string()]), "修好就回帳本，收過的不重列");
}

#[tokio::test]
async fn _5162_別的程式正在寫帳本_沒看過的照舊收_不漏信() {
    let w = World::start().on(&[(ME, "T-收件匣")]);
    let mut h = host();
    let other = Ledger::at(&h.home).writer().unwrap();
    let _ = h.round(&w).await;
    w.say(ME, 1);
    h.round(&w).await.0.unwrap();
    assert_eq!(h.filed(), ["第1封"]);
    drop(other);
    let _ = h.round(&w).await;
    w.say(ME, 2);
    let _ = h.round(&w).await;
    assert_eq!((h.filed().len(), h.open()), (1, vec!["第2封".to_string()]));
}

#[tokio::test]
async fn _5162_群組點名進帳本_編號和舊信箱相同_讀到哪一起記_關掉開關接得上() {
    let team = |w: &World, last: u64| w.team(json!([{ "member": KEY, "read_seq": 1 }]), (1..=last).map(|n| mention(n, if n == 3 { &[] } else { &["T-收件匣"] })).collect());
    let old = World::start();
    team(&old, 4);
    let mut before = host();
    before.round(&old).await.1.unwrap();
    let w = World::start().on(&[]);
    team(&w, 1);
    let mut h = Host::opened(&w).await;
    team(&w, 4);
    h.round(&w).await.1.unwrap();
    let stored: Vec<Value> = all_mails(&before.dir).into_iter().map(|mut m| { m.as_object_mut().unwrap().remove("received_at"); m }).collect();
    assert_eq!(h.letters(false).into_iter().map(|l| l.record).collect::<Vec<_>>(), stored);
    assert_eq!(h.read.cursors.get(&format!("{TEAM}|{KEY}")), Some(4));
    h.done("群組第2則");
    w.dm.lock().unwrap().on = false;
    team(&w, 5);
    let mut h = h.again();
    h.round(&w).await.1.unwrap();
    assert_eq!((h.open(), h.filed()), (vec!["群組第4則".to_string()], vec!["群組第5則".to_string()]), "關掉以後只收新的，帳本裡沒做完的還看得到");
    w.dm.lock().unwrap().on = true;
    h.round(&w).await.1.unwrap();
    assert_eq!((h.open(), h.filed().len()), (vec!["群組第4則".to_string()], 1), "再打開也不重列");
}

#[tokio::test]
async fn _5162_群組裡暫不通知的那一則不列_後面的照列() {
    let w = World::start().on(&[]);
    w.team(json!([{ "member": KEY, "read_seq": 0 }]), vec![]);
    let mut h = Host::opened(&w).await;
    let mut held = mention(1, &["T-收件匣"]);
    held["wake"] = json!({ "hold": true });
    w.team(json!([{ "member": KEY, "read_seq": 0 }]), vec![held, mention(2, &["T-收件匣"])]);
    h.round(&w).await.1.unwrap();
    assert_eq!(h.open(), ["群組第2則"]);
}

#[tokio::test]
async fn _5162_後來才有夥伴編號_沒做完的跟著走_做完的不回來() {
    let seat = |id: &str| json!([{ "member": KEY, "read_seq": 0, "id": id }]);
    let all = |n: u64| (1..=n).map(|n| mention(n, &["T-收件匣"])).collect::<Vec<_>>();
    let w = World::start().on(&[]);
    w.team(seat(ME), all(0));
    let mut h = Host::opened(&w).await;
    w.team(seat(ME), all(3));
    h.round(&w).await.1.unwrap();
    h.done("群組第2則");
    w.team(seat("p:p_00000000000000000001"), all(4));
    h.round(&w).await.1.unwrap();
    assert_eq!(h.open(), ["群組第1則", "群組第3則", "群組第4則"]);
}

#[tokio::test]
async fn _5162_書籤檔壞了_沒做完的群組點名還在_做完的不回來() {
    let w = World::start().on(&[]);
    let team = |n: u64| w.team(json!([{ "member": KEY, "read_seq": 0 }]), (1..=n).map(|n| mention(n, &["T-收件匣"])).collect());
    team(0);
    let mut h = Host::opened(&w).await;
    team(3);
    h.round(&w).await.1.unwrap();
    h.done("群組第2則");
    std::fs::write(Ledger::at(&h.home).file(TEAM, "state.json"), "{").unwrap();
    let mut h = h.again();
    h.round(&w).await.1.unwrap();
    assert_eq!((h.open(), h.filed()), (vec!["群組第1則".to_string(), "群組第3則".to_string()], vec![]));
}

#[tokio::test]
async fn _5162_說這台被移除才清掉_只是斷線不清() {
    let w = World::start().on(&[(ME, "T-收件匣")]);
    let mut h = Host::opened(&w).await;
    w.say(ME, 1);
    let _ = h.round(&w).await;
    let removed = |why: Option<&'static str>| {
        let mut dm = w.dm.lock().unwrap();
        (dm.refuse, dm.refuse_reason) = (true, why);
    };
    w.down.lock().unwrap().push("inbox".into());
    let (mail, _) = h.round(&w).await;
    assert!(mail.is_err());
    h.store.wipe_book_if_removed(&mail, &|_| {}).await;
    assert_eq!(h.open(), ["第1封"], "後台出錯不清");
    w.down.lock().unwrap().clear();
    for why in [Some("unknown"), None, Some("revoked")] {
        removed(why);
        let (mail, _) = h.round(&w).await;
        h.store.wipe_book_if_removed(&mail, &|_| {}).await;
        assert_eq!(h.open().is_empty(), why == Some("revoked"), "{why:?}");
    }
}

#[tokio::test]
async fn _5162_開關關掉_帳本裡沒做完的改存信箱檔並確認_不擋後面的信() {
    let w = World::start().on(&[(ME, "T-收件匣")]);
    let mut h = Host::opened(&w).await;
    w.say(ME, 1);
    w.say(ME, 2);
    let _ = h.round(&w).await;
    h.done("第2封");
    w.say(ME, 4);
    let _ = h.round(&w).await;
    assert_eq!(crate::ledger_hand::ledger_take(&Ledger::at(&h.home), &json!({ "room": PAIR }), ME, 4, "cli-1", crate::heartbeat::now_ms() as i64)["ok"], true);
    w.dm.lock().unwrap().on = false;
    w.loose.lock().unwrap().extend((1..=4).map(|n| said(n, "T-收件匣")));
    let mut h = h.again();
    h.round(&w).await.0.unwrap();
    h.round(&w).await.0.unwrap();
    assert_eq!(h.filed(), ["第1封", "第3封"], "做完的不再存");
    assert_eq!(w.loose.lock().unwrap().iter().map(|m| m["id"].clone()).collect::<Vec<_>>(), [json!(letter_id(4))], "只剩有人領著的那封");
    w.dm.lock().unwrap().on = true;
    w.loose.lock().unwrap().clear();
    h.round(&w).await.0.unwrap();
    assert_eq!((h.open(), h.filed().len()), (vec!["第4封".to_string()], 2), "再打開，信箱檔有的帳本不重列");
}

#[tokio::test]
async fn _5162_信箱回來的整頁都是帳本有的_記一行() {
    let w = World::start().on(&[(ME, "T-收件匣")]);
    let mut h = Host::opened(&w).await;
    (1..=50).for_each(|n| w.say(ME, n));
    h.round(&w).await.0.unwrap();
    h.round(&w).await.0.unwrap();
    let said = |h: &Host| h.log.lock().unwrap().iter().filter(|l| l.contains("the inbox only returns letters the ledger already holds")).count();
    assert_eq!(said(&h), 1, "同一段時間只說一次");
}

#[tokio::test]
async fn _5162_夥伴改了視窗名_下一輪問到新名字_做完的報得上去() {
    const AI: &str = "p:p_00000000000000000001";
    let w = World::start().on(&[(AI, "T-收件匣")]);
    let mut h = Host::opened(&w).await;
    w.say(AI, 1);
    let _ = h.round(&w).await;
    w.dm.lock().unwrap().rooms.get_mut(PAIR).unwrap().seats.get_mut(AI).unwrap().label = "T-新名字".into();
    h.done("第1封");
    let _ = h.round(&w).await;
    assert!(w.seat(AI).done.is_empty(), "舊名字被退回");
    w.down.lock().unwrap().push("room_read".into());
    let _ = h.round(&w).await;
    w.down.lock().unwrap().clear();
    let _ = h.round(&w).await;
    assert_eq!(w.seat(AI).done, [1]);
    let mut h = h.again();
    w.say(AI, 2);
    let _ = h.round(&w).await;
    let reads = w.fake.of("room_read").len();
    h.done("第2封");
    let _ = h.round(&w).await;
    assert_eq!((w.seat(AI).done.contains(&2), w.fake.of("room_read").len() - reads), (true, 1), "新名字記在帳本，只多說一次看過");
}

#[tokio::test]
async fn _5162_重開之後才發現已經退出_沒做完的不再列() {
    let w = World::start().on(&[]);
    w.team(json!([{ "member": KEY, "read_seq": 0 }]), vec![]);
    let mut h = Host::opened(&w).await;
    w.team(json!([{ "member": KEY, "read_seq": 0 }]), vec![mention(1, &["T-收件匣"])]);
    h.round(&w).await.1.unwrap();
    assert_eq!(h.open(), ["群組第1則"]);
    w.groups.lock().unwrap().clear();
    let mut h = h.again();
    h.round(&w).await.1.unwrap();
    assert!(h.open().is_empty());
}

#[tokio::test]
async fn _5162_夥伴離開群組_只剩本人_沒做完的不再列() {
    let w = World::start().on(&[]);
    w.team(json!([{ "member": KEY, "read_seq": 0 }]), vec![]);
    let mut h = Host::opened(&w).await;
    w.team(json!([{ "member": KEY, "read_seq": 0 }]), vec![mention(1, &["T-收件匣"])]);
    h.round(&w).await.1.unwrap();
    assert_eq!(h.open(), ["群組第1則"]);
    w.team(json!([{ "member": "~u:0123456789ab", "read_seq": 0 }]), vec![mention(1, &[])]);
    h.round(&w).await.1.unwrap();
    assert!(h.open().is_empty());
}

#[tokio::test]
async fn _5162_只有本人的群組_每一輪都不替它建帳本() {
    let w = World::start().on(&[]);
    w.team(json!([{ "member": "~u:0123456789ab", "read_seq": 0 }]), vec![mention(1, &[])]);
    let mut h = Host::opened(&w).await;
    h.round(&w).await.1.unwrap();
    h.round(&w).await.1.unwrap();
    assert!(!h.home.join("ledger/rooms").join(format!("{TEAM}.state.json")).exists());
}

async fn gave_up_after_four(w: &World) {
    let mut h = Host::opened(w).await;
    w.say(ME, 1);
    let _ = h.round(w).await;
    let (book, ledger, mut now) = (json!({ "room": PAIR }), Ledger::at(&h.home), NOW as i64);
    for _ in 0..4 {
        now += 3_600_000;
        assert_eq!(crate::ledger_hand::ledger_take(&ledger, &book, ME, 1, "cli-1", now)["ok"], true);
    }
    let _ = h.round_at(w, now as u64 + 3_600_000).await;
    let _ = h.round_at(w, now as u64 + 7_200_000).await;
}

#[tokio::test]
async fn _9413_舊後台不收系統通知_四次都沒做完照舊寄信說一次() {
    let w = World::start().on(&[(ME, "T-收件匣")]);
    w.down.lock().unwrap().push("沒有 bridge_notice".into());
    gave_up_after_four(&w).await;
    let told = w.bodies("send");
    assert_eq!((told.len(), w.bodies("bridge_notice").len()), (1, 1));
    assert!(told[0]["body"].as_str().unwrap().contains("轉交給 T-收件匣 失敗"), "{}", told[0]);
}

#[tokio::test]
async fn _5162_四次都沒做完_跟寄件人說一次() {
    let w = World::start().on(&[(ME, "T-收件匣")]);
    gave_up_after_four(&w).await;
    let told = w.bodies("bridge_notice");
    assert_eq!(told.len(), 1);
    assert_eq!((told[0]["reply_to"].as_str().unwrap(), told[0]["body"].as_str().unwrap()), (letter_id(1).as_str(), "[收發室] 轉交給 T-收件匣 失敗：交出去四次都沒有做完，不再重試"));
    assert!(told[0]["to_node"].is_string() && told[0]["to_agent"].is_string(), "帶著收件人，原信超過一天也寄得到：{}", told[0]);
    assert_eq!(w.seat(ME).done, [1]);
}

struct Running {
    w: World,
    d: tempfile::TempDir,
    inflow: Arc<link::Inflow>,
    task: crate::rt::JoinHandle<()>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn running(w: World) -> Running {
    let d = tempfile::tempdir().unwrap();
    let dir = inbox_dir(d.path());
    let mut cfg = tests::cfg_for(&dir, "T-收件匣");
    cfg.ledger_home = d.path().to_path_buf();
    cfg.poll_ms = 600_000;
    let inflow = cfg.inflow.clone();
    let task = crate::rt::spawn(run_loop(tests::relay(&w.fake.url()), InboxStore::open(&dir).unwrap(), cfg, Arc::new(BridgeLog::new(None)), Arc::new(Notify::new()), Arc::new(Notify::new())));
    Running { w, d, inflow, task }
}

#[tokio::test]
async fn _5162_連線推來帳本裡的信_當門鈴從帳本收_標做完不用等輪詢就回報() {
    let r = running(World::start().on(&[(ME, "T-收件匣")]));
    assert!(tests::wait_until(|| r.w.fake.of("room_list").len() == 1).await);
    r.w.say(ME, 1);
    let mut pushed = said(1, "T-收件匣");
    pushed["room"] = json!(PAIR);
    r.inflow.arrive(&crate::bell::Ring::Bell(crate::bell::BellKind::Scoped("mail".into())), &json!({"v": 1, "t": "msg", "seq": 1, "kind": "mail", "fmt": 1, "a": "inbox", "b": {"messages": [pushed]}}));
    let (home, dir) = (r.d.path().to_path_buf(), inbox_dir(r.d.path()));
    let open = || shelved(&home, &dir, NOW, false).letters;
    assert!(tests::wait_until(|| open().len() == 1).await);
    assert!(all_mails(&dir).is_empty() && r.w.fake.of("ack").is_empty());
    finish(&home, &open()[0], NOW).unwrap();
    assert!(tests::wait_until(|| r.w.seat(ME).done == [1]).await, "兩秒內就說");
}

#[tokio::test]
async fn _9240_額度用完_帳本裡等回信的那封也告訴他() {
    let w = World::start().on(&[(ME, "T-收件匣")]);
    let mut h = Host::opened(&w).await;
    w.say(ME, 1);
    let _ = h.round(&w).await;
    let now = crate::heartbeat::now_ms();
    report::change(&h.dir, |r| r.limited(false, Some(now + 3_600_000), now - now % 86_400_000)).unwrap();
    let cfg = InboxCfg { dir: h.dir.clone(), ledger_home: h.home.clone(), ..tests::cfg_for(&h.dir, "T-收件匣") };
    let api = tests::relay(&w.fake.url());
    let mut memo = limit_notice::Told::default();
    for _ in 0..2 {
        limit_notice::tell(&*api, &cfg, &mut memo, &|_: &str| {}).await;
    }
    let told = w.bodies("bridge_notice");
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0]["reply_to"], letter_id(1));
    assert!(w.fake.of("send").is_empty());
    assert_eq!(h.open(), ["第1封"], "說了不算處理完");
}
