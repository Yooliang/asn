use super::*;

const FILE_ID: &str = "00000000-0000-0000-0000-000000000001";

fn flaky(action: &'static str, fails: usize, status: u16) -> Fake {
    let seen = AtomicUsize::new(0);
    Fake::start(move |req: &Req, port: u16| {
        if req.method == "PUT" {
            return Resp::bytes(200, vec![]);
        }
        let now = req.action();
        if now == action && seen.fetch_add(1, Ordering::SeqCst) < fails {
            return Resp { status, body: b"{}".to_vec(), ..Resp::ok(json!({})) };
        }
        match now.as_str() {
            "attach_init" => Resp::ok(json!({"id": FILE_ID, "upload_url": format!("http://127.0.0.1:{port}/upload/1?token=t")})),
            "send" => Resp::ok(json!({"id": NEW_ID})),
            "room_post" => Resp::ok(json!({"seq": 3})),
            _ => Resp::ok(json!({"ok": true})),
        }
    })
}

fn ids(b: &Fake) -> Vec<String> {
    ids_of(b, "send")
}

fn ids_of(b: &Fake, action: &str) -> Vec<String> {
    b.of(action).iter().map(|r| body_of(r)["client_id"].as_str().unwrap().to_string()).collect()
}

fn marks(f: &Fx) -> Vec<String> {
    read_dir_names(&f.work().join("unsure"))
}

#[test]
fn 寄信沒等到回應_說可能送到了_照原樣再寄用同一個編號與同一份檔案_成功就忘掉() {
    let b = flaky("send", 1, 500);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let p = f.home.join("a.txt");
    std::fs::write(&p, "內容").unwrap();
    let args = ["send", "--to", "PC1", "--body", "一樣的話", "--no-reply", "--file", p.to_str().unwrap()];
    let (c, _, err) = go(&f.env, &args, "");
    assert_eq!(c, 4, "{err}");
    assert!(err.contains("send HTTP 500") && err.contains("可能已經送到了"), "{err}");
    let kept = marks(&f);
    assert_eq!(kept.len(), 1);
    assert!(!std::fs::read_to_string(f.work().join("unsure").join(&kept[0])).unwrap().contains("一樣的話"));
    assert_eq!(go(&f.env, &["send", "--to", "PC1", "--body", "別的話", "--no-reply"], "").0, 0);
    assert_eq!(go(&f.env, &args, "").0, 0);
    let sent = ids(&b);
    assert_eq!((sent.len(), &sent[0] == &sent[2], &sent[0] == &sent[1]), (3, true, false));
    assert_eq!(b.of("attach_init").len(), 1, "檔案不再傳一次");
    assert_eq!(body_of(&b.of("send")[2])["attachment_ids"], json!([FILE_ID]));
    assert!(marks(&f).is_empty());
    assert_eq!(go(&f.env, &args, "").0, 0);
    assert_ne!(ids(&b)[3], sent[0], "送到之後再寄一樣的話是新的一封");
}

#[test]
fn 後台明確拒絕不說可能送到_過了十分鐘用新編號() {
    for status in [400, 403, 429] {
        let b = flaky("send", 1, status);
        let f = fx(&b.url(), Some("T-視窗甲"));
        let (c, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "x", "--no-reply"], "");
        assert!(c == 4 && !err.contains("可能"), "{status} {err}");
        assert!(marks(&f).is_empty());
    }
    let b = flaky("send", 2, 502);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let args = ["send", "--to", "PC1", "--body", "x", "--no-reply"];
    go(&f.env, &args, "");
    let file = f.work().join("unsure").join(&marks(&f)[0]);
    let text = std::fs::read_to_string(&file).unwrap();
    let (at, rest) = text.split_once('\n').unwrap();
    std::fs::write(&file, format!("{}\n{rest}", at.parse::<u64>().unwrap() - crate::cli::unsure::KEEP_MS)).unwrap();
    go(&f.env, &args, "");
    let sent = ids(&b);
    assert_ne!(sent[0], sent[1]);
}

