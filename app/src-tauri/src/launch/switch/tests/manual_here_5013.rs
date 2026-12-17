use super::*;
use crate::nowin::NoWindow;

#[cfg(unix)]
#[test]
fn _5013_linux_換模型重開失敗_給的接回指令真的交給_sh_接回同一段對話() {
    use std::os::unix::fs::PermissionsExt;
    let (e, f) = env("idle");
    let bin = e.dir.parent().unwrap().join("claude");
    let out = e.dir.parent().unwrap().join("got");
    std::fs::write(&bin, format!("#!/bin/sh\npwd > '{o}.cwd'\nprintf '%s' \"$CLAUDE_CONFIG_DIR\" > '{o}.env'\nprintf '%s\\0' \"$@\" > '{o}'\n", o = out.display())).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    f.cmd.borrow_mut().insert(220, format!(r#"{} --dangerously-skip-permissions --model opus -n "擁有者" --remote-control "擁有者""#, bin.display()));
    let r = run_with(&f, &e.dir, &run_req(), &|_| Err("終端服務沒回應".into()), &quick());
    assert_eq!((r["stage"].as_str(), r["closed"].as_bool()), (Some("launch"), Some(true)), "{r}");
    let manual = r["manual"].as_str().unwrap();
    assert!(!manual.contains("Set-Location") && !manual.contains("$psi"), "{manual}");
    let st = std::process::Command::new("/bin/sh").no_window().args(["-c", manual]).status().unwrap();
    assert!(st.success(), "{manual}");
    let got = std::fs::read(&out).unwrap();
    let got: Vec<String> = got.split(|c| *c == 0).map(|a| String::from_utf8_lossy(a).into_owned()).collect();
    assert_eq!(got, ["-n", "擁有者", "--resume", "sid-220", "--model", "sonnet", "--dangerously-skip-permissions", "--remote-control", "擁有者", ""], "{manual}");
    let cwd = std::fs::read_to_string(format!("{}.cwd", out.display())).unwrap();
    assert_eq!(std::fs::canonicalize(cwd.trim_end()).unwrap(), std::fs::canonicalize(&e.work).unwrap());
    let env = std::fs::read_to_string(format!("{}.env", out.display())).unwrap();
    assert_eq!(std::fs::canonicalize(env).unwrap(), std::fs::canonicalize(e.dir.parent().unwrap()).unwrap(), "不在預設位置的帳號要帶設定資料夾");
}

#[test]
fn _5013_windows_的接回指令一字不變() {
    let m = manual_command_for("windows", r"D:\my proj", &["C:\\Program Files\\c\\claude.exe".to_string(), "-n".into(), "it's".into(), "--model".into(), "opus".into()], None);
    assert!(m.starts_with("Set-Location -LiteralPath 'D:\\my proj'; $psi = New-Object") && !m.contains("CLAUDE_CONFIG_DIR"), "{m}");
}
