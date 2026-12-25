use super::*;
use crate::launch::config::{build_spawn_spec, load_launch_config_from, LaunchReq};
use crate::launch::profiles::{LaunchMode, Profile};
use serde_json::json;
use std::collections::HashMap;

fn s(v: &[&str]) -> Vec<String> {
    v.iter().map(|x| x.to_string()).collect()
}

fn prof(command: &str, engine: &str, mode: LaunchMode, args: &[&str]) -> Profile {
    Profile { label: command.into(), command: command.into(), args: s(args), engine: engine.into(), mode, disabled: false, disabled_reason: String::new() }
}

fn cfg_of(profiles: Vec<(&str, Profile)>) -> LaunchConfig {
    LaunchConfig { profiles: profiles.into_iter().map(|(k, v)| (k.to_string(), v)).collect::<HashMap<_, _>>(), cwd_allow: vec![], max_per_hour: 6 }
}

fn spawn_args(cfg: &LaunchConfig, profile: &str, title: &str) -> Vec<String> {
    build_spawn_spec(cfg, &LaunchReq { profile, name: title, cwd: ".".into() }).unwrap().1
}

fn default_claude() -> LaunchConfig {
    cfg_of(vec![("claude", prof("claude", "claude", LaunchMode::Window, &CLAUDE_DEFAULT_ARGS))])
}

#[test]
fn _2426_預設啟動設定不帶遠端控制() {
    assert!(!has(&s(&CLAUDE_DEFAULT_ARGS)), "{CLAUDE_DEFAULT_ARGS:?}");
    let args = spawn_args(&default_claude(), "claude", "小乙");
    assert!(!has(&args), "{args:?}");
    assert_eq!(args.iter().filter(|a| a.as_str() == "小乙").count(), 1, "{args:?}");
}

#[test]
fn _2426_開新夥伴_開關關著不帶_打開才帶且值是夥伴名字() {
    let mut off = default_claude();
    apply(&mut off, false);
    assert!(!has(&spawn_args(&off, "claude", "小乙")));
    let mut on = default_claude();
    apply(&mut on, true);
    let args = spawn_args(&on, "claude", "小乙");
    assert!(args.windows(2).any(|w| w[0] == FLAG && w[1] == "小乙"), "{args:?}");
    apply(&mut on, true);
    assert_eq!(spawn_args(&on, "claude", "小乙").iter().filter(|a| a.as_str() == FLAG).count(), 1, "重複套用不會多帶一次");
}

#[test]
fn _2426_開關只補_claude_視窗_codex_背景與停用的不動() {
    let mut off_claude = prof("claude", "claude", LaunchMode::Window, &["-x"]);
    off_claude.disabled = true;
    let mut cfg = cfg_of(vec![
        ("claude", prof("claude", "claude", LaunchMode::Window, &[])),
        ("custom", prof("C:/bin/claude.exe", "", LaunchMode::Window, &[])),
        ("wrapped", prof("/bin/sh", "", LaunchMode::Window, &["-lc", "claude"])),
        ("codex", prof("codex", "codex", LaunchMode::Window, &[])),
        ("bg", prof("claude", "claude", LaunchMode::Background, &[])),
        ("off", off_claude),
    ]);
    apply(&mut cfg, true);
    let flagged: Vec<&str> = {
        let mut v: Vec<&str> = cfg.profiles.iter().filter(|(_, p)| has(&p.args)).map(|(k, _)| k.as_str()).collect();
        v.sort();
        v
    };
    assert_eq!(flagged, vec!["claude", "custom"]);
}

#[test]
fn _2426_開關值只認明確打開() {
    assert!(enabled(&json!({ PREF_KEY: true })));
    for v in [json!({}), json!({ PREF_KEY: false }), json!({ PREF_KEY: "true" }), json!({ PREF_KEY: 1 }), Value::Null] {
        assert!(!enabled(&v), "{v}");
    }
    let d = tempfile::tempdir().unwrap();
    assert!(!pref_on(d.path()), "沒有帳號值就照起始值（關）");
    crate::launch::prefs::launch_prefs_set_sync(d.path(), json!({ PREF_KEY: true })).unwrap();
    assert!(!pref_on(d.path()), "#5998 改成全帳號：這台舊的開關不再讀");
    assert!(crate::settings::account_security::save_from(d.path(), &json!({ "security": { "remote_control": true } })));
    assert!(pref_on(d.path()));
}

