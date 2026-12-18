use super::*;
use crate::nowin::NoWindow;

#[cfg(unix)]
fn run_manual(first: &str, second: &str, lives_in: &str) -> String {
    use std::os::unix::fs::PermissionsExt;
    let (e, f) = env("idle");
    let tmp = e.dir.parent().unwrap().to_path_buf();
    let root = |n: &str| if n == "default" { tmp.join("home").join(".claude") } else { tmp.join(n) };
    for n in [first, second] {
        std::fs::create_dir_all(root(n).join("sessions")).unwrap();
        std::fs::create_dir_all(root(n).join("projects").join("p")).unwrap();
    }
    std::fs::write(root(lives_in).join("projects").join("p").join("sid-220.jsonl"), "{\"type\":\"user\"}").unwrap();
    let other = if lives_in == first { second } else { first };
    write_session(&root(lives_in).join("sessions"), 220, "sid-220", "擁有者", "idle", e.work.to_str().unwrap());
    write_session(&root(other).join("sessions"), 231, "sid-231", "別人", "idle", e.work.to_str().unwrap());
    let bin = tmp.join("claude");
    let out = tmp.join("got");
    std::fs::write(&bin, format!("#!/bin/sh\nprintf '%s' \"$CLAUDE_CONFIG_DIR\" > '{o}.env'\n", o = out.display())).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    f.cmd.borrow_mut().insert(220, format!(r#"{} --dangerously-skip-permissions --model opus -n "擁有者" --remote-control "擁有者""#, bin.display()));
    crate::claude_accounts::TEST_HOME.with(|h| *h.borrow_mut() = Some(tmp.join("home")));
    let dirs = vec![root(first).join("sessions"), root(second).join("sessions")];
    let r = run_with(&f, dirs, &run_req(), &|_| Err("終端服務沒回應".into()), &quick());
    crate::claude_accounts::TEST_HOME.with(|h| *h.borrow_mut() = None);
    assert_eq!(r["stage"].as_str(), Some("launch"), "{r}");
    let manual = r["manual"].as_str().unwrap();
    let st = std::process::Command::new("/bin/sh").no_window().args(["-c", manual]).status().unwrap();
    assert!(st.success(), "{manual}");
    let env = std::fs::read_to_string(format!("{}.env", out.display())).unwrap();
    if env.is_empty() { env } else { std::fs::canonicalize(env).unwrap().to_string_lossy().into_owned() }
}

#[cfg(unix)]
#[test]
fn _5013_清單第一個是自訂位置但夥伴在預設位置_接回指令不帶設定資料夾() {
    assert_eq!(run_manual("custom", "default", "default"), "");
}

#[cfg(unix)]
#[test]
fn _5013_清單第一個是預設位置但夥伴在第二個非預設位置_接回指令帶那個資料夾() {
    let got = run_manual("default", "other", "other");
    assert!(got.ends_with("/other"), "{got}");
}
