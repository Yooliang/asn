use super::*;
use crate::nowin::NoWindow;

#[cfg(unix)]
#[test]
fn _5013_linux_換模型重開失敗_給的接回指令真的交給_sh_接回同一段對話() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let work = tmp.path().join("it's 工作 dir");
    std::fs::create_dir_all(&work).unwrap();
    let out = tmp.path().join("got");
    let bin = tmp.path().join("codex");
    std::fs::write(&bin, format!("#!/bin/sh\npwd > '{o}.cwd'\nprintf '%s\\0' \"$@\" > '{o}'\n", o = out.display())).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    let os = FakeOs::new(1);
    os.add(10, 4, "codex", &format!(r#"{} -c check_for_update_on_startup=false -m old -s workspace-write --note "" resume 小乙"#, bin.display()));
    let b = Book::one("小乙");
    let fail = |_: &Plan| -> Result<(), String> { Err("終端服務沒回應".into()) };
    let e = switch_model(&os, &fast(), &b.dir, b.first(), Some("idle"), &work.to_string_lossy(), only("gpt-5.5"), None, &fail).unwrap_err();
    let manual = e.split("（手動：").nth(1).and_then(|m| m.strip_suffix('）')).unwrap();
    assert!(!manual.contains("Set-Location") && !manual.contains("$psi"), "{manual}");
    let st = std::process::Command::new("/bin/sh").no_window().args(["-c", manual]).status().unwrap();
    assert!(st.success(), "{manual}");
    let got = std::fs::read(&out).unwrap();
    let got: Vec<String> = got.split(|c| *c == 0).map(|a| String::from_utf8_lossy(a).into_owned()).collect();
    assert_eq!(got, ["-c", "check_for_update_on_startup=false", "-s", "workspace-write", "--note", "", "-m", "gpt-5.5", "resume", "小乙", ""], "{manual}");
    let cwd = std::fs::read_to_string(format!("{}.cwd", out.display())).unwrap();
    assert_eq!(std::fs::canonicalize(cwd.trim_end()).unwrap(), std::fs::canonicalize(&work).unwrap());
}
