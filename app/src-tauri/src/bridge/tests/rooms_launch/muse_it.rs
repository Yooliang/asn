use super::*;
use launcher::RemoteModel as R;

fn prof(engine: &str) -> Profile {
    Profile { label: "Muse".into(), command: "muse".into(), args: vec!["acp".into()], engine: engine.into(), mode: LaunchMode::Background, disabled: false, disabled_reason: String::new() }
}

#[test]
fn 遠端能開_muse_只認_muse_code_這個引擎名() {
    assert!(launcher::remote_allowed("muse", &prof("muse-code")));
    for (id, engine) in [("muse", "muse"), ("muse", "acp"), ("my-bg", "muse-code"), ("grok", "muse-code")] {
        assert!(!launcher::remote_allowed(id, &prof(engine)), "{id}／{engine}");
    }
}

#[test]
fn 遠端指定_muse_型號_清單有才收_沒有就說是_muse_沒有() {
    let plan = |m: &str| launcher::remote_model_plan(&json!({ "model": m }), "muse", &prof("muse-code"), &|x| Ok(x == "muse-spark-1.2"));
    assert_eq!(plan("muse-spark-1.2"), Ok(R::Record("muse-spark-1.2".into())));
    let e = plan("muse-9").unwrap_err();
    assert!(e.contains("Muse 沒有「muse-9」") && !e.contains("agy"), "{e}");
}

#[tokio::test]
async fn 摘要裡的_muse_終端_引擎寫_muse_code() {
    let mut l = lharness(|s, p| term_env(s, p, |_| {}), (30_000, 60_000, 20)).await;
    l.h.core.refresh_roster(T0).await;
    let rosters = l.h.fr.rosters();
    let row = rosters.last().unwrap()["launcher"]["profiles"].as_array().unwrap().iter().find(|p| p["id"] == "muse-term").cloned();
    assert_eq!(row, Some(json!({"id": "muse-term", "label": "Muse（asn終端）", "engine": "muse-code", "mode": "term"})));
    assert_eq!(launcher::remote_term_tool("muse-term"), Some("muse"));
}
