use super::*;
use crate::agent_tools::models::Status;

const GROK_IN: &str = include_str!("../../../tests/fixtures/grok-models/logged-in.txt");
const GROK_OUT: &str = include_str!("../../../tests/fixtures/grok-models/not-logged-in.txt");

fn kind(v: &VendorModels) -> (Status, Option<Code>) {
    (v.status, v.code)
}

const HELP_WITH: &str = include_str!("../../../tests/fixtures/grok-models/help-with-models.txt");
const HELP_WITHOUT: &str = include_str!("../../../tests/fixtures/grok-models/help-without-models.txt");

fn run_probe_grok(help: Result<&str, RunFail>, models: Result<&str, RunFail>) -> (VendorModels, Vec<String>) {
    let calls = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let c2 = calls.clone();
    let (help, models) = (help.map(String::from), models.map(String::from));
    let r = crate::rt::block_on(probe_grok(move |args, _| {
        c2.lock().unwrap().push(args.join(" "));
        std::future::ready(if args == ["--help"] { help.clone() } else { models.clone() })
    }));
    let got = calls.lock().unwrap().clone();
    (r, got)
}

#[test]
fn grok_說明裡沒有_models_子指令_絕不跑_grok_models_直接回版本太舊() {
    let (r, calls) = run_probe_grok(Ok(HELP_WITHOUT), Ok(GROK_IN));
    assert_eq!(calls, ["--help"], "沒有 models 子指令時不能發出 models 呼叫");
    assert_eq!((kind(&r), r.models.len()), ((Status::Unavailable, Some(Code::Unsupported)), 0));
    for t in ["", "garbage", "Commands:\n"] {
        let (r, calls) = run_probe_grok(Ok(t), Ok(GROK_IN));
        assert_eq!((calls.as_slice(), kind(&r)), (["--help".to_string()].as_slice(), (Status::Unavailable, Some(Code::Unsupported))), "{t:?}");
    }
}

#[test]
fn grok_說明裡有_models_子指令_才接著跑_grok_models() {
    let (r, calls) = run_probe_grok(Ok(HELP_WITH), Ok(GROK_IN));
    assert_eq!(calls, ["--help", "models"], "先 --help、再 models");
    assert_eq!((kind(&r), r.models.len()), ((Status::Ok, Some(Code::Ok)), 3));
    let (r, calls) = run_probe_grok(Ok(HELP_WITH), Ok(GROK_OUT));
    assert_eq!((calls.len(), kind(&r), r.models.len()), (2, (Status::Unavailable, Some(Code::NotLoggedIn)), 0));
    let (r, _) = run_probe_grok(Ok(HELP_WITH), Err(RunFail::Exit(Some(1))));
    assert_eq!(kind(&r), (Status::Error, Some(Code::SpawnFailed)));
    let (r, _) = run_probe_grok(Ok(HELP_WITH), Err(RunFail::Timeout));
    assert_eq!(kind(&r), (Status::Error, Some(Code::Timeout)));
}

#[test]
fn grok_help_自己失敗_照指令失敗處理_也不跑_models() {
    for (e, code) in [(RunFail::Exit(Some(2)), Code::SpawnFailed), (RunFail::Timeout, Code::Timeout), (RunFail::Spawn("x".into()), Code::SpawnFailed)] {
        let (r, calls) = run_probe_grok(Err(e), Ok(GROK_IN));
        assert_eq!((calls.as_slice(), kind(&r)), (["--help".to_string()].as_slice(), (Status::Error, Some(code))));
    }
}

#[test]
fn grok_守門_探測先問_help_再跑_models_且真探測走這條() {
    let src = include_str!("grok_models.rs").split("mod probe_tests;").next().unwrap();
    let body = src.split("async fn probe_grok<").nth(1).unwrap().split("\n}").next().unwrap();
    let (h, m) = (body.find(r#"&["--help"]"#).unwrap(), body.find("runner(Grok.model_list().args").unwrap());
    assert!(h < m && body.contains("grok_help_has_models"), "要先 --help、確認有 models 才跑 models");
    assert!(src.contains("reads: Reads::Itself(|_| Box::pin(probe_grok_real()))"), "登記的問法要走兩步探測");
}

#[test]
fn grok_守門_真探測只能經_probe_grok_不准自己帶_models_參數() {
    let src = include_str!("grok_models.rs").split("mod probe_tests;").next().unwrap();
    let rest = src.split("async fn probe_grok_real()").nth(1).expect("切不到 probe_grok_real（函式改名了？）");
    let end = rest.find("\n}").expect("切不到 probe_grok_real 的結尾");
    let body = &rest[..end];
    assert!(body.contains("{") && body.contains("probe_grok("), "probe_grok_real 要呼叫 probe_grok（先問 --help 再決定要不要跑 models）");
    assert!(!body.contains(r#""models""#), "probe_grok_real 不准自己帶 \"models\"，參數只能由 probe_grok 決定");
}

#[test]
fn grok_環境_與工作者原生通道同一份白名單() {
    let real = include_str!("grok_models.rs").split("async fn probe_grok_real()").nth(1).unwrap().split("\n}").next().unwrap();
    assert!(real.contains("clean_env_from(&os_vars())"), "{real}");
    let vars = [("PATH", "/bin"), ("USERPROFILE", "C:/u"), ("XAI_API_KEY", "k"), ("ASN_RELAY_KEY", "r"), ("AWS_PROFILE", "p")].map(|(k, v)| (k.into(), v.into()));
    assert_eq!(clean_env_from(&vars).iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(), ["PATH", "USERPROFILE"]);
}
