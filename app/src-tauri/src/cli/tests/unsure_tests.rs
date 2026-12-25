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
