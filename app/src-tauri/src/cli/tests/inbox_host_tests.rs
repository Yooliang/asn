use super::*;
use crate::inbox_mode as im;
#[cfg(target_os = "linux")]
use {crate::nowin::NoWindow, std::os::unix::process::CommandExt};

fn host(state: String) -> Fx {
    let f = fx("http://127.0.0.1:1/relay", None);
    let dir = im::inbox_dir(&f.rh());
    im::ensure_dir(&dir).unwrap();
    std::fs::write(dir.join(im::host_state::HOST_FILE), state).unwrap();
    crate::private_fs::append_line_durable(&dir.join(im::INBOX_FILE), &json!({"id": uid(1), "body": "第一封"}).to_string()).unwrap();
    f
}

fn ago(minutes: u64) -> u64 {
    crate::heartbeat::now_ms() - minutes * 60_000
}

#[test]
fn _7975_收信的程式沒在跑_查信箱時說出來_信照列_json_輸出不變() {
    let f = host(format!("{} ok 0", ago(125)));
    let (c, out, err) = go(&f.env, &["inbox"], "");
    assert!(c == 0 && out.contains("第一封"), "{out}");
    assert!(err.contains("收信的程式沒有在跑") && err.contains("最後一次收信成功是 2 小時前") && err.contains("asn-bridge run --inbox"), "{err}");
    let (c, out, _) = go(&f.env, &["inbox", "--json"], "");
    assert_eq!((c, out.lines().count()), (0, 1));
    assert_eq!(serde_json::from_str::<Value>(out.trim()).unwrap()["id"], uid(1));
}

#[test]
fn _7975_沒有記錄或記錄壞了_跟原本一樣() {
    let f = host("壞的".into());
    assert_eq!(go(&f.env, &["inbox"], "").2, "");
    std::fs::remove_file(im::inbox_dir(&f.rh()).join(im::host_state::HOST_FILE)).unwrap();
    assert_eq!(go(&f.env, &["inbox"], "").2, "");
}

#[cfg(target_os = "linux")]
#[test]
fn _7975_主機程式真的在跑_正常時不多說_登入失效才說() {
    let f = host(format!("{} ok 0", ago(20)));
    let exe = f.home.join("asn-bridge");
    std::os::unix::fs::symlink("/bin/sleep", &exe).unwrap();
    let mut child = std::process::Command::new(&exe).arg0("sleep").arg("60").no_window().spawn().unwrap();
    std::fs::create_dir_all(f.work()).unwrap();
    std::fs::write(crate::bridge::lock::pid_file(&f.work()), child.id().to_string()).unwrap();
    let fine = go(&f.env, &["inbox"], "").2;
    std::fs::write(im::inbox_dir(&f.rh()).join(im::host_state::HOST_FILE), format!("0 login {}", ago(0))).unwrap();
    let refused = go(&f.env, &["inbox"], "").2;
    crate::cloud_node::joined(&f.work(), "t1-cloud", None);
    let cloud = go(&f.env, &["inbox"], "").2;
    child.kill().unwrap();
    child.wait().unwrap();
    assert_eq!(fine, "");
    assert!(refused.contains("登入已經失效") && refused.contains("asn-bridge login") && !refused.contains("最後一次"), "{refused}");
    assert!(!refused.contains("--cloud") && cloud.contains("登入已經失效") && cloud.contains("asn-bridge login --cloud"), "{cloud}");
    assert!(go(&f.env, &["inbox"], "").2.contains("沒有在跑"));
}

#[cfg(target_os = "linux")]
#[test]
fn _8598_信箱資料夾不能寫_主機記的還是正常_查信箱時說出來_信照列_json_輸出不變() {
    use std::os::unix::fs::PermissionsExt;
    let f = host(format!("{} ok 0", ago(3)));
    let dir = im::inbox_dir(&f.rh());
    let exe = f.home.join("asn-bridge");
    std::os::unix::fs::symlink("/bin/sleep", &exe).unwrap();
    let mut child = std::process::Command::new(&exe).arg0("sleep").arg("60").no_window().spawn().unwrap();
    std::fs::create_dir_all(f.work()).unwrap();
    std::fs::write(crate::bridge::lock::pid_file(&f.work()), child.id().to_string()).unwrap();
    let fine = go(&f.env, &["inbox"], "").2;
    let mode = |m: u32| std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(m)).unwrap();
    mode(0o500);
    let privileged = std::fs::write(dir.join("權限試寫"), b"x").is_ok();
    let (c, out, err) = go(&f.env, &["inbox"], "");
    let (jc, json_out, _) = go(&f.env, &["inbox", "--json"], "");
    mode(0o700);
    child.kill().unwrap();
    child.wait().unwrap();
    assert_eq!(fine, "");
    if privileged {
        eprintln!("略過：這個帳號不受資料夾權限限制（root），在 CI 的一般帳號下會跑");
        return;
    }
    assert!(c == 0 && out.contains("第一封"), "{out}");
    assert!(err.contains("寫不進這台的信箱") && err.contains("inbox 這個資料夾能不能寫入") && err.contains("最後一次收信成功是 3 分鐘前"), "{err}");
    assert_eq!((jc, json_out.lines().count()), (0, 1));
    assert_eq!(serde_json::from_str::<Value>(json_out.trim()).unwrap()["id"], uid(1));
}
