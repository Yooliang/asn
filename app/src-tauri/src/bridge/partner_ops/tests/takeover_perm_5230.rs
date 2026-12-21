use super::takeover_4974::{args_of, case, run, set_cmd, transcript, Case};
use super::*;
use crate::launch::auto_resume::perm_args_from_argv;
use crate::launch::resume::project_dir_name;

fn plain_cmd(c: &Case) {
    let args: Vec<String> = args_of(c).into_iter().filter(|a| a != "--dangerously-skip-permissions").collect();
    set_cmd(&c.r, &args);
}

fn modes(c: &Case, lines: &[&str]) {
    let text: String = lines.iter().map(|m| format!("{{\"type\":\"permission-mode\",\"permissionMode\":\"{m}\",\"sessionId\":\"sid-220\"}}\n{{\"type\":\"user\"}}\n")).collect();
    transcript(&c.r, &project_dir_name(&c.r.work.to_string_lossy()), &text);
}

fn launched(c: &Case, v: &Value) -> Vec<String> {
    assert_eq!(v["ok"].as_bool(), Some(true), "{v}");
    c.r.launched().remove(0).2
}

#[test]
fn _5230_命令列沒旗標_對話檔最後的模式是auto_接手後帶上() {
    let c = case();
    plain_cmd(&c);
    modes(&c, &["plan", "auto"]);
    let v = run(&c);
    let argv = launched(&c, &v);
    assert_eq!(perm_args_from_argv(&argv), ["--permission-mode", "auto"], "{argv:?}");
    assert_eq!(v["note"], "", "{v}");
}

#[test]
fn _5230_其他可帶的模式_照對話檔的值() {
    for m in ["acceptEdits", "plan", "dontAsk"] {
        let c = case();
        plain_cmd(&c);
        modes(&c, &[m]);
        let argv = launched(&c, &run(&c));
        assert_eq!(perm_args_from_argv(&argv), ["--permission-mode", m], "{argv:?}");
    }
}

#[test]
fn _5230_命令列已有權限旗標_以命令列為準_不重複加() {
    let c = case();
    let mut args = args_of(&c);
    args.retain(|a| a != "--dangerously-skip-permissions");
    args.splice(1..1, ["--permission-mode".to_string(), "acceptEdits".to_string()]);
    set_cmd(&c.r, &args);
    modes(&c, &["auto"]);
    let argv = launched(&c, &run(&c));
    assert_eq!(perm_args_from_argv(&argv), ["--permission-mode", "acceptEdits"], "{argv:?}");
    assert_eq!(argv.iter().filter(|a| a.as_str() == "--permission-mode").count(), 1, "{argv:?}");
}

#[test]
fn _5230_對話檔寫手動或預設_不亂加旗標() {
    for m in ["manual", "default"] {
        let c = case();
        plain_cmd(&c);
        modes(&c, &[m]);
        let v = run(&c);
        let argv = launched(&c, &v);
        assert!(perm_args_from_argv(&argv).is_empty(), "{argv:?}");
        assert_eq!(v["note"], "", "{v}");
    }
}

#[test]
fn _5230_略過所有確認不自動帶_白話講原因() {
    let c = case();
    plain_cmd(&c);
    modes(&c, &["bypassPermissions"]);
    let v = run(&c);
    let argv = launched(&c, &v);
    assert!(perm_args_from_argv(&argv).is_empty(), "{argv:?}");
    assert!(v["note"].as_str().unwrap().contains("略過所有確認"), "{v}");
}

#[test]
fn _5230_對話檔讀不到模式_白話提示且不加旗標() {
    let c = case();
    plain_cmd(&c);
    let v = run(&c);
    let argv = launched(&c, &v);
    assert!(perm_args_from_argv(&argv).is_empty(), "{argv:?}");
    assert!(v["note"].as_str().unwrap().contains("沒讀到原本視窗的權限模式"), "{v}");
}

#[test]
fn _5230_對話檔中間有一行壞掉_跳過那行_仍取最後的模式() {
    let c = case();
    plain_cmd(&c);
    modes(&c, &["auto"]);
    let dir = c.r.projects.join(project_dir_name(&c.r.work.to_string_lossy()));
    let file = std::fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
    let mut bytes = std::fs::read(&file).unwrap();
    bytes.extend_from_slice(b"{\"type\":\"user\",\"text\":\"\xff\xfe\"}\n");
    bytes.extend_from_slice(b"{\"type\":\"permission-mode\",\"permissionMode\":\"manual\",\"sessionId\":\"sid-220\"}\n");
    std::fs::write(&file, bytes).unwrap();
    let v = run(&c);
    let argv = launched(&c, &v);
    assert!(perm_args_from_argv(&argv).is_empty(), "{argv:?}");
}

#[test]
fn _5465_命令列只有允許略過的旗標_照對話檔補模式_並保留原旗標() {
    let c = case();
    let mut args = args_of(&c);
    args.retain(|a| a != "--dangerously-skip-permissions");
    args.splice(1..1, ["--allow-dangerously-skip-permissions".to_string()]);
    set_cmd(&c.r, &args);
    modes(&c, &["auto"]);
    let argv = launched(&c, &run(&c));
    assert!(argv.iter().any(|a| a == "--permission-mode") && argv.iter().any(|a| a == "auto"), "{argv:?}");
    assert!(argv.iter().any(|a| a == "--allow-dangerously-skip-permissions"), "{argv:?}");
}

#[test]
fn _5465_命令列有略過確認的旗標_仍以命令列為準() {
    let c = case();
    modes(&c, &["auto"]);
    let argv = launched(&c, &run(&c));
    assert!(argv.iter().any(|a| a == "--dangerously-skip-permissions"), "{argv:?}");
    assert!(!argv.iter().any(|a| a == "--permission-mode"), "{argv:?}");
}
