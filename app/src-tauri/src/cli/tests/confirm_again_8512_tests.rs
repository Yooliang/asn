use super::*;
use crate::bridge::directory_snapshot::{self, Entry};
use std::sync::Mutex;

const CID: &str = "0b9c8f3a-1111-4222-8333-444455556666";
const ME: &str = "p_aaaaaaaaaaaaaaaaaaaa";
const STATUS: [&str; 3] = ["room", "confirm-status", CID];

fn rooms() -> Resp {
    Resp::ok(json!({"rooms": [{"id": "g1", "name": "客服群", "last_seq": 9, "mine": [{"member": "T~T-視窗甲", "read_seq": 2}]}]}))
}

fn grant_backend(lost: usize) -> Fake {
    let (asked, used) = (AtomicUsize::new(0), Mutex::new(None::<Value>));
    Fake::start(move |req: &Req, _| {
        if req.action() != "room_confirm_status" {
            return Resp::json(404, json!({}));
        }
        let (body, mut used) = (req.json(), used.lock().unwrap());
        let mine = used.is_none() || (body["client_id"].is_string() && *used == Some(body["client_id"].clone()));
        let consume = body["consume"] == json!(true);
        if consume && used.is_none() {
            *used = Some(body["client_id"].clone());
        }
        if asked.fetch_add(1, Ordering::SeqCst) < lost {
            return Resp::json(504, json!({}));
        }
        Resp::ok(if mine { json!({"status": "approved", "consumed": consume}) } else { json!({"status": "used"}) })
    })
}

fn ids(b: &Fake, action: &str) -> Vec<String> {
    b.of(action).iter().map(|r| r.json()["client_id"].as_str().unwrap_or("").to_string()).collect()
}

fn kept(f: &Fx) -> PathBuf {
    f.work().join("confirms").join(CID)
}

#[test]
fn 查放行沒等到回應_再查還是可以做_拿到之後就真的用掉了() {
    let b = grant_backend(2);
    let f = fx(&b.url(), Some("T-視窗甲"));
    for _ in 0..2 {
        let (c, out, err) = go(&f.env, &STATUS, "");
        assert!(c == 4 && out.is_empty() && err.contains("放行也可能已經記成用掉") && err.contains("照原樣再查一次"), "{c} {out} {err}");
    }
    let (c, out, err) = go(&f.env, &["room", "confirm-status", &CID.to_ascii_uppercase()], "");
    assert!(c == 0 && out.starts_with("approved") && out.contains("不能再用第二次"), "{c} {out} {err}");
    let (c, out, _) = go(&f.env, &STATUS, "");
    assert!(c == 12 && out.starts_with("used"), "拿到放行之後再查不能再用：{c} {out}");
    let sent = ids(&b, "room_confirm_status");
    assert!(crate::attach::is_uuid(&sent[0]), "{sent:?}");
    assert_eq!((&sent[1], &sent[2], &sent[3] == &sent[0]), (&sent[0], &sent[0], false));
}

#[test]
fn 沒等到回應之後先用_peek_看_看得到可以做_不會把編號弄丟() {
    let b = grant_backend(1);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let peek = ["room", "confirm-status", CID, "--peek"];
    assert_eq!(go(&f.env, &STATUS, "").0, 4);
    let (c, out, err) = go(&f.env, &peek, "");
    assert!(c == 0 && out.contains("只是查看"), "{c} {out} {err}");
    assert_eq!(go(&f.env, &STATUS, "").0, 0);
    assert_eq!(go(&f.env, &peek, "").0, 12);
    let asked = b.of("room_confirm_status").pop().unwrap().json();
    assert!(asked.get("client_id").is_none(), "只看不用的查詢不自己產生編號：{asked}");
}

#[test]
fn 同一時間另一支也在查_不共用編號_只有一支拿得到放行() {
    let b = grant_backend(1);
    let f = fx(&b.url(), Some("T-視窗甲"));
    assert_eq!(go(&f.env, &STATUS, "").0, 4);
    let lock = crate::file_lock::try_exclusive(&kept(&f).with_extension("lock")).unwrap().unwrap();
    let (c, out, _) = go(&f.env, &STATUS, "");
    assert!(c == 12 && out.starts_with("used"), "{c} {out}");
    drop(lock);
    assert_eq!(go(&f.env, &STATUS, "").0, 0);
}

#[test]
fn 另一支正在查別張確認_這張的編號照樣存得下來_重查拿得到放行() {
    let b = grant_backend(1);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let other = kept(&f).with_file_name("1c9c8f3a-1111-4222-8333-444455556666.lock");
    std::fs::create_dir_all(other.parent().unwrap()).unwrap();
    let held = [other, f.work().join("confirms.lock")].map(|p| crate::file_lock::try_exclusive(&p).unwrap().unwrap());
    assert_eq!(go(&f.env, &STATUS, "").0, 4);
    assert_eq!(go(&f.env, &STATUS, "").0, 0, "搶的是別張的鎖，不影響這張");
    drop(held);
}

