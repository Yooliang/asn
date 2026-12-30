use super::*;
use super::local_effort_6993::{answering, say_set, sent, SID};

fn ask(r: &Rig, extra: Value) -> OpResult {
    r.run("model", extra)
}

#[test]
fn _6995_遠端一次換模型與思考強度_有外掛就不關視窗_結果帶回兩項() {
    let (r, seen, _) = answering(Box::new(say_set));
    let res = ask(&r, json!({ "model": "claude-opus-5-5", "effort": "high" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(sent(&seen), ["model claude-opus-5-5", "/effort high"]);
    assert_eq!(res.result.unwrap(), json!({ "pid": 220, "via": "mod", "model": "claude-opus-5-5", "effort": "high" }));
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn _6995_遠端只換思考強度_不送模型_只換模型的結果不帶思考強度() {
    let (r, seen, _) = answering(Box::new(say_set));
    let res = ask(&r, json!({ "effort": "max" }));
    assert_eq!((res.status, &res.result.unwrap()["effort"]), ("ok", &json!("max")), "{}", res.detail);
    assert_eq!(sent(&seen), ["/effort max"]);
    let (r, seen, _) = answering(Box::new(say_set));
    let res = ask(&r, json!({ "model": "haiku" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(res.result.unwrap().get("effort").is_none());
    assert_eq!(sent(&seen), ["model haiku"]);
}

#[test]
fn _6995_遠端_模型換了但思考強度沒換_回報失敗並講清楚() {
    let (r, _, _) = answering(Box::new(|c| Some((true, if c["op"] == "model" { "已切換".into() } else { "Effort isn't used on Haiku 4.5".into() }))));
    let res = ask(&r, json!({ "model": "haiku", "effort": "high" }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.starts_with("模型已換成 haiku，但是思考強度沒換"), "{}", res.detail);
    let (r, seen, _) = answering(Box::new(|_| Some((false, "這個模型不能用".into()))));
    let res = ask(&r, json!({ "model": "haiku", "effort": "high" }));
    assert_eq!((res.status, res.detail.as_str()), ("failed", "這個模型不能用"));
    assert_eq!(sent(&seen), ["model haiku"], "模型沒換成就不再換思考強度");
}

#[test]
fn _6995_遠端_沒有外掛_重開一次帶兩個旗標_只換強度時模型照舊() {
    let r = rig(Opt::default());
    let res = ask(&r, json!({ "model": "sonnet", "effort": "low" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let v = res.result.unwrap();
    assert_eq!((&v["model"], &v["effort"]), (&json!("sonnet"), &json!("low")), "{v}");
    let argv = r.launched().remove(0).2;
    assert!(argv_has(&argv, &["--model", "sonnet"]) && argv_has(&argv, &["--effort", "low"]) && argv_has(&argv, &["--resume", "sid-220"]), "{argv:?}");
    let r = rig(Opt::default());
    let res = ask(&r, json!({ "effort": "xhigh" }));
    assert_eq!((res.status, res.result.unwrap().get("model").cloned()), ("ok", None), "{}", res.detail);
    assert!(argv_has(&r.launched().remove(0).2, &["--effort", "xhigh"]));
}

#[test]
fn _6995_遠端_不認得的思考強度或兩項都沒帶_不動視窗() {
    for bad in [json!({}), json!({ "effort": "ultra" }), json!({ "model": "opus", "effort": "ultra" }), json!({ "model": "bad model;", "effort": "high" })] {
        let r = rig(Opt::default());
        assert_eq!(ask(&r, bad.clone()).status, "failed", "{bad}");
        assert!(r.terminated().is_empty() && r.launched().is_empty(), "{bad}");
    }
}

#[test]
fn _6995_詳情帶回目前的思考強度_先看外掛再看命令列_讀不到就是空的() {
    let r = rig(Opt::default());
    let info = |r: &Rig| r.run("info", json!({})).result.unwrap();
    let v = info(&r);
    assert!(v.as_object().unwrap().contains_key("effort") && v["effort"].is_null(), "舊版沒有這一欄，新版讀不到要明講是空的：{v}");
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW, "state": "idle", "effort": "xhigh" }));
    assert_eq!(info(&r)["effort"], "xhigh");
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW, "state": "idle", "effort": "超高" }));
    assert!(info(&r)["effort"].is_null());
    let r = rig(Opt::default());
    r.os().cmd.lock().unwrap().insert(220, r#""C:\fake\claude.exe" --model opus --effort low -n "目標" --resume sid-220"#.into());
    assert_eq!(info(&r)["effort"], "low");
}

#[test]
fn _6995_有外掛時_不認得的思考強度連控制檔都不寫() {
    let (r, seen, _) = answering(Box::new(say_set));
    for bad in [json!({ "effort": "ultra" }), json!({ "model": "opus", "effort": "ultra" }), json!({ "effort": "high; rm" })] {
        assert_eq!(ask(&r, bad.clone()).detail, "思考強度的格式不對", "{bad}");
    }
    assert!(seen.lock().unwrap().is_empty());
}

#[test]
fn _6995_紀錄與通知寫明換了哪一項() {
    for (extra, want) in [
        (json!({ "model": "opus" }), "切換模型為 opus"),
        (json!({ "effort": "high" }), "切換思考強度為 high"),
        (json!({ "model": "opus", "effort": "high" }), "切換模型為 opus、思考強度為 high"),
    ] {
        assert_eq!(mk_op("model", extra).what(), want);
    }
}

#[test]
fn _6995_背景夥伴收到思考強度_一律不換並講清楚_不會換了模型卻不說強度沒換() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    for extra in [json!({ "model": "grok-4.6", "effort": "high" }), json!({ "effort": "high" })] {
        let res = acp_run(&r, "model", extra);
        assert_eq!((res.status, res.detail.as_str()), ("failed", "這位背景夥伴不能另外選思考強度，沒有切換；請只選模型再試一次"));
    }
    assert!(a.calls.lock().unwrap().is_empty());
}
