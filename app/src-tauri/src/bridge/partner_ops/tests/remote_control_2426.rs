use super::*;
use crate::launch::remote_control::FLAG;

const OLD_WITH_FLAG: &str = r#""C:\Program Files\Claude\claude.exe" --dangerously-skip-permissions --model opus -n "目標" --remote-control "目標" --resume sid-220"#;

fn flag_value(argv: &[String]) -> Option<String> {
    argv.windows(2).find(|w| w[0] == FLAG).map(|w| w[1].clone())
}

fn handover_argv(old_cmdline: Option<&str>, on: bool) -> Vec<String> {
    let r = rig(Opt::default());
    if let Some(c) = old_cmdline {
        r.os().cmd.lock().unwrap().insert(220, c.into());
    }
    r.env.remote_control.store(on, Ordering::SeqCst);
    write_old_transcript(&r);
    rig_partner(&r, "目標");
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    r.launched().remove(0).2
}

fn rename_argv(old_cmdline: Option<&str>, on: bool) -> Vec<String> {
    let r = rig(Opt::default());
    if let Some(c) = old_cmdline {
        r.os().cmd.lock().unwrap().insert(220, c.into());
    }
    r.env.remote_control.store(on, Ordering::SeqCst);
    let res = r.run("rename", json!({ "new_name": "新名字" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    r.launched().remove(0).2
}

#[test]
fn _2426_換班_開關關著_舊視窗帶了也不帶() {
    let argv = handover_argv(Some(OLD_WITH_FLAG), false);
    assert!(!argv.iter().any(|a| a == FLAG || a.starts_with("--remote-control=")), "{argv:?}");
    assert!(handover_argv(None, false).iter().all(|a| a != FLAG));
}

#[test]
fn _2426_換班_開關打開_舊視窗沒帶也補上_值是名字() {
    assert_eq!(flag_value(&handover_argv(None, true)).as_deref(), Some("目標"));
    let argv = handover_argv(Some(OLD_WITH_FLAG), true);
    assert_eq!(argv.iter().filter(|a| *a == FLAG).count(), 1, "{argv:?}");
}

#[test]
fn _2426_改名重開_開關關著不帶_打開才帶新名字() {
    let off = rename_argv(Some(OLD_WITH_FLAG), false);
    assert!(off.iter().all(|a| a != FLAG), "{off:?}");
    assert_eq!(flag_value(&rename_argv(None, true)).as_deref(), Some("新名字"));
    assert_eq!(flag_value(&rename_argv(Some(OLD_WITH_FLAG), true)).as_deref(), Some("新名字"));
}

#[test]
fn _2426_守門_正式環境的開關接到啟動偏好_本機發起的環境照轉() {
    let src = crate::settings::src_scan::module_source("bridge/partner_ops.rs").replace("\r\n", "\n");
    let from = &src[src.find("impl OpsEnv for SystemOpsEnv {").expect("有 SystemOpsEnv 的實作")..];
    let f = &from[from.find("    fn claude_remote_control(&self) -> bool {").expect("SystemOpsEnv 有覆寫 claude_remote_control")..];
    assert!(f[..f.find("\n    }\n").unwrap()].contains("crate::launch::remote_control::pref_on(&self.data_dir)"));
    let local = crate::settings::src_scan::module_source("bridge/partner_ops/compact.rs").replace("\r\n", "\n");
    let from = &local[local.find("impl OpsEnv for LocalEnv {").expect("有 LocalEnv 的實作")..];
    let f = &from[from.find("    fn claude_remote_control(&self) -> bool {").expect("LocalEnv 有轉 claude_remote_control")..];
    assert!(f[..f.find("\n    }\n").unwrap()].contains("self.0.claude_remote_control()"));
}