#[test]
fn 群組發言沒等到回應_說可能貼出去了_照原樣再跑用同一個編號_成功就忘掉() {
    let b = flaky("room_post", 1, 500);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let args = ["send", "--room", "r1", "--body", "x"];
    let (c, _, err) = go(&f.env, &args, "");
    assert_eq!(c, 4);
    assert!(err.contains("可能已經貼出去") && err.contains("只會有一則"), "{err}");
    assert_eq!(marks(&f).len(), 1);
    assert_eq!(go(&f.env, &["send", "--room", "r2", "--body", "x"], "").0, 0);
    assert_eq!(go(&f.env, &args, "").0, 0);
    let posted = ids_of(&b, "room_post");
    assert_eq!((posted.len(), &posted[0] == &posted[2], &posted[0] == &posted[1]), (3, true, false));
    assert!(marks(&f).is_empty());
    assert_eq!(go(&f.env, &args, "").0, 0);
    assert_ne!(ids_of(&b, "room_post")[3], posted[0], "貼出去之後再貼一樣的話是新的一則");
}

#[test]
fn 兩封都沒等到回應_各用各的編號_過了十分鐘的才清掉() {
    use crate::cli::unsure::{Unsure, KEEP_MS};
    let d = tempfile::tempdir().unwrap();
    let id = |mark: &str, now| Unsure::find(d.path(), mark, now).client_id;
    let keep = |mark: &str, now| {
        let u = Unsure::find(d.path(), mark, now);
        assert!(u.keep(&[], now));
        u.client_id
    };
    let (a, b) = (keep("a", 0), keep("b", 1_000));
    assert_eq!((id("a", 1_001), id("b", 1_001)), (a, b.clone()));
    keep("c", KEEP_MS + 1);
    let mut left: Vec<String> = std::fs::read_dir(d.path().join("unsure")).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
    left.sort();
    assert_eq!((left, id("b", KEEP_MS + 1)), (vec!["b".to_string(), "c".to_string()], b));
}

#[test]
fn 寄出當下記號已經寫好_途中被停掉照原樣再寄還是同一封() {
    use std::sync::Mutex;
    let work = Arc::new(Mutex::new(None::<PathBuf>));
    let seen = Arc::new(Mutex::new(Vec::<(String, String, String)>::new()));
    let (w2, s2) = (work.clone(), seen.clone());
    let b = Fake::start(move |req: &Req, port: u16| {
        let action = req.action();
        if ["send", "room_post", "room_confirm_request"].contains(&action.as_str()) {
            let dir = w2.lock().unwrap().clone().unwrap().join("unsure");
            let kept: Vec<String> = std::fs::read_dir(&dir).into_iter().flatten().flatten().filter_map(|e| std::fs::read_to_string(e.path()).ok()).collect();
            let marked = kept.iter().flat_map(|t| t.lines().skip(1)).collect::<Vec<_>>().join(",");
            s2.lock().unwrap().push((action.clone(), req.json()["client_id"].as_str().unwrap_or("").to_string(), marked));
        }
        if req.method == "PUT" {
            return Resp::bytes(200, vec![]);
        }
        match action.as_str() {
            "attach_init" => Resp::ok(json!({"id": FILE_ID, "upload_url": format!("http://127.0.0.1:{port}/upload/1?token=<redacted>")})),
            "send" => Resp::ok(json!({"id": NEW_ID})),
            "room_post" => Resp::ok(json!({"seq": 3})),
            "room_list" => Resp::ok(json!({"rooms": [{"id": "g1", "name": "財務小組", "last_seq": 6, "mine": [{"member": "T~T-視窗甲", "read_seq": 2}]}]})),
            "room_confirm_request" => Resp::ok(json!({"id": "0b9c8f3a-1111-4222-8333-444455556666", "short": "0b9c8f3a", "seq": 7, "status": "pending"})),
            _ => Resp::ok(json!({"ok": true})),
        }
    });
    let f = fx(&b.url(), Some("T-視窗甲"));
    *work.lock().unwrap() = Some(f.work());
    let p = f.home.join("a.txt");
    std::fs::write(&p, "內容").unwrap();
    assert_eq!(go(&f.env, &["send", "--to", "PC1", "--body", "x", "--no-reply", "--file", p.to_str().unwrap()], "").0, 0);
    assert_eq!(go(&f.env, &["send", "--room", "r1", "--body", "x"], "").0, 0);
    assert_eq!(go(&f.env, &["room", "confirm-request", "--room", "財務小組", "--kind", "spend", "--summary", "付款"], "").0, 0);
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 3, "{seen:?}");
    for (action, sent, marked) in seen.iter() {
        let want = if action == "send" { format!("{sent},{FILE_ID}") } else { sent.clone() };
        assert_eq!(marked, &want, "{action} 寄出當下記號就要寫好同一個編號（寄信含附件編號），途中被停掉再寄才不會變兩封");
    }
    assert!(marks(&f).is_empty(), "都成功了記號要清掉");
}

