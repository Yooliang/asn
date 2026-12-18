use super::*;

fn s(v: &[&str]) -> Vec<String> {
    v.iter().map(|x| x.to_string()).collect()
}

#[test]
fn _5036_沿用命令列時旗標補在分隔號之前() {
    let got = align(s(&["claude", "-n", "甲", "--", "第一句 & 第二句"]), Reopen::Add, "甲");
    assert_eq!(got, s(&["claude", "-n", "甲", FLAG, "甲", "--", "第一句 & 第二句"]));
}

#[test]
fn _5036_分隔號後面的同名文字不算已經帶了() {
    let got = align(s(&["claude", "--", FLAG]), Reopen::Add, "甲");
    assert_eq!(got, s(&["claude", FLAG, "甲", "--", FLAG]));
}

#[test]
fn _5036_啟動設定補旗標也在分隔號之前() {
    let mut p = Profile { label: String::new(), command: "claude".into(), args: s(&["--", "嗨"]), engine: "claude".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() };
    let mut cfg = LaunchConfig { profiles: Default::default(), cwd_allow: vec![], max_per_hour: 1 };
    cfg.profiles.insert("claude".into(), p.clone());
    apply(&mut cfg, true);
    p.args = s(&[FLAG, NAME_SLOT, "--", "嗨"]);
    assert_eq!(cfg.profiles["claude"].args, p.args);
}

#[test]
fn _5036_指定型號與沿用權限旗標也補在分隔號之前() {
    let args = s(&["--model", "舊", "--", "嗨"]);
    assert_eq!(crate::launch::local::with_model_arg(&args, "opus"), s(&["--model", "opus", "--", "嗨"]));
    assert_eq!(crate::launch::local::remote_model_args("claude", &args, "opus").unwrap(), s(&["--model=opus", "--", "嗨"]));
    let dir = tempfile::tempdir().unwrap();
    let sid = "0f0f0f0f-1111-2222-3333-444444444444";
    let perm = s(&["--dangerously-skip-permissions"]);
    let (got, _) = crate::launch::auto_resume::resumed_args("claude", &s(&["--", "嗨"]), sid, &perm, Some(dir.path()), "/w", "甲").unwrap();
    let flag = got.iter().position(|a| a == "--dangerously-skip-permissions").unwrap();
    assert!(flag < got.iter().position(|a| a == "--").unwrap(), "{got:?}");
}
