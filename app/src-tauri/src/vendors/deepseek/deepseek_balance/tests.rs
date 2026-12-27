use super::*;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex as StdMutex};

const NOW: i64 = 1_798_348_800_000;
const KEY: &str = "sk-test-not-a-real-key";

struct Drawer(StdMutex<Option<String>>);
impl Vault for Drawer {
    fn supported(&self) -> bool {
        true
    }
    fn read(&self) -> Option<String> {
        self.0.lock().unwrap().clone()
    }
    fn write(&self, key: &str) -> Result<(), String> {
        *self.0.lock().unwrap() = Some(key.to_string());
        Ok(())
    }
    fn delete(&self) {
        *self.0.lock().unwrap() = None;
    }
}

struct Site {
    url: String,
    seen: Arc<StdMutex<Vec<String>>>,
    page: Arc<StdMutex<(u16, String)>>,
}

fn site(status: u16, body: Value) -> Site {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/user/balance", l.local_addr().unwrap());
    let (seen, page) = (Arc::new(StdMutex::new(vec![])), Arc::new(StdMutex::new((status, body.to_string()))));
    let (seen2, page2) = (seen.clone(), page.clone());
    std::thread::spawn(move || {
        for s in l.incoming() {
            let Ok(mut s) = s else { break };
            let (mut buf, mut tmp) = (vec![], [0u8; 4096]);
            while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                match s.read(&mut tmp) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => buf.extend_from_slice(&tmp[..n]),
                }
            }
            seen2.lock().unwrap().push(String::from_utf8_lossy(&buf).to_string());
            let (status, body) = page2.lock().unwrap().clone();
            let _ = write!(s, "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        }
    });
    Site { url, seen, page }
}

fn documented() -> Value {
    json!({ "is_available": true, "balance_infos": [
        { "currency": "CNY", "total_balance": "110.00", "granted_balance": "10.00", "topped_up_balance": "100.00" },
        { "currency": "USD", "total_balance": "0.50", "granted_balance": "0.00", "topped_up_balance": "0.50" },
    ] })
}

#[test]
fn _1917_餘額照共用接口的形狀交_幣別各一筆_數字照原樣() {
    let b = parse(&documented(), NOW).unwrap();
    assert_eq!(b, json!({ "usable": true, "amounts": [{ "currency": "CNY", "left": "110.00" }, { "currency": "USD", "left": "0.50" }], "read_at": iso_secs(NOW) }));
}

#[test]
fn _1917_能不能用照它說的_沒說才看是不是每種幣別都用完() {
    let with = |available: Value, left: [&str; 2]| parse(&json!({ "is_available": available, "balance_infos": [{ "currency": "CNY", "total_balance": left[0] }, { "currency": "USD", "total_balance": left[1] }] }), NOW).unwrap()["usable"].clone();
    assert_eq!(with(json!(false), ["0.01", "0"]), false, "它說不能用：還有零頭也不算");
    assert_eq!(with(json!(true), ["0.00", "0"]), true);
    assert_eq!(with(Value::Null, ["0.00", "-0.20"]), false);
    assert_eq!(with(Value::Null, ["0.00", "0.20"]), true);
}

#[test]
fn _1917_有一筆看不懂就整份不交_不補零() {
    for body in [
        json!({}),
        json!({ "is_available": true, "balance_infos": [] }),
        json!({ "is_available": true, "balance_infos": [{ "currency": "CNY" }] }),
        json!({ "is_available": true, "balance_infos": [{ "currency": "CNY", "total_balance": 110.0 }] }),
        json!({ "is_available": true, "balance_infos": [{ "currency": "元", "total_balance": "1" }] }),
        json!({ "is_available": true, "balance_infos": [{ "currency": "CNY", "total_balance": "1.00" }, { "currency": "USD", "total_balance": "1e3" }] }),
    ] {
        assert_eq!(parse(&body, NOW), None, "{body}");
    }
}

#[tokio::test]
async fn _1917_金鑰先問過餘額才存_存好就看得到_畫面拿不到金鑰() {
    let (s, vault, last) = (site(200, documented()), Drawer(Default::default()), Mutex::default());
    let desk = Desk { vault: &vault, url: &s.url, last: &last };
    assert_eq!(desk.view(NOW), json!({ "supported": true, "has_key": false, "balance": null, "failure": null }));
    desk.save(&format!("  {KEY}\n"), NOW).await.unwrap();
    assert_eq!(vault.read().as_deref(), Some(KEY));
    assert!(s.seen.lock().unwrap()[0].to_lowercase().contains(&format!("authorization: bearer {KEY}")), "金鑰只放在送給 DeepSeek 的標頭");
    let v = desk.view(NOW);
    assert_eq!(v["balance"]["amounts"][0]["left"], "110.00");
    assert!(!v.to_string().contains(KEY));
    assert_eq!(desk.view(NOW + KEEP_MS)["balance"], Value::Null, "太舊的不當成現在的");
}