#[test]
fn 上一趟留下的記號_這趟查詢失敗或被明確拒絕都不刪_再寄還是同一封() {
    use std::sync::atomic::AtomicUsize;
    let mode = Arc::new(AtomicUsize::new(0));
    let m2 = mode.clone();
    let b = Fake::start(move |req: &Req, _| {
        let action = req.action();
        let mode = m2.load(Ordering::SeqCst);
        match (action.as_str(), mode) {
            ("room_post", 0) => Resp { status: 500, body: b"{}".to_vec(), ..Resp::ok(json!({})) },
            ("room_list", 1) => Resp { status: 500, body: b"{}".to_vec(), ..Resp::ok(json!({})) },
            ("room_post", 2) => Resp { status: 403, body: b"{}".to_vec(), ..Resp::ok(json!({})) },
            ("room_list", _) => Resp::ok(json!({"rooms": [{"id": "g1", "name": "財務小組", "last_seq": 6, "mine": [{"member": "T~T-視窗甲", "read_seq": 2}]}]})),
            ("room_post", _) => Resp::ok(json!({"seq": 3})),
            _ => Resp::ok(json!({"ok": true})),
        }
    });
    let f = fx(&b.url(), Some("T-視窗甲"));
    let args = ["send", "--room", "財務小組", "--body", "x"];
    assert_eq!(go(&f.env, &args, "").0, 4, "第一趟沒等到回應，記號留下");
    assert_eq!(marks(&f).len(), 1);
    mode.store(1, Ordering::SeqCst);
    assert_ne!(go(&f.env, &args, "").0, 0, "第二趟查群組就失敗");
    assert_eq!(marks(&f).len(), 1, "查詢失敗不能刪上一趟的記號");
    mode.store(2, Ordering::SeqCst);
    assert_ne!(go(&f.env, &args, "").0, 0, "第三趟被明確拒絕");
    assert_eq!(marks(&f).len(), 1, "被拒絕也不能刪上一趟的記號，上一趟可能已貼出");
    mode.store(3, Ordering::SeqCst);
    assert_eq!(go(&f.env, &args, "").0, 0);
    let posted = ids_of(&b, "room_post");
    assert_eq!(posted.len(), 3);
    assert!(posted.iter().all(|id| id == &posted[0]), "四趟都用同一個編號，群組裡只會有一則：{posted:?}");
    assert!(marks(&f).is_empty(), "成功後記號清掉");
}

#[test]
fn 本趟新建的記號_查詢失敗就刪掉_不擋之後照原樣寄() {
    let b = Fake::start(move |req: &Req, _| match req.action().as_str() {
        "room_list" => Resp { status: 500, body: b"{}".to_vec(), ..Resp::ok(json!({})) },
        _ => Resp::ok(json!({"ok": true})),
    });
    let f = fx(&b.url(), Some("T-視窗甲"));
    assert_ne!(go(&f.env, &["send", "--room", "財務小組", "--body", "x"], "").0, 0);
    assert!(marks(&f).is_empty(), "還沒寄出就失敗，本趟新建的記號要刪掉");
}

#[test]
fn 後台拒絕的原文以狀態碼開頭也認得_記號刪掉_逾時的留著_8735() {
    use crate::cli::unsure::Unsure;
    let d = tempfile::tempdir().unwrap();
    let left = |err: &str| {
        let u = Unsure::find(d.path(), "m", 1);
        assert!(!u.existed && u.keep(&[], 1));
        u.clear_if_rejected(err);
        let n = read_dir_names(&d.path().join("unsure")).len();
        u.done();
        n
    };
    assert_eq!([left("HTTP 403 {}"), left("send HTTP 403 {}"), left("send HTTP 408 {}"), left("send HTTP 500 {}")], [0, 0, 1, 1]);
}
