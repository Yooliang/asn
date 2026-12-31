use super::*;
use crate::launch::codex_open::desk::TEST_MANAGE;
use crate::launch::local::{final_remote_args, MODEL_BAD, MODEL_NO_VENDOR};

fn with_manage<T>(on: bool, run: impl FnOnce() -> T) -> T {
    TEST_MANAGE.set(Some(on));
    let out = run();
    TEST_MANAGE.set(None);
    out
}

fn codex(disabled: bool, mode: LaunchMode) -> Profile {
    Profile { label: "Codex".into(), command: "codex.exe".into(), args: vec![], engine: "codex".into(), mode, disabled, disabled_reason: String::new() }
}

#[test]
fn _1917_入口關著_遠端清單沒有_codex_帶型號也擋() {
    with_manage(false, || {
        assert!(!remote_allowed("codex", &codex(false, LaunchMode::Window)));
        assert_eq!(remote_model_plan(&json!({ "model": "gpt-6-sol" }), "codex", &codex(false, LaunchMode::Window), &|_| Ok(false)), Err(MODEL_NO_VENDOR.to_string()));
    });
}

#[test]
fn _1917_入口打開_遠端能開_codex_視窗_停用的和背景的還是不行() {
    with_manage(true, || {
        assert!(remote_allowed("codex", &codex(false, LaunchMode::Window)));
        assert!(!remote_allowed("codex", &codex(true, LaunchMode::Window)));
        assert!(!remote_allowed("codex", &codex(false, LaunchMode::Background)));
        let mut cfg = LaunchConfig { profiles: [("codex".to_string(), codex(false, LaunchMode::Window))].into(), cwd_allow: vec![], max_per_hour: 6 };
        cfg.profiles.retain(|id, p| remote_allowed(id, p));
        assert_eq!(summary(&cfg)["profiles"], json!([{ "id": "codex", "label": "Codex", "engine": "codex", "mode": "window" }]));
    });
}

#[test]
fn _1917_入口打開_型號交給建新對話那一步_不塞進啟動參數_格式不對照擋() {
    with_manage(true, || {
        let plan = |m: &str| remote_model_plan(&json!({ "model": m }), "codex", &codex(false, LaunchMode::Window), &|_| Ok(false));
        assert_eq!(plan("gpt-6-sol"), Ok(RemoteModel::Arg("gpt-6-sol".into())));
        assert_eq!(plan("a b"), Err(MODEL_BAD.to_string()));
        let args = vec!["-s".to_string(), "workspace-write".to_string()];
        assert_eq!(final_remote_args("codex", &args, Some("gpt-6-sol")), Ok(args.clone()));
        assert_eq!(final_remote_args("fake", &args, Some("gpt-6-sol")), Err(MODEL_NO_VENDOR.to_string()));
    });
    let local = crate::settings::src_scan::module_source("launch/local.rs");
    let body = local.split("pub fn start_remote_window(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(body.contains("name, &cwd.to_string_lossy(), model)?"), "選的型號要傳進建新對話的出口，不能丟掉");
}

#[test]
fn _1917_一直沒出現在名單_講的是_codex_不是_claude_的信任畫面() {
    assert_eq!(hints::window_hint("codex"), hints::codex_hint_text());
    assert_eq!((hints::window_hint("pi"), hints::window_hint("claude")), (PI_HINT, TRUST_HINT.as_str()));
    for t in [hints::codex_hint_text(), headless_hint(hints::codex_hint_text(), true), headless_hint(hints::codex_hint_text(), false)] {
        assert!(t.starts_with("Codex 視窗已開") && !t.contains("Claude"), "{t}");
    }
}