#[test]
fn _2426_舊版預設的_launcher_json_讀檔時拿掉旗標_改過的照舊_檔案不動() {
    let d = tempfile::tempdir().unwrap();
    let file = d.path().join("launcher.json");
    let mut old = s(&CLAUDE_DEFAULT_ARGS);
    old.extend(s(&[FLAG, NAME_SLOT]));
    let mut changed = old.clone();
    changed.extend(s(&["--model", "opus"]));
    let text = json!({
        "cwd_allow": [d.path()],
        "profiles": {
            "claude": { "label": "Claude", "command": "claude", "args": old },
            "no_bypass": { "label": "Claude", "command": "claude", "args": old[1..] },
            "mine": { "label": "我的", "command": "claude", "args": changed },
            "other_value": { "label": "別名", "command": "claude", "args": [CLAUDE_DEFAULT_ARGS[1], NAME_SLOT, FLAG, "固定名"] },
        }
    })
    .to_string();
    std::fs::write(&file, &text).unwrap();
    let cfg = load_launch_config_from(&file, None).unwrap();
    assert_eq!(cfg.profiles["claude"].args, s(&CLAUDE_DEFAULT_ARGS));
    assert_eq!(cfg.profiles["no_bypass"].args, s(&CLAUDE_DEFAULT_ARGS[1..]));
    assert_eq!(cfg.profiles["mine"].args, changed, "使用者改過的照舊");
    assert!(has(&cfg.profiles["other_value"].args), "值不是預設的也算改過");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), text, "只在讀的時候換，不改使用者的檔");
}

#[test]
fn _2426_舊版預設只遷移_claude_的設定() {
    let mut old = s(&CLAUDE_DEFAULT_ARGS);
    old.extend(s(&[FLAG, NAME_SLOT]));
    let mut pi = Profile { label: "pi".into(), command: "pi".into(), args: old.clone(), engine: "pi".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() };
    assert!(!migrate_old_default(&mut pi));
    assert_eq!(pi.args, old);
}

#[test]
fn _2426_接回_開關關著不帶_打開才帶且值是接回的名字() {
    let d = tempfile::tempdir().unwrap();
    let mut cfg = default_claude();
    cfg.cwd_allow = vec![crate::launch::config::canonical_launch_cwd(d.path().to_str().unwrap()).unwrap()];
    let cwd = d.path().to_str().unwrap();
    let sid = "11111111-2222-4333-8444-555555555555";
    let off = crate::launch::local::plan_resumed_window(&cfg, None, "小乙", cwd, sid, &[]).unwrap();
    assert!(!has(&off.args), "{:?}", off.args);
    apply(&mut cfg, true);
    let on = crate::launch::local::plan_resumed_window(&cfg, None, "小乙", cwd, sid, &[]).unwrap();
    assert!(on.args.windows(2).any(|w| w[0] == FLAG && w[1] == "小乙"), "{:?}", on.args);
}

#[test]
fn _2426_拿掉旗標_連值與等號寫法一起拿掉() {
    assert_eq!(strip(&s(&["-n", "甲", FLAG, "甲", "--model", "opus"])), s(&["-n", "甲", "--model", "opus"]));
    assert_eq!(strip(&s(&["-n", "甲", "--remote-control=甲"])), s(&["-n", "甲"]));
    assert_eq!(strip(&s(&[FLAG, "--model", "opus"])), s(&["--model", "opus"]), "沒有值的不吃掉下一個參數");
    assert_eq!(strip(&s(&["--remote-control-x", "y"])), s(&["--remote-control-x", "y"]), "只認旗標本身");
}

#[test]
fn _2426_重開時對齊開關() {
    let with = s(&["-n", "甲", FLAG, "甲"]);
    assert_eq!(align(with.clone(), Reopen::Strip, "甲"), s(&["-n", "甲"]));
    assert_eq!(align(with.clone(), Reopen::Keep, "甲"), with);
    assert_eq!(align(s(&["-n", "甲"]), Reopen::Keep, "甲"), s(&["-n", "甲"]), "保留不代表補上");
    assert_eq!(align(with.clone(), Reopen::Add, "甲"), with, "已經帶了就照舊");
    assert_eq!(align(s(&["-n", "甲"]), Reopen::Add, "甲"), with);
    assert_eq!(align(s(&["-n", "甲"]), Reopen::Add, ""), s(&["-n", "甲"]), "沒有名字不亂補");
}

