use super::*;
use crate::inbox_mode as im;
#[cfg(target_os = "linux")]
use {crate::nowin::NoWindow, std::os::unix::process::CommandExt};

fn host(state: Value) -> Fx {
    let f = fx("http://127.0.0.1:1/relay", None);
    let dir = im::inbox_dir(&f.rh());
    im::ensure_dir(&dir).unwrap();
    std::fs::write(dir.join(im::host_state::HOST_FILE), state.to_string()).unwrap();
    im::append_line_durable(&dir.join(im::INBOX_FILE), &json!({"id": uid(1), "body": "第一封"}).to_string()).unwrap();
    f
}

fn ago(minutes: u64) -> u64 {
    crate::heartbeat::now_ms() - minutes * 60_000
}

#[test]
fn _7975_收信的程式沒在跑_查信箱時說出來_信照列_json_輸出不變() {
    let f = host(json!({"ok_at": ago(125)}));
    let (c, out, err) = go(&f.env, &["inbox"], "");
    assert!(c == 0 && out.contains("第一封"), "{out}");
    assert!(err.contains("收信的程式沒有在跑") && err.contains("最後一次收信成功是 2 小時前") && err.contains("asn-bridge run --inbox"), "{err}");
    let (c, out, _) = go(&f.env, &["inbox", "--json"], "");
    assert_eq!((c, out.lines().count()), (0, 1));
    assert_eq!(serde_json::from_str::<Value>(out.trim()).unwrap()["id"], uid(1));
}

#[test]
fn _7975_沒有記錄或記錄壞了_跟原本一樣() {
    let f = host(json!("壞的"));
    assert_eq!(go(&f.env, &["inbox"], "").2, "");
    std::fs::remove_file(im::inbox_dir(&f.rh()).join(im::host_state::HOST_FILE)).unwrap();
    assert_eq!(go(&f.env, &["inbox"], "").2, "");
}

#[cfg(target_os = "linux")]
#[test]
fn _7975_主機程式真的在跑_正常時不多說_登入失效才說() {
    let f = host(json!({"ok_at": ago(20)}));
    let exe = f.home.join("asn-bridge");
    std::os::unix::fs::symlink("/bin/sleep", &exe).unwrap();
    let mut child = std::process::Command::new(&exe).arg0("sleep").arg("60").no_window().spawn().unwrap();
    std::fs::create_dir_all(f.work()).unwrap();
    std::fs::write(crate::bridge::lock::pid_file(&f.work()), child.id().to_string()).unwrap();
    let fine = go(&f.env, &["inbox"], "").2;
    std::fs::write(im::inbox_dir(&f.rh()).join(im::host_state::HOST_FILE), json!({"bad": "login", "bad_since": ago(0)}).to_string()).unwrap();
    let refused = go(&f.env, &["inbox"], "").2;
    child.kill().unwrap();
    child.wait().unwrap();
    assert_eq!(fine, "");
    assert!(refused.contains("登入已經失效") && refused.contains("asn-bridge login") && !refused.contains("最後一次"), "{refused}");
    assert!(go(&f.env, &["inbox"], "").2.contains("沒有在跑"));
}
