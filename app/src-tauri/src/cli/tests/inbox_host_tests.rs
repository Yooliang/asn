use super::*;
use crate::inbox_mode as im;

const MIN: u64 = 60_000;

fn say(host: Value, args: &[&str]) -> (i32, String, String) {
    let f = fx("http://127.0.0.1:1/relay", None);
    let dir = im::inbox_dir(&f.rh());
    im::ensure_dir(&dir).unwrap();
    std::fs::write(dir.join(im::host_state::HOST_FILE), host.to_string()).unwrap();
    im::append_line_durable(&dir.join(im::INBOX_FILE), &json!({"id": uid(1), "body": "第一封"}).to_string()).unwrap();
    go(&f.env, args, "")
}

fn now() -> u64 {
    crate::heartbeat::now_ms()
}

#[test]
fn _7975_收信的程式沒在跑_查信箱時說出來_信照列() {
    for (pid, started) in [(999_999, Some(BRIDGE_ST)), (BASH_PID, None), (BRIDGE_PID, Some(BRIDGE_ST + 1))] {
        let (c, out, err) = say(json!({"pid": pid, "started": started, "ok_at": now() - 125 * MIN}), &["inbox"]);
        assert!(c == 0 && out.contains("第一封"), "{out}");
        assert!(err.contains("收信的程式沒有在跑") && err.contains("最後一次收信成功是 2 小時前") && err.contains("asn-bridge run --inbox"), "{pid}：{err}");
    }
}

#[test]
fn _7975_登入失效馬上說_連不上三分鐘才說() {
    let on = |bad: &str, mins: u64| say(json!({"pid": BRIDGE_PID, "started": BRIDGE_ST, "ok_at": now() - 60 * MIN, "bad": bad, "bad_since": now() - mins * MIN}), &["inbox"]).2;
    let e = on("login", 0);
    assert!(e.contains("登入已經失效") && e.contains("asn-bridge login") && e.contains("1 小時前"), "{e}");
    assert_eq!(on("other", 2), "");
    let e = on("other", 4);
    assert!(e.contains("已經 4 分鐘連不上 ASN"), "{e}");
}

#[test]
fn _7975_正常時和沒有記錄時跟原本一樣_json_輸出不變() {
    let fine = json!({"pid": BRIDGE_PID, "started": BRIDGE_ST, "ok_at": now() - 20 * MIN});
    assert_eq!(say(fine.clone(), &["inbox"]).2, "");
    assert_eq!(say(json!("壞的"), &["inbox"]).2, "");
    let plain = say(fine, &["inbox", "--json"]).1;
    let (c, out, err) = say(json!({"pid": 999_999}), &["inbox", "--json"]);
    assert_eq!((c, out), (0, plain));
    assert!(err.contains("沒有在跑") && !err.contains("最後一次"), "{err}");
}
