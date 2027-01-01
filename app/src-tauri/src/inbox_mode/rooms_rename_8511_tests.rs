use super::*;
use crate::cli::testsupport::{Fake, Req, Resp};
use crate::partner::id::PartnerId;
use std::sync::Mutex;

const NOW: u64 = 1_793_000_000_000;

fn backend() -> (Fake, Arc<Mutex<(String, u64)>>) {
    let state = Arc::new(Mutex::new(("T~小明".to_string(), 2)));
    let seen = state.clone();
    let fake = Fake::start(move |req: &Req, _| {
        let (member, last) = seen.lock().unwrap().clone();
        match req.action().as_str() {
            "room_list" => Resp::ok(json!({"rooms": [{"id": "g1", "name": "對帳群", "last_seq": last, "mine": [{"member": member, "read_seq": 1}]}]})),
            "room_read" => {
                let since = req.param("since").unwrap().parse::<u64>().unwrap();
                let msgs: Vec<Value> = (since + 1..=last).map(|n| json!({"seq": n, "from": "~u:x", "body": format!("第{n}件"), "for_me": true})).collect();
                Resp::ok(json!({"messages": msgs, "last_seq": last}))
            }
            _ => Resp::json(404, json!({})),
        }
    });
    (fake, state)
}

async fn pull(fake: &Fake, dir: &Path) -> Vec<String> {
    let api = Relay::new(fake.url(), "k".into(), "T".into(), "T".into());
    let me: PartnerId = "p_00000000000000000001".parse().unwrap();
    let mut store = InboxStore::open(dir).unwrap();
    let mut read = rooms::Read::load(dir, &|_| {});
    rooms::pull(&api, &mut store, &mut read, &|_| Some(me.clone()), NOW, &|| "T1".into(), &|_| {}).await.unwrap();
    all_mails(dir).iter().map(|m| m["body"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn 改名後同一則點名不再存一次_之後的照存() {
    let (fake, state) = backend();
    let d = tempfile::tempdir().unwrap();
    assert_eq!(pull(&fake, d.path()).await, ["第2件"]);
    *state.lock().unwrap() = ("T~小華".to_string(), 3);
    assert_eq!(pull(&fake, d.path()).await, ["第2件", "第3件"]);
    assert_eq!(all_mails(d.path())[1]["to_agent"], "小華");
    std::fs::remove_file(d.path().join("rooms-cursor.json")).unwrap();
    assert_eq!(pull(&fake, d.path()).await, ["第2件", "第3件"], "位置不見了，編號也認得出是同一則");
}