#[test]
fn 編號在送出前就存好_後台明確回答就清掉() {
    let b = grant_backend(1);
    let f = fx(&b.url(), Some("T-視窗甲"));
    go(&f.env, &STATUS, "");
    assert_eq!(std::fs::read_to_string(kept(&f)).unwrap(), ids(&b, "room_confirm_status")[0]);
    go(&f.env, &STATUS, "");
    assert_eq!(std::fs::read_to_string(kept(&f)).unwrap(), "");
    std::fs::write(kept(&f), "寫到一半").unwrap();
    go(&f.env, &STATUS, "");
    assert!(crate::attach::is_uuid(&ids(&b, "room_confirm_status")[2]));
}

fn ask_backend(lost: u16) -> Fake {
    let n = AtomicUsize::new(0);
    Fake::start(move |req: &Req, _| match req.action().as_str() {
        "room_list" => rooms(),
        "room_confirm_request" if n.fetch_add(1, Ordering::SeqCst) == 0 => Resp::json(lost, json!({})),
        "room_confirm_request" => Resp::ok(json!({"id": CID, "short": "0b9c8f3a", "seq": 11, "status": "pending"})),
        _ => Resp::json(404, json!({})),
    })
}

#[test]
fn 請主人確認沒等到回應_說可能送出了_照原樣再跑用同一個編號_成功就忘掉() {
    let b = ask_backend(504);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let ask = |kind: &str, summary: &str| go(&f.env, &["room", "confirm-request", "--room", "客服群", "--kind", kind, "--summary", summary], "");
    let (c, out, err) = ask("spend", "付款 3 萬");
    assert!(c == 4 && out.is_empty() && err.contains("可能已經送出去") && err.contains("只會有一張"), "{c} {err}");
    assert_eq!((ask("spend", "付款 5 萬").0, ask("deploy", "付款 3 萬").0), (0, 0));
    std::fs::write(kept(&f), NEW_ID).unwrap();
    let (c, out, err) = ask("spend", "付款 3 萬");
    assert!(c == 0 && out.contains(CID), "{c} {err}");
    assert_eq!(std::fs::read_to_string(kept(&f)).unwrap(), NEW_ID, "記下編號時不洗掉還沒用完的查詢編號");
    assert_eq!(ask("spend", "付款 3 萬").0, 0);
    let sent = ids(&b, "room_confirm_request");
    assert!(crate::attach::is_uuid(&sent[0]), "{sent:?}");
    assert_eq!([1, 2, 3, 4].map(|i| sent[i] == sent[0]), [false, false, true, false], "別件事用別的編號；送到之後再請一次是新的一張");
}

#[test]
fn 請主人確認被後台明確拒絕_不說可能送出了() {
    for status in [400, 403, 429] {
        let b = ask_backend(status);
        let f = fx(&b.url(), Some("T-視窗甲"));
        let (_, _, err) = go(&f.env, &["room", "confirm-request", "--room", "客服群", "--kind", "spend", "--summary", "付款"], "");
        assert!(!err.contains("可能") && read_dir_names(&f.work().join("unsure")).is_empty(), "{status} {err}");
    }
}

fn card(reply: Value) -> (Vec<(i32, String, String)>, Vec<Value>) {
    let n = AtomicUsize::new(0);
    let b = Fake::start(move |req: &Req, _| match req.action().as_str() {
        "room_list" => rooms(),
        "room_card_request" if n.fetch_add(1, Ordering::SeqCst) == 0 => Resp::json(504, json!({})),
        "room_card_request" => Resp::ok(reply.clone()),
        _ => Resp::json(404, json!({})),
    });
    let f = fx(&b.url(), Some("T-視窗甲"));
    let e = Entry { pid: CLAUDE_PID, partner_id: ME.parse().unwrap(), bridge_pid: BRIDGE_PID, bridge_started: BRIDGE_ST, window_started: WIN_ST, acp_sender: None, term_sender: None, own_only: false };
    directory_snapshot::sync(&f.work(), &[e]).unwrap();
    let runs = (0..2).map(|_| go(&f.env, &["room", "card-request", "--room", "客服群", "--seq", "7", "--summary", "改首頁標題"], "")).collect();
    (runs, b.of("room_card_request").iter().map(Req::json).collect())
}

#[test]
fn 開執行卡沒等到回應_再跑一次拿得到已經開的那一張的短碼() {
    let old = |status: &str, summary: &str| json!({"id": CID, "short": "0b9c8f3a", "status": status, "seq": 8, "summary": summary, "repeat": true});
    for (status, says) in [("pending", "送出前不要動手"), ("submitted", "對方已經送出"), ("cancelled", "請對方重新問一次"), ("expired", "請對方重新問一次")] {
        let (runs, sent) = card(old(status, "改首頁標題"));
        assert!(runs[0].0 == 4 && runs[0].2.contains("可能已經開了") && runs[0].2.contains("短碼"), "{:?}", runs[0]);
        let (c, out, err) = &runs[1];
        assert!(*c == 12 && out.is_empty() && err.contains("已經開過執行卡請求了（#0b9c8f3a）") && err.contains(says) && !err.contains("當時寫的是"), "{status}：{c} {out} {err}");
        assert!(sent.iter().all(|b| b["again"] == json!(true)), "{sent:?}");
    }
    let (runs, _) = card(old("pending", "改頁尾"));
    assert!(runs[1].2.contains("當時寫的是「改頁尾」，只算那一件"), "{:?}", runs[1]);
}