#[test]
fn _2426_重開模式_launcher_json手寫的旗標保留_舊預設帶的照開關拿掉() {
    let d = tempfile::tempdir().unwrap();
    let load = |args: Vec<&str>| {
        let file = d.path().join("launcher.json");
        std::fs::write(&file, json!({ "cwd_allow": [d.path()], "profiles": { "claude": { "label": "Claude", "command": "claude", "args": args } } }).to_string()).unwrap();
        load_launch_config_from(&file, None)
    };
    let old_default: Vec<&str> = CLAUDE_DEFAULT_ARGS.iter().copied().chain([FLAG, NAME_SLOT]).collect();
    let hand: Vec<&str> = CLAUDE_DEFAULT_ARGS.iter().copied().chain(["--model", "opus", FLAG, NAME_SLOT]).collect();
    assert_eq!(reopen_mode_from(false, &load(old_default.clone())), Reopen::Strip);
    assert_eq!(reopen_mode_from(false, &load(hand.clone())), Reopen::Keep);
    assert_eq!(reopen_mode_from(false, &load(CLAUDE_DEFAULT_ARGS.to_vec())), Reopen::Strip);
    assert_eq!(reopen_mode_from(false, &Err("讀不到".into())), Reopen::Strip);
    assert_eq!(reopen_mode_from(true, &load(old_default)), Reopen::Add);
    assert_eq!(reopen_mode_from(true, &load(hand)), Reopen::Add);
    let pi = cfg_of(vec![("pi", prof("pi", "pi", LaunchMode::Window, &[FLAG, "x"]))]);
    assert_eq!(reopen_mode_from(false, &Ok(pi)), Reopen::Strip, "只看 Claude 的視窗設定");
}

#[test]
fn _2426_遠端開窗與喚醒用的設定_照帳號的開關() {
    let d = tempfile::tempdir().unwrap();
    let file = d.path().join("launcher.json");
    let text = json!({ "cwd_allow": [d.path()], "profiles": { "claude": { "label": "Claude", "command": "claude", "args": CLAUDE_DEFAULT_ARGS } } }).to_string();
    std::fs::write(&file, text).unwrap();
    crate::test_guard::isolate_launcher_file();
    let env = crate::bridge::launcher::SystemEnv::new(d.path().to_path_buf());
    let off = env.build_from(file.clone(), true).unwrap();
    assert!(!has(&off.profiles["claude"].args), "{:?}", off.profiles["claude"].args);
    crate::launch::prefs::launch_prefs_set_sync(d.path(), json!({ PREF_KEY: true })).unwrap();
    assert!(!has(&env.build_from(file.clone(), true).unwrap().profiles["claude"].args), "#5998 這台舊的開關不再讀");
    assert!(crate::settings::account_security::save_from(d.path(), &json!({ "security": { "remote_control": true } })));
    let on = env.build_from(file, true).unwrap();
    assert_eq!(spawn_args(&on, "claude", "小乙").windows(2).filter(|w| w[0] == FLAG && w[1] == "小乙").count(), 1);
}

#[test]
fn _2426_守門_開新夥伴與開機接回都照開關() {
    let local = crate::settings::src_scan::module_source("launch/local.rs");
    let at = local.find("pub fn partner_launch_local(").expect("有開新夥伴的入口");
    assert!(local[at..at + 600].contains("super::remote_control::apply(&mut config, super::remote_control::pref_on(data_dir));"));
    let resume = crate::settings::src_scan::module_source("launch/auto_resume.rs");
    let at = resume.find("    fn launch(&self, e: &KnownEntry)").expect("有開機接回的開窗");
    assert!(resume[at..at + 400].contains("super::remote_control::apply(&mut config, super::remote_control::pref_on(&self.data_dir));"));
}

#[tokio::test]
async fn _5998_啟動設定帶出的遠端控制是帳號的值_改了下次讀就跟著變() {
    crate::test_guard::isolate_launcher_file();
    let d = tempfile::tempdir().unwrap();
    for on in [true, false, true] {
        crate::settings::account_security::put(d.path(), "remote_control", on).unwrap();
        let p = crate::launch::launch_prefs_get(d.path().to_path_buf()).await.unwrap();
        assert_eq!(p[PREF_KEY], json!(on), "{p}");
    }
}