#[tokio::test]
async fn _1917_不收的_連不上的_格式不對的金鑰都不存() {
    let (s, vault, last) = (site(401, json!({ "error": { "message": "Authentication Fails" } })), Drawer(Default::default()), Mutex::default());
    let desk = Desk { vault: &vault, url: &s.url, last: &last };
    assert_eq!(desk.save(KEY, NOW).await, Err(REJECTED));
    for bad in ["", "  ", "有中文", "a b"] {
        assert_eq!(desk.save(bad, NOW).await, Err(BAD_KEY), "{bad:?}");
    }
    *s.page.lock().unwrap() = (200, "{}".into());
    assert_eq!(desk.save(KEY, NOW).await, Err(UNREADABLE));
    let gone = Desk { url: "http://127.0.0.1:9/user/balance", ..desk };
    assert_eq!(gone.save(KEY, NOW).await, Err(OFFLINE));
    assert_eq!(vault.read(), None);
}

#[tokio::test]
async fn _1917_重讀失敗就不留舊數字_移除後什麼都不剩() {
    let (s, vault, last) = (site(200, documented()), Drawer(Default::default()), Mutex::default());
    let desk = Desk { vault: &vault, url: &s.url, last: &last };
    desk.save(KEY, NOW).await.unwrap();
    *s.page.lock().unwrap() = (401, "{}".into());
    desk.read(NOW + 1).await.unwrap();
    assert_eq!(desk.view(NOW + 1), json!({ "supported": true, "has_key": true, "balance": null, "failure": REJECTED }));
    desk.forget();
    assert_eq!(desk.view(NOW + 1), json!({ "supported": true, "has_key": false, "balance": null, "failure": null }));
    assert_eq!(desk.read(NOW).await, Err(NO_KEY));
}

#[test]
fn _1917_讀到一半被移除或換掉_遲到的結果不算() {
    let (vault, last) = (Drawer(StdMutex::new(Some(KEY.into()))), Mutex::default());
    let desk = Desk { vault: &vault, url: "", last: &last };
    let late = desk.turn();
    desk.forget();
    vault.write("sk-another").unwrap();
    desk.settle(late, Ok(parse(&documented(), NOW).unwrap()), NOW);
    assert_eq!(desk.view(NOW)["balance"], Value::Null);
}

#[tokio::test]
async fn _1917_核對金鑰的途中按了移除_金鑰和餘額都不寫回去() {
    let (s, vault, last) = (site(200, documented()), Drawer(StdMutex::new(Some("sk-old".into()))), Mutex::default());
    let desk = Desk { vault: &vault, url: &s.url, last: &last };
    let answer_held = s.page.lock().unwrap();
    let remove_midway = async {
        while s.seen.lock().unwrap().is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        desk.forget();
        drop(answer_held);
    };
    let (saved, ()) = tokio::join!(desk.save(KEY, NOW), remove_midway);
    assert_eq!((saved, vault.read()), (Err(NOT_SAVED), None));
    assert_eq!(desk.view(NOW), json!({ "supported": true, "has_key": false, "balance": null, "failure": null }));
    desk.save(KEY, NOW).await.unwrap();
    assert_eq!(vault.read().as_deref(), Some(KEY), "之後再加照常存得進去");
}

#[test]
fn _1917_自動換班只在讀到餘額用完時才擋_沒讀過或太舊都照換() {
    let (vault, last) = (Drawer(Default::default()), Mutex::default());
    let desk = Desk { vault: &vault, url: "", last: &last };
    let rule = |now: i64| handover_quota(desk.usable(now));
    assert_eq!(rule(NOW), Quota::PaidByUse { usable: true }, "沒讀過");
    let used_up = json!({ "is_available": false, "balance_infos": [{ "currency": "CNY", "total_balance": "0.00" }] });
    desk.settle(desk.turn(), Ok(parse(&used_up, NOW).unwrap()), NOW);
    assert_eq!(rule(NOW + KEEP_MS - 1), Quota::PaidByUse { usable: false });
    assert_eq!(rule(NOW + KEEP_MS), Quota::PaidByUse { usable: true }, "太舊的不當成現在的");
    desk.settle(desk.turn(), Ok(parse(&documented(), NOW).unwrap()), NOW);
    assert_eq!(rule(NOW), Quota::PaidByUse { usable: true });
}
